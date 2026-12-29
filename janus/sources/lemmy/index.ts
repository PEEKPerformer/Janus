/**
 * Lemmy source — public entry. The factory wires the platform `fetch` (RN
 * provides it; no XHR quirks like Reddit needs) with typed-error mapping. The
 * adapter + mappers stay pure and unit-testable via an injected fetchJson.
 */
import {
  LemmyAdapter,
  LEMMY_USER_AGENT,
  type FetchJson,
} from "./lemmy-adapter";
import {
  ForbiddenError,
  NotAuthenticatedError,
  NotFoundError,
  RateLimitError,
  NetworkError,
  type RateLimitInfo,
} from "../../core/errors";
import { RECOMMENDED_LEMMY_INSTANCE } from "./instanceDirectory";
import {
  ambientPriority,
  budgetFor,
  cloneJson,
  type RequestBudget,
  type RequestBudgetOptions,
} from "../../core/requestBudget";

const LEMMY_LOGIN_ERRORS = /not_logged_in|incorrect_login|missing_totp/;

function hostOf(url: string): string {
  return /^https?:\/\/([^/]+)/.exec(url)?.[1] ?? "the Lemmy instance";
}

/** Retry-After in seconds (the delta-seconds form; dates are ignored). */
function retryAfterSeconds(header: string | null): number | undefined {
  if (!header) return undefined;
  const n = Number(header);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/**
 * How long a request may take, body and all, before it counts as timed out.
 * RN's fetch has no limit of its own beyond iOS's (a minute with nothing
 * arriving), and a merged feed waits for its slowest instance.
 */
const GET_TIMEOUT_MS = 15_000;
/**
 * Two answers run to megabytes: a megathread's comments (4.7 MB on hexbear,
 * 16 s on a fast connection) and a /site full of custom emoji.
 */
const BIG_GET_TIMEOUT_MS = 60_000;
const BIG_GET = /\/api\/v3\/(?:comment\/list|site)(?:\?|$)/;
/** Giving up on a write leaves "did it post?" open, so it gets longer. */
const WRITE_TIMEOUT_MS = 30_000;

/** The proxy in front of Lemmy answered, not Lemmy: often gone a moment later. */
const GATEWAY_ERRORS = [502, 503, 504];
const RETRY_AFTER_MS = 500;

const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * One request's time limit. `signal` stops the request, for the caller's own
 * reason or because time is up; `race` rejects the moment it is, since an
 * aborted request says so in its own time and in words that read as the
 * caller having cancelled it.
 */
function timeLimit(ms: number, url: string, outer?: AbortSignal) {
  const ctrl = new AbortController();
  const cancel = () => ctrl.abort();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let up: Promise<never> | undefined;
  return {
    signal: ctrl.signal,
    start() {
      if (outer?.aborted) cancel();
      else outer?.addEventListener("abort", cancel);
      up = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new NetworkError(`${hostOf(url)} timed out.`));
          cancel();
        }, ms);
      });
      up.catch(() => {}); // raced, or no longer waited for
    },
    race: <T>(work: Promise<T>): Promise<T> =>
      up ? Promise.race([work, up]) : work,
    stop() {
      clearTimeout(timer);
      outer?.removeEventListener("abort", cancel);
    },
  };
}

/** At most one rate-limit report per adapter per this long (no 429 storms). */
const RATE_LIMIT_REPORT_GAP_MS = 60_000;

/**
 * A Lemmy instance's request budget. Lemmy sends no rate-limit headers, so the
 * window is an estimate under its default "message" bucket (180/min). Its
 * buckets are per action type — a 429 on a comment/post write mustn't stall
 * reading — so only GET 429s pause the budget, the pause is shorter than
 * Reddit's, and interactive reads probe straight away.
 */
export const LEMMY_BUDGET: Omit<RequestBudgetOptions, "label"> = {
  assumedLimit: 120,
  assumedWindowMs: 60_000,
  minSpacingMs: 50,
  visibleSpacingMs: 150,
  backgroundSpacingMs: 750,
  defaultPauseMs: 30_000,
  probeAfterMs: 0,
};

export interface CreateLemmyOptions {
  /**
   * Telemetry hook: fired on a 429 (throttled). `cooldownSeconds` is how long
   * the instance's low-priority requests are held (0 for a write's 429).
   */
  onRateLimited?: (info: RateLimitInfo) => void;
  /** The budget for a host (default: the shared per-instance registry). */
  budgetFor?: (host: string) => RequestBudget;
}

const sharedLemmyBudget = (host: string): RequestBudget =>
  budgetFor(`lemmy:${host}`, { label: host, ...LEMMY_BUDGET });

/**
 * The adapter's fetch: every request goes through the instance's request
 * budget (priorities, pacing, coalesced GETs, the 429 pause), with typed-error
 * mapping + the 429 telemetry hook.
 */
