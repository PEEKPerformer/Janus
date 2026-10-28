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
import { RedditAdapter, type RedditBrowserBridge } from "./reddit-adapter";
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
  /** The hidden browser engine (app/redditBrowser.ts), wired by the app. */
  browser?: RedditBrowserBridge;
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
    // The web session's cookies: csrf_token for Reddit's web forms and
    // GraphQL, token_v2 for the oauth write route.
    webCookie: async (name) => {
      try {
        const jar = await CookieManager.get("https://www.reddit.com");
        return jar?.[name]?.value || undefined;
      } catch {
        return undefined;
      }
    },
    browser: opts.browser,
  });
}

export { RedditAdapter } from "./reddit-adapter";
export { RedditTransport } from "./transport";
export { REDDIT_CAPABILITIES } from "./capabilities";
