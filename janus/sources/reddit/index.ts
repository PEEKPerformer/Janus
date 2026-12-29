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
    // The app API's big threads and its token mint run longer than the
    // default 10 s (gql/client.ts, gql/token.ts).
    timeout: req.timeoutMs,
  });

const WWW = "https://www.reddit.com";
/** As long as Hydra gives an image to reach S3. */
const UPLOAD_TIMEOUT_MS = 120_000;

/**
 * Drop a www.reddit.com cookie. A forced token mint needs the jar's
 * token_v2 gone (Reddit hands a valid one back otherwise). Where the cookie
 * manager can't clear by name, an expired copy on .reddit.com does it.
 */
function clearWebCookie(name: string): Promise<void> {
  return CookieManager.clearByName(WWW, name)
    .then(() => {})
    .catch(() =>
      CookieManager.set(WWW, {
        name,
        value: "",
        domain: ".reddit.com",
        path: "/",
        expires: new Date(0).toISOString(),
      }).then(() => {}),
    );
}

export interface CreateRedditOptions {
  /** Telemetry hook: fired once each time a 429 puts the transport into cooldown. */
  onRateLimited?: (info: RateLimitInfo) => void;
  /** The hidden browser engine (app/redditBrowser.ts), wired by the app. */
  browser?: RedditBrowserBridge;
  /**
   * The hidden browser's POST /svc/shreddit/token, signed in only: the app
   * API's last way to get a token (gql/token.ts).
   */
  browserMint?: () => Promise<string | undefined>;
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
    // GraphQL, token_v2 and reddit_session for the app API's token.
    webCookie: async (name) => {
      try {
        const jar = await CookieManager.get(WWW);
        return jar?.[name]?.value || undefined;
      } catch {
        return undefined;
      }
    },
    browser: opts.browser,
    // Not fetch: Expo may put its own in place of React Native's, and that
    // one can't send a `{ uri }` file part (Hydra's Media.ts). A photo on a
    // slow connection also outlasts the usual 10 s.
    uploadFetch: (url, init) =>
      safeFetch(url, { ...init, timeout: UPLOAD_TIMEOUT_MS }),
    // Reddit's app GraphQL (gql/): signed out it's the route that still
    // answers, signed in a fallback behind the JSON hosts.
    gql: { clearWebCookie, browserMint: opts.browserMint },
  });
}

export { RedditAdapter } from "./reddit-adapter";
export { RedditTransport } from "./transport";
export { REDDIT_CAPABILITIES } from "./capabilities";