export const makeLemmyFetchJson = (
  opts: CreateLemmyOptions = {},
): FetchJson => {
  let lastReport = -Infinity;
  const budgetOf = opts.budgetFor ?? sharedLemmyBudget;
  return (url, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const priority = init?.priority ?? ambientPriority() ?? "interactive";
    // The same GET as the same user shares one request.
    const key =
      method === "GET" && !init?.signal
        ? `${url}|${init?.headers?.Authorization ?? ""}`
        : undefined;
    const limit = timeLimit(
      method !== "GET"
        ? WRITE_TIMEOUT_MS
        : BIG_GET.test(url)
          ? BIG_GET_TIMEOUT_MS
          : GET_TIMEOUT_MS,
      url,
      init?.signal,
    );
    const send = () =>
      limit.race(
        fetch(url, {
          method,
          headers: {
            "User-Agent": LEMMY_USER_AGENT,
            Accept: "application/json",
            ...init?.headers,
          },
          body: init?.body,
          signal: limit.signal,
        }),
      );
    const answer = budgetOf(hostOf(url).toLowerCase()).schedule(
      async (ctx) => {
        // From here, so that waiting its turn doesn't use up the time.
        limit.start();
        let res: Response;
        try {
          res = await send();
          // Never a write: the instance may have taken it.
          if (method === "GET" && GATEWAY_ERRORS.includes(res.status)) {
            await limit.race(pause(RETRY_AFTER_MS));
            ctx.noteRetry();
            res = await send();
          }
        } catch (e) {
          if (e instanceof Error && e.name === "AbortError") throw e;
          // A timeout stays one: the request went out, so a new post or
          // message may have landed (outbox.ts sendMayHaveLanded).
          if (e instanceof Error && /timed? ?out/i.test(e.message))
            throw new NetworkError(`${hostOf(url)} timed out.`);
          throw new NetworkError(`Couldn't reach ${hostOf(url)}.`);
        }
        // Lemmy reports failures as JSON `{ error: "incorrect_login" | ... }`.
        // Carry that code into the thrown message so callers (e.g. login) can map
        // it to a friendly, specific message instead of a bare status.
        let detail = "";
        if (!res.ok) {
          try {
            const body = await res.clone().json();
            if (body?.error) detail = String(body.error);
          } catch {
            /* non-JSON body — ignore */
          }
        }
        // 0.19 sends its own throttling as a 400, like any other refusal.
        const throttled = res.status === 429 || detail === "rate_limit_error";
        const seen = ctx.report(
          throttled ? 429 : res.status,
          (n) => res.headers?.get?.(n) ?? null,
          { pauseOn429: method === "GET" },
        );
        if (!res.ok) {
          if (res.status === 401)
            throw new NotAuthenticatedError(detail || undefined);
          if (res.status === 403)
            throw LEMMY_LOGIN_ERRORS.test(detail)
              ? new NotAuthenticatedError(detail)
              : new ForbiddenError(detail ? `Lemmy: ${detail}` : undefined);
          // A post or comment that's gone is a 400 with a reason, where a
          // community or a person is a 404.
          if (res.status === 404 || /^(?:couldnt_find|not_found)/.test(detail))
            throw new NotFoundError(detail ? `Lemmy: ${detail}` : undefined);
          if (throttled) {
            const retryAfter = retryAfterSeconds(
              res.headers.get("Retry-After"),
            );
            const now = Date.now();
            if (
              opts.onRateLimited &&
              now - lastReport >= RATE_LIMIT_REPORT_GAP_MS
            ) {
              lastReport = now;
              try {
                opts.onRateLimited({
                  retryAfterSeconds: retryAfter,
                  cooldownSeconds: seen.pauseSeconds,
                });
              } catch {
                /* telemetry never changes the error */
              }
            }
            throw new RateLimitError(retryAfter);
          }
          throw new NetworkError(
            detail ? `Lemmy: ${detail}` : `Lemmy HTTP ${res.status}`,
            res.status,
          );
        }
        return limit.race(res.json());
      },
      { priority, key, signal: init?.signal, clone: cloneJson },
    );
    return answer.finally(limit.stop);
  };
};

/**
 * The Lemmy home a FRESH install starts on (onboarding preselects it). Installs
 * from before the home was persisted keep lemmy.ml — AccountManager.init()
 * migrates them via LEGACY_DEFAULT_LEMMY_INSTANCE.
 */
export const DEFAULT_LEMMY_INSTANCE = RECOMMENDED_LEMMY_INSTANCE;

export function createLemmyAdapter(
  instance: string = DEFAULT_LEMMY_INSTANCE,
  jwt?: string,
  opts: CreateLemmyOptions = {},
): LemmyAdapter {
  return new LemmyAdapter({
    instance,
    fetchJson: makeLemmyFetchJson(opts),
    jwt,
  });
}

export { LemmyAdapter, LEMMY_USER_AGENT } from "./lemmy-adapter";
export { LEMMY_CAPABILITIES } from "./capabilities";
