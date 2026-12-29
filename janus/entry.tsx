// Janus app entry. Builds the AccountManager (adapter registry) and mounts the
// unified UI. `@expo/metro-runtime` must be imported first for Fast Refresh.
import "@expo/metro-runtime";
import "expo-dev-client";
// Must load before any gesture-handler use (powers the image viewer gestures).
import "react-native-gesture-handler";

import { registerRootComponent } from "expo";
import React from "react";

import { JanusRoot } from "./ui/JanusApp";
import { holdSplash } from "./ui/launchSplash";
import { AccountManager } from "./app/AccountManager";
import { createRedditAdapter, redditBudget } from "./sources/reddit";
import { createLemmyAdapter, DEFAULT_LEMMY_INSTANCE } from "./sources/lemmy";
import { createHnAdapter } from "./sources/hn";
import RedditCookies from "./sources/reddit/RedditCookies";
import {
  createDemoRedditAdapter,
  createDemoLemmyAdapter,
  createDemoHnAdapter,
  demoRedditAccounts,
  demoRedditJar,
  seedDemoState,
  DEMO_LEMMY_INSTANCE,
} from "./sources/demo";
import {
  initAnalytics,
  installGlobalErrorCapture,
  track,
} from "./app/analytics";
import { NotAuthenticatedError, type RateLimitInfo } from "./core/errors";
import type { SourceKind } from "./core/ids";
import { maybeReportAiLensJudged } from "./app/aiLensDailyReport";
import { onForeground } from "./app/foregroundClock";
import { initOffline } from "./app/offline";
import { migrateAiLensPolicy } from "./app/aiLensPolicy";
import {
  applyStoredRedditRoutes,
  refreshRedditRoutes,
} from "./app/redditRoutesRemote";
import { setRouteEventHandler } from "./sources/reddit/routes";
import {
  browserCsrfToken,
  browserFetch,
  mintTokenInBrowser,
  resetBrowser,
} from "./app/redditBrowser";
import type { RedditBrowserBridge } from "./sources/reddit/reddit-adapter";
// Defines the background inbox-check task at module scope: a background
// fetch launch must find it before the root component mounts.
import "./app/notify/background";
import { setNotifyManager } from "./app/notify/runtime";

holdSplash();
// Asked for now, so the first pictures drawn know whether they're on cellular
// (the data saver).
initOffline();

// Demo mode (screenshots / UI work): fixture adapters through the real UI.
// Inlined at bundle time; absent in any normal build.
const DEMO = process.env.EXPO_PUBLIC_DEMO === "1";
if (DEMO) void seedDemoState();

// Owner-facing usage analytics (no-op without EXPO_PUBLIC_POSTHOG_API_KEY;
// nothing is sent until the user opts in).
if (!DEMO) {
  initAnalytics();
  installGlobalErrorCapture();
  // The daily AI Lens aggregate: once settings (and the consent gate) have
  // loaded, then on each return to the foreground. At most once a day.
  setTimeout(() => maybeReportAiLensJudged(), 60_000);
  onForeground(() => maybeReportAiLensJudged());
}

// Did a source rate-limit us, for how long, and did it say how long?
const reportRateLimit =
  (source: SourceKind) =>
  (i: RateLimitInfo): void =>
    track("rate_limited", {
      source,
      retry_after_s: i.retryAfterSeconds,
      cooldown_s: i.cooldownSeconds,
      has_retry_after: i.retryAfterSeconds !== undefined,
    });

// Reddit route table (sources/reddit/routes.ts): the last fetched order now,
// a fresh copy when it's due, and an event whenever Reddit refuses a host
// for a kind of read — the early warning for its next block.
if (!DEMO) {
  applyStoredRedditRoutes();
  void refreshRedditRoutes();
  onForeground(() => void refreshRedditRoutes());
  setRouteEventHandler((e) =>
    track("reddit_route", {
      op: e.op,
      route: e.route,
      outcome: e.outcome,
      code: e.code ?? "",
    }),
  );
}

