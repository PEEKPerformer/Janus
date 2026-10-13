// Runs after the test framework is installed (setupFilesAfterEnv), so the
// framework globals are available here. Clears every MMKV-backed store between
// tests, so module-level SwrCache instances (comments, wiki, community about…)
// don't leak cached values across test cases.
afterEach(() => {
  const stores = globalThis.__mmkvStores;
  if (Array.isArray(stores)) for (const m of stores) m.clear();
  // The connectivity store infers offline from failure streaks (module
  // state) — a test that exercises network failures must not leave the next
  // test "offline".
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("./janus/app/offline").__resetOffline();
  } catch {
    /* suite may not transpile app code — fine */
  }
  // The community-icon resolver's queued/in-flight lookups (module state; its
  // disk cache is an MMKV store, cleared above).
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("./janus/app/communityIcons").__resetCommunityIconResolver();
  } catch {
    /* suite may not transpile app code — fine */
  }
  // In-memory mirrors / in-flight maps over MMKV stores cleared above.
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("./janus/app/aiLens").__resetAiLensMemory();
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("./janus/app/aiLensAutoMute").__resetAutoMuteMemory();
  } catch {
    /* suite may not transpile app code — fine */
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("./janus/ui/imageAspectCache").__resetImageAspects();
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("./janus/app/communityExtras").__resetCommunityExtras();
  } catch {
    /* suite may not transpile app code — fine */
  }
  // VoiceOver mocks (jest.setup.js) and the a11y helper's module state.
  if (Array.isArray(globalThis.__announcements))
    globalThis.__announcements.length = 0;
  if (Array.isArray(globalThis.__a11yFocus)) globalThis.__a11yFocus.length = 0;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("./janus/ui/a11y").__resetA11y();
  } catch {
    /* suite may not transpile app code — fine */
  }
  // "Your Janus" usage stats: the pending batch, its flush timer and the
  // cached opt-out (its MMKV store was cleared above).
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("./janus/app/usageStats").__resetUsageMemory();
  } catch {
    /* suite may not transpile app code — fine */
  }
  // The cached Reduce Motion answer (motion.ts): re-query per test, so a
  // test's isReduceMotionEnabled spy applies.
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("./janus/ui/motion").__setReduceMotion(undefined);
  } catch {
    /* suite may not transpile app code — fine */
  }
});
