/**
 * The engineered Reddit transport.
 *
 * Hydra hits Reddit's web `.json` endpoints with ZERO rate-limit / 429 /
 * backoff / concurrency handling. Janus keeps that web approach but wraps it in
 * this transport, which adds:
 *   - the per-origin request budget (core/requestBudget.ts): priorities
 *     (interactive > visible > background), pacing from Reddit's
 *     `x-ratelimit-remaining/-used/-reset` headers, coalesced duplicate GETs,
 *     low-priority work dropped when the budget runs low, a concurrency cap
 *     and a minimum gap between request starts,
 *   - retry with exponential backoff on 429 / 5xx, honoring Retry-After
 *     (capped — see maxRetryAfterMs; only interactive requests wait a 429 out),
 *   - a rate-limit pause: once Reddit 429s us, low-priority requests hold (or
 *     drop) until the window passes and interactive ones fail fast, then go
 *     out one probe at a time, instead of piling onto the ban,
 *   - typed errors instead of UI side effects (no Alert.alert in the data layer),
 *   - a raw mode for Reddit's app API, whose errors don't follow HTTP: the
 *     caller reads the status, headers and body of every answer but a 429
 *     or a 5xx with retries left, and that API's own rate window stays out
 *     of the shared one (`rateLimitSink`),
 *   - no resend of a request that may have landed when repeating it would
 *     repeat what it did (`idempotent: false`: a new comment, a report).
 *
 * It is deliberately PURE: the low-level fetch, the delay timer, and the
 * User-Agent are injected. In production the adapter injects Hydra's hard-won
 * `safeFetch` (XHR wrapper); in tests we inject fakes and assert backoff/retry/
 * error-mapping deterministically with no network and no React Native.
 */

import {
  NotAuthenticatedError,
  ParseError,
  RateLimitError,
  type RateLimitInfo,
  NetworkError,
  ForbiddenError,
  NotFoundError,
  JanusError,
} from "../../core/errors";
import {
  RequestBudget,
  ambientPriority,
  cloneJson,
  parseRateLimitHeaders,
  type DispatchContext,
  type RateLimitHeaders,
  type RequestBudgetOptions,
  type RequestPriority,
} from "../../core/requestBudget";
import { jsonAccessError } from "./accessAnswer";
import { preflight, redirected, refused } from "./routeMarks";
import { REDDIT_USER_AGENT } from "./userAgent";
import { isChallengePage } from "./webChallenge";
/** Minimal response contract; Hydra's SafeFetchResponse satisfies it. */
export interface HttpResponse {
  ok: boolean;
  status: number;
  statusText: string;
  headers: { get(name: string): string | null };
  url: string;
  text(): Promise<string>;
  json<T = unknown>(): Promise<T>;
}

export interface HttpRequest {
  method: string;
  headers: Record<string, string>;
  body?: string | null;
  signal?: AbortSignal;
  /** Per-request timeout (the low-level fetch's own default otherwise). */
  timeoutMs?: number;
}

/**
 * What `parse: "raw"` resolves to: the status and body as they came, so
 * the caller can read a 400/401/403's body itself, plus a snapshot of the
 * headers with lower-cased names.
 */
export interface RawResponse {
  status: number;
  text: string;
  url: string;
  headers: Record<string, string>;
}

export type LowLevelFetch = (
  url: string,
  req: HttpRequest,
) => Promise<HttpResponse>;

/** Per-request auth — NOT a global singleton (the Phase-0 de-globalization). */
export interface RedditAuth {
  modhash?: string;
}

export interface RedditTransportDeps {
  fetchImpl: LowLevelFetch;
  /** Defaults to setTimeout; injected in tests for determinism. */
  delay?: (ms: number) => Promise<void>;
  userAgent?: string;
  /** Defaults to Date.now; injected in tests (drives the rate-limit cooldown). */
  now?: () => number;
  /** Fired once each time a 429 puts the transport into cooldown (telemetry). */
  onRateLimited?: (info: RateLimitInfo) => void;
  /**
   * The per-origin request budget (scheduler) every request goes through.
   * Production shares one per origin (see createRedditAdapter); tests get a
   * private one built from the options below.
   */
  budget?: RequestBudget;
}