// One-time: turn on flagging of human/too-short verdicts for existing installs.
if (!DEMO) migrateAiLensPolicy();

/**
 * The adapter's way to reddit.com itself (app/redditBrowser.ts). The hidden
 * browser keeps its own cookie store, so it follows the active Reddit
 * account: a switch reloads it (the new session's cookies are copied in on
 * load), and signed out it isn't used at all, since an old session could
 * linger in its store.
 */
let browserSession: string | undefined;
/** The hidden browser for the active account; refused signed out. */
function activeBrowser(): Promise<void> {
  const account = manager.reddit().account;
  if (account.isGuest)
    return Promise.reject(new NotAuthenticatedError("Signed out."));
  if (browserSession !== undefined && browserSession !== account.id)
    resetBrowser();
  browserSession = account.id;
  return Promise.resolve();
}
const redditBrowserBridge: RedditBrowserBridge = {
  fetch: (url, init) => activeBrowser().then(() => browserFetch(url, init)),
  // Signed out too: reading the csrf loads the page, where an old session
  // could linger.
  csrfToken: () => activeBrowser().then(() => browserCsrfToken()),
};

// One manager owns every adapter: the single Reddit adapter, one per Lemmy
// instance the user logs into or browses, and Hacker News. init() (run inside JanusRoot) restores
// all stored accounts on launch.
const manager = new AccountManager({
  factories: DEMO
    ? {
        createReddit: () => createDemoRedditAdapter(),
        createLemmy: (instance) => createDemoLemmyAdapter(instance),
        createHn: () => createDemoHnAdapter("demo_reader"),
      }
    : {
        createReddit: () =>
          createRedditAdapter({
            onRateLimited: reportRateLimit("reddit"),
            // reddit.com itself, for when Reddit turns the app away.
            browser: redditBrowserBridge,
            // The app API's token, asked for by reddit.com's own page when
            // the app's own mint is turned away (signed in only).
            browserMint: () => mintTokenInBrowser(redditBrowserBridge),
          }),
        createLemmy: (instance, jwt) =>
          createLemmyAdapter(instance, jwt, {
            onRateLimited: reportRateLimit("lemmy"),
          }),
        createHn: () =>
          createHnAdapter({
            onRateLimited: reportRateLimit("hn"),
            onWrite: (op, code) =>
              track("hn_account", {
                op,
                outcome: code ? "failed" : "ok",
                code: code ?? "",
              }),
          }),
      },
  // Demo: the fixtures' instance, so the signed-in demo Lemmy account and
  // the posts it serves agree (one account, no duplicate communities).
  defaultLemmyInstance: DEMO ? DEMO_LEMMY_INSTANCE : DEFAULT_LEMMY_INSTANCE,
  // Demo: ignore the Keychain's stored home/accounts (they outlive a reinstall).
  ephemeral: DEMO,
  // Reddit's session lives in the WebView cookie jar; re-inject it before the
  // adapter re-validates on cold launch. Lemmy needs no hook (JWT is in-secret).
  onBeforeRestore: async (account) => {
    if (account.source === "reddit")
      await RedditCookies.restoreSessionCookies(account.username);
  },
  // Several Reddit accounts, one active: switching swaps the shared cookie
  // jar while Reddit's (single) request budget is held exclusively.
  redditJar: DEMO
    ? demoRedditJar
    : {
        save: (username) => RedditCookies.saveSessionCookies(username),
        clear: () => RedditCookies.clearSessionCookies(),
        install: (username) => RedditCookies.restoreSessionCookies(username),
        forget: (username) => RedditCookies.deleteSessionCookies(username),
        hasSession: () => RedditCookies.hasSessionCookieBeenSet(),
      },
  lockReddit: DEMO ? undefined : () => redditBudget().acquireExclusive(),
  seedRedditAccounts: DEMO ? demoRedditAccounts() : undefined,
});

// The background inbox check reads accounts through the same manager.
if (!DEMO) setNotifyManager(manager);

function App() {
  return <JanusRoot manager={manager} />;
}

registerRootComponent(App);
