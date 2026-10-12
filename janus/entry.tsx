// Janus app entry. Builds the AccountManager (adapter registry) and mounts the
// unified UI. `@expo/metro-runtime` must be imported first for Fast Refresh.
import "@expo/metro-runtime";
import "expo-dev-client";
// Must load before any gesture-handler use (powers the image viewer gestures).
import "react-native-gesture-handler";

import { registerRootComponent } from "expo";
import React from "react";

import { JanusRoot } from "./ui/JanusApp";
import { AccountManager } from "./app/AccountManager";
import { createRedditAdapter } from "./sources/reddit";
import { createLemmyAdapter, DEFAULT_LEMMY_INSTANCE } from "./sources/lemmy";
import RedditCookies from "./sources/reddit/RedditCookies";
import {
  createDemoRedditAdapter,
  createDemoLemmyAdapter,
  seedDemoState,
  DEMO_LEMMY_INSTANCE,
} from "./sources/demo";
import { initAnalytics, track } from "./app/analytics";
import { migrateAiLensPolicy } from "./app/aiLensPolicy";

// Demo mode (screenshots / UI work): fixture adapters through the real UI.
// Inlined at bundle time; absent in any normal build.
const DEMO = process.env.EXPO_PUBLIC_DEMO === "1";
if (DEMO) void seedDemoState();

// Owner-facing usage analytics (no-op without EXPO_PUBLIC_POSTHOG_API_KEY).
if (!DEMO) initAnalytics();

// One-time: turn on flagging of human/too-short verdicts for existing installs.
if (!DEMO) migrateAiLensPolicy();

// One manager owns every adapter: the single Reddit adapter plus one per Lemmy
// instance the user logs into or browses. init() (run inside JanusRoot) restores
// all stored accounts on launch.
const manager = new AccountManager({
  factories: DEMO
    ? {
        createReddit: () => createDemoRedditAdapter(),
        createLemmy: (instance) => createDemoLemmyAdapter(instance),
      }
    : {
        createReddit: () =>
          createRedditAdapter({
            // The question this answers after a bad session: did Reddit
            // rate-limit us, and for how long?
            onRateLimited: (i) =>
              track("rate_limited", {
                source: "reddit",
                retry_after_s: i.retryAfterSeconds,
              }),
          }),
        createLemmy: (instance, jwt) => createLemmyAdapter(instance, jwt),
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
});

function App() {
  return <JanusRoot manager={manager} />;
}

registerRootComponent(App);
