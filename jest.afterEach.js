// RNTL's cleanup module on its own (it attaches no hooks, unlike the package
// entry): the same module instance the test file's RNTL import uses, so it
// sees every tree the test rendered.
const rntlCleanup =
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require("@testing-library/react-native/build/cleanup");

// Per-test budget. Jest's 5 s default is wall-clock: on a loaded machine
// (a full parallel run beside builds, simulators or a second jest) a worker
// can sit off-CPU for seconds, and a test that needs ~100 ms of CPU timed out
// — and a timeout inside an async act() then strands React's act scope, so
// every later test in that file failed with "Can't access .root on unmounted
// test renderer". The flakes with a real cause (expensive failure messages
// inside waitFor, wall-clock perf ceilings, debounces raced against waitFor)
// are fixed in their tests; this only stops pure CPU starvation from failing
// a run. A genuinely hung test still fails, just later.
jest.setTimeout(20_000);

// Runs after the test framework is installed (setupFilesAfterEnv), so the
// framework globals are available here. Clears every MMKV-backed store between
// tests, so module-level SwrCache instances (comments, wiki, community about…)
// don't leak cached values across test cases.
afterEach(async () => {
  // Unmount the test's tree FIRST. Hooks from setupFilesAfterEnv run before
  // the ones the test file registers (definition order), so without this the
  // resets below ran while RNTL's tree was still mounted: clearing offline /
  // reduce-motion / a11y state notified live components outside act() (act
  // warnings), and the first test's lazy requires of the modules below held
  // the tree mounted long enough for its timers (VirtualizedList's 50 ms
  // batch) to fire outside act too. RNTL's own cleanup hook then finds
  // nothing left to unmount. (Its cleanup queue is empty in suites that never
  // render, so this is free there.)
  await rntlCleanup.cleanupAsync();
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
  // Per-origin request budgets (module registry): a test's 429 pause or
  // spent window must not carry into the next test.
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("./janus/core/requestBudget").__resetBudgets();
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
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("./janus/app/seenPosts").__resetSeenPosts();
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("./janus/app/viewerPosts").__resetViewerPosts();
  } catch {
    /* suite may not transpile app code — fine */
  }
  // What was folded in a thread, kept for the session.
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("./janus/ui/screens/post/threadFolds").__resetFolds();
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
