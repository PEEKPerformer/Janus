/**
 * Hacker News source — public entry. The factory wires the platform `fetch`
 * with typed-error mapping, the request budget and a time limit; the adapter
 * and mappers stay pure and unit-testable via an injected fetchJson.
 */
import { HnAdapter } from "./hn-adapter";
import type { FetchJson } from "./api";
import { HN_ORIGIN } from "./ids";
import type { FetchSite } from "./site";
import {
  NetworkError,
  NotFoundError,
  ParseError,
  RateLimitError,
  type RateLimitInfo,
} from "../../core/errors";
import {
  ambientPriority,
  budgetFor,
  cloneJson,
  parseRetryAfterSeconds,
  type RequestBudget,
  type RequestBudgetOptions,
} from "../../core/requestBudget";

/** Who's asking, in the app's own words rather than iOS's CFNetwork string. */
export const HN_USER_AGENT =
  "Janus/1.0 (iOS; +https://github.com/PEEKPerformer/Janus)";

/**
 * One budget for both APIs. Neither sends rate-limit headers. Algolia allows
 * 10,000 requests an hour from one address, so 150 a minute stays inside it;
 * the official API has no limit, and its many small reads (a thread the
 * search index doesn't have yet) are why more may run at once.
 */
export const HN_BUDGET: RequestBudgetOptions = {
  label: "Hacker News",
  assumedLimit: 150,
  assumedWindowMs: 60_000,
  maxConcurrency: 8,
  minSpacingMs: 10,
  visibleSpacingMs: 50,
  backgroundSpacingMs: 500,
  defaultPauseMs: 60_000,
  probeAfterMs: 5_000,
};

/**
 * The site itself, which only somebody signed in asks for anything. It's a
 * small server that turns away whoever asks too fast, with a 503.
 */
export const HN_SITE_BUDGET: RequestBudgetOptions = {
  label: "Hacker News, signed in",
  assumedLimit: 40,
  assumedWindowMs: 60_000,
  maxConcurrency: 2,
  minSpacingMs: 200,
  visibleSpacingMs: 500,
  backgroundSpacingMs: 3_000,
  defaultPauseMs: 60_000,
  probeAfterMs: 10_000,
};

/** RN's fetch waits a minute for a server that never answers. */
const TIMEOUT_MS = 12_000;
/** At most one rate-limit report per this long (no 429 storms). */
const RATE_LIMIT_REPORT_GAP_MS = 60_000;

export interface CreateHnOptions {
  /** Telemetry hook: how a vote or a reply went (`code`: the error's class). */
  onWrite?: (op: "vote" | "reply", code?: string) => void;
  /** Telemetry hook: fired on a 429 (throttled). */
  onRateLimited?: (info: RateLimitInfo) => void;
  /** Default: the shared budgets, listed in Settings → About. */
  budget?: () => RequestBudget;
  siteBudget?: () => RequestBudget;
}

export function makeHnFetchJson(opts: CreateHnOptions = {}): FetchJson {
  let lastReport = -Infinity;
  const budgetOf = opts.budget ?? (() => budgetFor("hn", HN_BUDGET));
  return (url, init) =>
    budgetOf().schedule<unknown>(
      async (ctx) => {
        const res = await fetchInTime(url, {
          signal: init?.signal,
          headers: { Accept: "application/json" },
        });
        const seen = ctx.report(
          res.status,
          (name) => res.headers?.get?.(name) ?? null,
          { pauseOn429: true },
        );
        if (res.status === 404) throw new NotFoundError();
        if (res.status === 429) {
          const retryAfterSeconds = parseRetryAfterSeconds(
            res.headers?.get?.("Retry-After"),
          );
          const now = Date.now();
          if (now - lastReport >= RATE_LIMIT_REPORT_GAP_MS) {
            lastReport = now;
            opts.onRateLimited?.({
              retryAfterSeconds,
              cooldownSeconds: seen.pauseSeconds,
            });
          }
          throw new RateLimitError(retryAfterSeconds);
        }
        if (!res.ok)
          throw new NetworkError(`Hacker News HTTP ${res.status}`, res.status);
        try {
          return await res.json();
        } catch {
          throw new ParseError("Hacker News sent something unreadable.");
        }
      },
      {
        priority: init?.priority ?? ambientPriority() ?? "interactive",
        // The same page asked for twice at once is one request.
        key: init?.signal ? undefined : url,
        signal: init?.signal,
        clone: cloneJson,
      },
    );
}

/** The session's own transport: pages, not JSON, and never a guest's. */
export function makeHnFetchSite(opts: CreateHnOptions = {}): FetchSite {
  const budgetOf =
    opts.siteBudget ?? (() => budgetFor("hn-site", HN_SITE_BUDGET));
  return (path, { cookie, form, signal, priority }) =>
    budgetOf().schedule(
      async (ctx) => {
        const res = await fetchInTime(`${HN_ORIGIN}/${path}`, {
          signal,
          method: form ? "POST" : "GET",
          headers: {
            Accept: "text/html",
            "Cache-Control": "no-cache",
            Cookie: `user=${cookie}`,
            ...(form && {
              "Content-Type": "application/x-www-form-urlencoded",
            }),
          },
          body: form && formBody(form),
          // Not the jar: this cookie is only ever sent from here.
          credentials: "omit",
        });
        const busy = res.status === 429 || res.status === 503;
        const header = (name: string) => res.headers?.get?.(name) ?? null;
        ctx.report(busy ? 429 : res.status, header, { pauseOn429: true });
        if (busy)
          throw new RateLimitError(
            parseRetryAfterSeconds(header("Retry-After")),
          );
        if (!res.ok)
          throw new NetworkError(`Hacker News HTTP ${res.status}`, res.status);
        return {
          url: res.url || `${HN_ORIGIN}/${path}`,
          body: await res.text(),
        };
      },
      { priority: priority ?? ambientPriority() ?? "interactive", signal },
    );
}

const formBody = (form: Record<string, string>): string =>
  Object.entries(form)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join("&");

async function fetchInTime(
  url: string,
  { signal, headers, ...init }: RequestInit & { signal?: AbortSignal },
): Promise<Response> {
  const own = new AbortController();
  const stop = () => own.abort();
  if (signal?.aborted) stop();
  signal?.addEventListener("abort", stop);
  const timer = setTimeout(stop, TIMEOUT_MS);
  try {
    return await fetch(url, {
      ...init,
      headers: { "User-Agent": HN_USER_AGENT, ...headers },
      signal: own.signal,
    });
  } catch (e) {
    // The reader leaving stays an abort; running out of time is the network.
    if (signal?.aborted) throw e;
    throw new NetworkError("Couldn't reach Hacker News.");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

export function createHnAdapter(opts: CreateHnOptions = {}): HnAdapter {
  return new HnAdapter({
    fetchJson: makeHnFetchJson(opts),
    fetchSite: makeHnFetchSite(opts),
    onWrite: opts.onWrite,
  });
}

export { HnAdapter } from "./hn-adapter";
export { HN_CAPABILITIES } from "./capabilities";
export { HN_COMMUNITIES } from "./mappers";
export {
  HN_INSTANCE,
  HN_LOGIN_URL,
  HN_NAME,
  HN_SECTIONS,
  hnId,
  type HnSection,
  type HnSectionId,
} from "./ids";
