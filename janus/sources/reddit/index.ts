/**
 * Reddit source — public entry. The factory wires Hydra's battle-tested
 * `safeFetch` (XHR wrapper) in as the transport's low-level fetch. This module
 * is the only Reddit-source file that touches React Native, so the adapter and
 * mappers stay unit-testable in node.
 */
import CookieManager from "@preeternal/react-native-cookie-manager";
import safeFetch from "./safeFetch";
import {
  RedditTransport,
  REDDIT_BUDGET,
  type LowLevelFetch,
} from "./transport";
import { budgetFor, type RequestBudget } from "../../core/requestBudget";
import { RedditAdapter } from "./reddit-adapter";
import type { RateLimitInfo } from "../../core/errors";

const safeFetchLowLevel: LowLevelFetch = (url, req) =>
  safeFetch(url, {
    method: req.method,
    headers: req.headers,
    body: req.body ?? undefined,
  });

export interface CreateRedditOptions {
  /** Telemetry hook: fired once each time a 429 puts the transport into cooldown. */
  onRateLimited?: (info: RateLimitInfo) => void;
}

/**
 * THE Reddit request budget — one for all of Reddit, whichever account is
 * active (every account shares the device's IP, so they share one limit).
 * The account switch takes it exclusively while it swaps the cookie jar.
 */
export function redditBudget(): RequestBudget {
  return budgetFor("reddit", { label: "Reddit", ...REDDIT_BUDGET });
}

export function createRedditAdapter(
  opts: CreateRedditOptions = {},
): RedditAdapter {
  const transport = new RedditTransport({
    fetchImpl: safeFetchLowLevel,
    onRateLimited: opts.onRateLimited,
    // ONE budget for all of Reddit, however many adapters get created.
    budget: redditBudget(),
  });
  return new RedditAdapter({
    transport,
    // Reddit's web forms (e.g. "more replies") send the session's CSRF cookie.
    csrfToken: async () => {
      try {
        const jar = await CookieManager.get("https://www.reddit.com");
        return jar?.csrf_token?.value || undefined;
      } catch {
        return undefined;
      }
    },
  });
}

export { RedditAdapter } from "./reddit-adapter";
export { RedditTransport } from "./transport";
export { REDDIT_CAPABILITIES } from "./capabilities";