export interface RedditTransportOptions {
  maxConcurrency?: number;
  maxRetries?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  /**
   * The longest Retry-After we'll silently WAIT OUT in-request. Reddit's web
   * 429s can say "Retry-After: 600" — honoring that inline means a request
   * (and, via the semaphore + the caller's inFlight latch, the whole feed)
   * hangs for ten minutes with a spinner. Anything above this cap fails fast
   * as RateLimitError instead, so the UI can actually say "rate limited".
   */
  maxRetryAfterMs?: number;
  /** Cooldown length when a terminal 429 carries no usable Retry-After. */
  defaultCooldownMs?: number;
  /** Minimum gap between request starts (the private budget only). */
  minSpacingMs?: number;
  /** Further budget tuning (the private budget only). */
  budget?: Partial<RequestBudgetOptions>;
}

export interface RequestOptions {
  method?: string;
  /** Form fields; urlencoded into the body with the right Content-Type. */
  body?: Record<string, string | number | boolean | undefined>;
  auth?: RedditAuth;
  requireAuth?: boolean;
  /** "raw": resolve with a RawResponse instead of throwing on a 4xx. */
  parse?: "json" | "text" | "raw";
  signal?: AbortSignal;
  /** Extra headers (after the defaults), e.g. a web form's Origin/Referer. */
  headers?: Record<string, string>;
  /** A body sent as-is (its Content-Type belongs in `headers`); wins over `body`. */
  rawBody?: string;
  /**
   * Scheduling tier (default: the ambient priority, else "interactive").
   * Background requests are paced, and dropped when the budget runs low.
   */
  priority?: RequestPriority;
  /**
   * The response's x-ratelimit-* headers describe another window than the
   * shared budget's (gql-fed's own): they go here instead, and a 429 is
   * this window's to hold, not a pause of the shared budget. The request
   * still fails with a RateLimitError.
   */
  rateLimitSink?: (h: RateLimitHeaders | null, status: number) => void;
  /**
   * false: never resend after a network error, a timeout or a 5xx, since the
   * request may have landed (a 429 is still retried: it wasn't processed).
   * Default true.
   */
  idempotent?: boolean;
  /**
   * false: a timeout fails at once instead of being sent again. For reads
   * that have another route to try (the app API's): three more waits of
   * the full timeout would hold the read for well over a minute before the
   * next route got a turn. Default true.
   */
  resendOnTimeout?: boolean;
  /** Per-request timeout (safeFetch's default is 10 s). */
  timeoutMs?: number;
  /**
   * routedTransport only, stripped before the request goes out: the exact
   * JSON hosts to try, in order (no cooling filter).
   */
  routes?: readonly ("www" | "oauth" | "old")[];
  /** routedTransport only: which host answered. */
  onRoute?: (host: "www" | "oauth" | "old") => void;
  /** routedTransport only: the health key of a write (`write:<endpoint>`). */
  routeKey?: `write:${string}`;
  /**
   * routedTransport only: a host that refuses this isn't marked down for its
   * op. For a read Reddit refuses by itself while the host serves the rest.
   */
  forgiveBlocks?: boolean;
}

const DEFAULTS = {
  maxConcurrency: 6,
  maxRetries: 3,
  baseBackoffMs: 500,
  maxBackoffMs: 8000,
  maxRetryAfterMs: 15_000,
  defaultCooldownMs: 60_000,
  /**
   * 0 for a private (test) budget; the shared production budget spaces
   * request starts by REDDIT_BUDGET.minSpacingMs.
   */
  minSpacingMs: 0,
};

/**
 * Reddit's budget defaults. The logged-in web JSON reports its real window in
 * `x-ratelimit-*` headers; until the first response, assume 100 per minute.
 */
export const REDDIT_BUDGET: Omit<RequestBudgetOptions, "label"> = {
  assumedLimit: 100,
  assumedWindowMs: 60_000,
  minSpacingMs: 100,
  visibleSpacingMs: 250,
  backgroundSpacingMs: 1500,
};

const realDelay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// --- Pure helpers (exported for tests) -------------------------------------

export function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

export function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined;
}

/**
 * The request went out and no answer came back in time (safeFetch's
 * "Network request timed out"), rather than never reaching the server.
 * Both are connectivity errors to core/errors.ts; this one says the server
 * may have got the request, and that the network itself may be fine.
 */
export function isTimeoutError(e: unknown): boolean {
  return (
    e instanceof NetworkError &&
    e.status === undefined &&
    /timed? ?out/i.test(e.message)
  );
}

const stripQuery = (url: string) => url.split(/[?#]/)[0];

/**
 * The headers a raw response keeps when the low-level fetch can't list
 * them (only `get`): what the app API's client reads.
 */
const RAW_HEADER_NAMES = [
  "content-type",
  "retry-after",
  "location",
  "x-ratelimit-remaining",
  "x-ratelimit-used",
  "x-ratelimit-reset",
  "x-reddit-loid",
];

/** A response's headers as a plain object with lower-cased names. */
function headerSnapshot(
  headers: HttpResponse["headers"],
): Record<string, string> {
  const out: Record<string, string> = {};
  const each = (headers as { forEach?: unknown }).forEach;
  if (typeof each === "function")
    (each as (fn: (value: string, name: string) => void) => void).call(
      headers,
      (value, name) => {
        out[name.toLowerCase()] = value;
      },
    );
  for (const name of RAW_HEADER_NAMES) {
    const value = out[name] ?? headers.get(name);
    if (value != null) out[name] = value;
  }
  return out;
}

export function errorForStatus(
  status: number,
  retryAfterSec?: number,
): JanusError {
  switch (status) {
    case 401:
      return new NotAuthenticatedError();
    case 403:
      return new ForbiddenError();
    case 404:
      return new NotFoundError();
    case 429:
      return new RateLimitError(retryAfterSec);
    default:
      return new NetworkError(`HTTP ${status}`, status);
  }
}

/**
 * A 403 or 404 whose JSON body is about the community (private, banned,
 * quarantined) rather than the host turning Janus away, as that answer.
 * Undefined for anything else, a block page included.
 */
async function deniedInBody(
  res: HttpResponse,
  url: string,
): Promise<JanusError | undefined> {
  try {
    const name = /^https?:\/\/[^/]+\/r\/([^/?#]+)/.exec(url)?.[1];
    return jsonAccessError(JSON.parse(await res.text()), name);
  } catch {
    return undefined;
  }
}

// --- Transport -------------------------------------------------------------

export class RedditTransport {
  private readonly fetchImpl: LowLevelFetch;
  private readonly delay: (ms: number) => Promise<void>;
  private readonly userAgent: string;
  private readonly onRateLimited?: (info: RateLimitInfo) => void;
  private readonly opts: typeof DEFAULTS;
  /**
   * The scheduler: priorities, header-driven pacing, coalescing, the 429
   * pause (requests fail fast / low tiers hold until the window passes —
   * without it, each queued request independently burns its retries against
   * the same hard limit, prolonging the ban), and the concurrency cap.
   */
  readonly budget: RequestBudget;

  constructor(deps: RedditTransportDeps, options: RedditTransportOptions = {}) {
    this.fetchImpl = deps.fetchImpl;
    this.delay = deps.delay ?? realDelay;
    this.userAgent = deps.userAgent ?? REDDIT_USER_AGENT;
    this.onRateLimited = deps.onRateLimited;
    const defined = Object.fromEntries(
      Object.entries(options).filter(([, v]) => v !== undefined),
    );
    this.opts = { ...DEFAULTS, ...defined } as typeof DEFAULTS;
    this.budget =
      deps.budget ??
      new RequestBudget({
        label: "Reddit",
        ...REDDIT_BUDGET,
        maxConcurrency: this.opts.maxConcurrency,
        minSpacingMs: this.opts.minSpacingMs,
        defaultPauseMs: this.opts.defaultCooldownMs,
        now: deps.now,
        ...options.budget,
      });
  }

  /** Seconds until the cooldown lifts; 0 when not rate-limited. */
  rateLimitedForSeconds(): number {
    return this.budget.pausedForSeconds();
  }

  /**
   * This transport with every request tagged `priority` (unless the call
   * names its own). Shares all state — it's the same transport.
   */
  at(priority: RequestPriority): RedditTransport {
    const view = Object.create(this) as RedditTransport;
    view.request = <T = unknown>(url: string, options: RequestOptions = {}) =>
      this.request<T>(url, {
        ...options,
        priority: options.priority ?? priority,
      });
    Object.defineProperty(view, "priority", { value: priority });
    return view;
  }

  /**
   * The tier an {@link at} view tags its requests with (undefined on the
   * transport itself). The app API checks its own rate window against it
   * before it sends anything.
   */
  get priority(): RequestPriority | undefined {
    return undefined;
  }

  request<T = unknown>(url: string, options: RequestOptions = {}): Promise<T> {
    // Nothing goes out, so a write route without a modhash (a session
    // restored through the app API has none) lets the next route try.
    if (options.requireAuth && !options.auth?.modhash) {
      return Promise.reject(preflight(new NotAuthenticatedError()));
    }
    // Reddit's page partials answer 406 to a request that doesn't ask for
    // the partial format the way reddit.com's own loader does.
    if (url.includes("/svc/shreddit/") && options.parse === "text")
      options = {
        ...options,
        headers: {
          Accept: "text/vnd.reddit.partial+html, text/html;q=0.9",
          ...options.headers,
        },
      };
    const priority = options.priority ?? ambientPriority() ?? "interactive";
    const method = (options.method ?? "GET").toUpperCase();
    // Identical GETs share one request (a signal is per-caller: never shared).
    const key =
      method === "GET" && !options.signal
        ? `${options.parse ?? "json"} ${url}`
        : undefined;
    return this.budget.schedule<T>(
      (ctx) => this.attempt<T>(url, options, 0, ctx),
      {
        priority,
        key,
        signal: options.signal,
        clone:
          options.parse === "text" || options.parse === "raw"
            ? undefined
            : cloneJson,
      },
    );
  }

  private async attempt<T>(
    url: string,
    options: RequestOptions,
    attemptNo: number,
    ctx: DispatchContext,
  ): Promise<T> {
    if (attemptNo > 0) ctx.noteRetry();
    const req = this.buildRequest(options);
    // A request that may have landed is never sent twice when resending it
    // could repeat what it did (a new comment, a report).
    const mayResend = options.idempotent !== false;

    let res: HttpResponse;
    try {
      res = await this.fetchImpl(url, req);
    } catch (e) {
      // Network/timeout. AbortError should propagate, not retry.
      if (e instanceof Error && e.name === "AbortError") throw e;
      const timedOut =
        e instanceof Error && /timed? ?out/i.test(e.message ?? "");
      if (
        mayResend &&
        !(timedOut && options.resendOnTimeout === false) &&
        attemptNo < this.opts.maxRetries
      ) {
        await this.backoff(attemptNo);
        return this.attempt<T>(url, options, attemptNo + 1, ctx);
      }
      throw new NetworkError(
        e instanceof Error ? e.message : "Network request failed",
      );
    }

    // Every response (any status) feeds the budget its x-ratelimit-* headers;
    // a 429 pauses it (Retry-After, else the window's reset, else a default).
    // A host with its own window (gql-fed) keeps its x-ratelimit-* out of
    // the shared one, which would otherwise flip between two servers'
    // numbers, and its 429 pauses nothing here: that host's window running
    // out says nothing about www's. Its sink holds that host back instead.
    const header = (n: string) => res.headers.get(n);
    const sink = options.rateLimitSink;
    const limits = sink ? parseRateLimitHeaders(header) : null;
    const seen = sink
      ? ctx.report(
          res.status,
          (n) => (/^x-ratelimit-/i.test(n) ? null : header(n)),
          { pauseOn429: false },
        )
      : ctx.report(res.status, header);
    if (sink)
      try {
        sink(limits, res.status);
      } catch {
        /* the sink's failure never changes the outcome */
      }

    if (res.ok && options.parse !== "raw") {
      if (options.parse === "text") return (await res.text()) as unknown as T;
      try {
        return await res.json<T>();
      } catch {
        // A 200 page where JSON was expected: a login wall (old.reddit's
        // redirect lands on one), a block or a JS check. A ParseError is a
        // route block (routes.ts), so the next host gets the read, never
        // a bare SyntaxError that ends it. Reached through a redirect, the
        // request itself never got an answer, so even a write may move on.
        const e = new ParseError(
          "Reddit sent a web page where data was expected.",
          res.url,
        );
        if (res.url && stripQuery(res.url) !== stripQuery(url))
          throw redirected(e);
        // Reddit's JS check stands in front of the request: it never ran.
        const page = await res.text().catch(() => "");
        throw isChallengePage(page) ? refused(e) : e;
      }
    }

    const retryAfter = parseRetryAfter(res.headers.get("Retry-After"));
    if (res.status === 429) {
      if (seen.pausedNow) {
        try {
          this.onRateLimited?.({
            retryAfterSeconds: retryAfter,
            cooldownSeconds: seen.pauseSeconds,
          });
        } catch {
          /* telemetry never changes the outcome */
        }
      }
      // Only an interactive request (not a probe) waits a SHORT Retry-After
      // out inline; deferrable work just fails — it'll be asked for again.
      const waitMs = retryAfter !== undefined ? retryAfter * 1000 : undefined;
      const tooLong =
        waitMs !== undefined && waitMs > this.opts.maxRetryAfterMs;
      if (
        ctx.priority !== "interactive" ||
        ctx.probe ||
        tooLong ||
        attemptNo >= this.opts.maxRetries
      ) {
        throw new RateLimitError(
          retryAfter ?? (sink ? limits?.resetSeconds : seen.pauseSeconds),
        );
      }
      await this.backoff(attemptNo, retryAfter);
      return this.attempt<T>(url, options, attemptNo + 1, ctx);
    }
    if (
      mayResend &&
      isRetryableStatus(res.status) &&
      attemptNo < this.opts.maxRetries
    ) {
      await this.backoff(attemptNo, retryAfter);
      return this.attempt<T>(url, options, attemptNo + 1, ctx);
    }
    // The caller reads the status and body itself (the app API answers a
    // bad variable with a 400 and a JSON body, a bad token with a 403 page).
    if (options.parse === "raw") {
      const raw: RawResponse = {
        status: res.status,
        text: await res.text(),
        url: res.url,
        headers: headerSnapshot(res.headers),
      };
      return raw as unknown as T;
    }
    if (
      options.parse !== "text" &&
      (res.status === 403 || res.status === 404)
    ) {
      const said = await deniedInBody(res, url);
      if (said) throw said;
    }
    throw errorForStatus(res.status, retryAfter);
  }

  private backoff(attemptNo: number, retryAfterSec?: number): Promise<void> {
    if (retryAfterSec !== undefined) return this.delay(retryAfterSec * 1000);
    const exp = this.opts.baseBackoffMs * 2 ** attemptNo;
    return this.delay(Math.min(exp, this.opts.maxBackoffMs));
  }

  private buildRequest(options: RequestOptions): HttpRequest {
    const headers: Record<string, string> = {
      "User-Agent": this.userAgent,
      Pragma: "no-cache",
      "Cache-Control": "no-cache",
    };
    if (options.auth?.modhash) headers["X-Modhash"] = options.auth.modhash;
    Object.assign(headers, options.headers);

    let body: string | null = null;
    if (options.rawBody !== undefined) body = options.rawBody;
    else if (options.body) {
      const params = new URLSearchParams();
      for (const [k, v] of Object.entries(options.body)) {
        if (v !== undefined) params.append(k, String(v));
      }
      body = params.toString();
      headers["Content-Type"] = "application/x-www-form-urlencoded";
    }

    const req: HttpRequest = {
      method: options.method ?? "GET",
      headers,
      body,
      signal: options.signal,
    };
    if (options.timeoutMs !== undefined) req.timeoutMs = options.timeoutMs;
    return req;
  }
}
