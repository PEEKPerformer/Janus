import * as SecureStore from "expo-secure-store";
import { createMMKV } from "react-native-mmkv";

import {
  FLUSH_MS,
  MAX_TICK_GAP_MS,
  SESSION_CAP_MS,
  __resetUsageMemory,
  applyUsage,
  bumpUsage,
  coerceUsageStats,
  dayKey,
  displayStreak,
  emptyUsageStats,
  flushUsage,
  getUsageStats,
  isUsageTracking,
  loadUsageStats,
  markActiveDay,
  migrateLegacyUsage,
  notePostOpened,
  notePostsSeen,
  noteScroll,
  noteUsage,
  noteVote,
  resetUsageStats,
  setUsageTracking,
  shiftDayKey,
  usageSessionEnd,
  usageSessionStart,
  usageSessionTick,
} from "../usageStats";

const raw = createMMKV({ id: "janus.usageStats.v2" });
const stored = () => raw.getString("stats");

/** Local-time epoch ms (the module's day/hour math is local). */
const at = (y: number, mo: number, d: number, h = 12, mi = 0) =>
  new Date(y, mo - 1, d, h, mi).getTime();

beforeEach(() => {
  __resetUsageMemory();
  jest.useRealTimers();
});

/**
 * CPU milliseconds spent in `fn` (this process, user + system). The perf
 * ceilings below measure the work itself: wall-clock time also counts every
 * moment a loaded machine (parallel jest workers) kept this worker off-CPU,
 * which made them flake under a full run.
 */
function cpuMs(fn: () => void): number {
  const c0 = process.cpuUsage();
  fn();
  const d = process.cpuUsage(c0);
  return (d.user + d.system) / 1000;
}

describe("usageStats: counters (legacy API kept)", () => {
  it("starts empty", async () => {
    const s = await loadUsageStats();
    expect(s.postsOpened).toBe(0);
    expect(s.votesCast).toBe(0);
    expect(s.since).toBe(0);
  });

  it("bumps counters and stamps since once", async () => {
    await bumpUsage("postsOpened", 1000);
    await bumpUsage("postsOpened", 2000);
    await bumpUsage("votesCast", 3000);
    const s = await loadUsageStats();
    expect(s.postsOpened).toBe(2);
    expect(s.votesCast).toBe(1);
    expect(s.since).toBeGreaterThan(0);
  });

  it("splits votes by direction and ignores a cleared vote", () => {
    noteVote(1);
    noteVote(1);
    noteVote(-1);
    noteVote(0);
    const s = getUsageStats();
    expect(s.votesCast).toBe(3);
    expect(s.upvotes).toBe(2);
    expect(s.downvotes).toBe(1);
  });

  it("tracks posts seen / threads opened by network", () => {
    notePostsSeen("reddit", 3);
    notePostsSeen("lemmy");
    notePostOpened("lemmy");
    const s = getUsageStats();
    expect(s.postsSeen).toBe(4);
    expect(s.seenBySource).toEqual({ reddit: 3, lemmy: 1 });
    expect(s.postsOpened).toBe(1);
    expect(s.openedBySource).toEqual({ reddit: 0, lemmy: 1 });
  });

  it("counts Hacker News in the totals, not in the Reddit and Lemmy share", () => {
    notePostsSeen("hn", 2);
    notePostOpened("hn");
    const s = getUsageStats();
    expect(s.postsSeen).toBe(2);
    expect(s.postsOpened).toBe(1);
    expect(s.seenBySource).toEqual({ reddit: 0, lemmy: 0 });
    expect(s.openedBySource).toEqual({ reddit: 0, lemmy: 0 });
  });

  it("ignores zero, negative and non-finite amounts", () => {
    noteUsage("saves", 0);
    noteUsage("saves", -2);
    noteScroll("feed", NaN);
    noteScroll("feed", -10);
    expect(getUsageStats().saves).toBe(0);
    expect(getUsageStats().scrollPoints).toBe(0);
    expect(stored()).toBeUndefined();
  });
});

describe("usageStats: batching (no disk write per event)", () => {
  it("holds scroll deltas in memory until the flush timer fires", () => {
    jest.useFakeTimers();
    for (let i = 0; i < 500; i++) noteScroll("feed", 10);
    jest.advanceTimersByTime(FLUSH_MS - 1);
    expect(stored()).toBeUndefined();
    jest.advanceTimersByTime(1);
    expect(JSON.parse(stored()!).scrollPoints).toBe(5000);
    expect(JSON.parse(stored()!).scrollBySurface).toEqual({ feed: 5000 });
  });

  it("flush is a no-op with nothing pending", () => {
    flushUsage();
    expect(stored()).toBeUndefined();
    noteUsage("saves");
    flushUsage();
    const once = stored();
    flushUsage();
    expect(stored()).toBe(once);
  });

  it("noting 100k scroll events stays cheap", () => {
    const elapsed = cpuMs(() => {
      for (let i = 0; i < 100_000; i++) noteScroll("thread", 7);
    });
    expect(getUsageStats().scrollPoints).toBe(700_000);
    // ~a few ns each in practice; generous ceiling for slow CI.
    expect(elapsed).toBeLessThan(500);
  });

  it("the reducer folds a big delta quickly", () => {
    let s = emptyUsageStats();
    const elapsed = cpuMs(() => {
      for (let i = 0; i < 2000; i++)
        s = applyUsage(
          s,
          {
            counters: { postsSeen: 1 },
            scroll: { feed: 100 },
            foregroundMs: 1000,
            active: true,
          },
          at(2026, 1, 1) + i * 3_600_000,
        );
    });
    expect(elapsed).toBeLessThan(1000);
    expect(s.postsSeen).toBe(2000);
    // Only DAY_KEEP days of per-day time are kept.
    expect(Object.keys(s.dayMs).length).toBeLessThanOrEqual(121);
  });
});

describe("usageStats: opt-out", () => {
  it("defaults on, persists off, and drops what was pending", () => {
    expect(isUsageTracking()).toBe(true);
    noteScroll("feed", 100);
    setUsageTracking(false);
    noteUsage("saves");
    noteScroll("feed", 100);
    expect(getUsageStats().scrollPoints).toBe(0);
    expect(getUsageStats().saves).toBe(0);
    __resetUsageMemory(); // a relaunch re-reads the flag
    expect(isUsageTracking()).toBe(false);
    setUsageTracking(true);
    noteUsage("saves");
    expect(getUsageStats().saves).toBe(1);
  });
});

describe("usageStats: reset", () => {
  it("clears every tally but keeps the on/off choice", async () => {
    noteUsage("commentsPosted");
    noteScroll("reel", 900);
    expect(getUsageStats().commentsPosted).toBe(1);
    await resetUsageStats();
    const s = await loadUsageStats();
    expect(s.commentsPosted).toBe(0);
    expect(s.scrollPoints).toBe(0);
    expect(isUsageTracking()).toBe(true);
  });
});

describe("usageStats: v1 Keychain migration", () => {
  const legacy = {
    postsOpened: 40,
    commentsPosted: 3,
    postsCreated: 1,
    votesCast: 12,
    since: 1_700_000_000_000,
  };

  it("folds the old counters in once, keeping the earlier since", async () => {
    await SecureStore.setItemAsync(
      "janus.usageStats.v1",
      JSON.stringify(legacy),
    );
    noteUsage("postsOpened", 2); // activity before the migration ran
    await migrateLegacyUsage();
    await migrateLegacyUsage();
    const s = await loadUsageStats();
    expect(s.postsOpened).toBe(42);
    expect(s.commentsPosted).toBe(3);
    expect(s.postsCreated).toBe(1);
    expect(s.votesCast).toBe(12);
    expect(s.since).toBe(legacy.since);
    // Left in place: it's first-run evidence for priorUse.
    expect(
      await SecureStore.getItemAsync("janus.usageStats.v1"),
    ).not.toBeNull();
  });

  it("a reset never resurrects the v1 counters", async () => {
    await SecureStore.setItemAsync(
      "janus.usageStats.v1",
      JSON.stringify(legacy),
    );
    await migrateLegacyUsage();
    await resetUsageStats();
    __resetUsageMemory();
    const s = await loadUsageStats();
    expect(s.postsOpened).toBe(0);
    expect(await SecureStore.getItemAsync("janus.usageStats.v1")).toBeNull();
  });

  it("coerces the old shape (and junk) into the full v2 shape", () => {
    const s = coerceUsageStats({ ...legacy, hourMs: [1, 2], votesCast: -4 });
    expect(s.postsOpened).toBe(40);
    expect(s.votesCast).toBe(0);
    expect(s.hourMs).toHaveLength(24);
    expect(s.seenBySource).toEqual({ reddit: 0, lemmy: 0 });
    expect(coerceUsageStats(null)).toEqual(emptyUsageStats());
  });
});

describe("usageStats: local days and streaks", () => {
  it("shifts day keys across month, year and DST boundaries", () => {
    expect(shiftDayKey("2026-01-31", 1)).toBe("2026-02-01");
    expect(shiftDayKey("2026-12-31", 1)).toBe("2027-01-01");
    expect(shiftDayKey("2026-03-01", -1)).toBe("2026-02-28");
    // US/EU DST changes: still exactly one calendar day.
    expect(shiftDayKey("2026-03-08", 1)).toBe("2026-03-09");
    expect(shiftDayKey("2026-03-29", 1)).toBe("2026-03-30");
    expect(shiftDayKey("2026-11-01", 1)).toBe("2026-11-02");
    expect(dayKey(at(2026, 3, 8, 0, 30))).toBe("2026-03-08");
    expect(dayKey(at(2026, 3, 8, 23, 59))).toBe("2026-03-08");
  });

  it("extends on consecutive days, restarts after a gap, keeps the longest", () => {
    let s = emptyUsageStats();
    s = markActiveDay(s, "2026-10-01");
    s = markActiveDay(s, "2026-10-01"); // same day: no-op
    s = markActiveDay(s, "2026-10-02");
    s = markActiveDay(s, "2026-10-03");
    expect(s.currentStreak).toBe(3);
    expect(s.activeDays).toBe(3);
    s = markActiveDay(s, "2026-10-05"); // skipped the 4th
    expect(s.currentStreak).toBe(1);
    expect(s.longestStreak).toBe(3);
    expect(s.activeDays).toBe(4);
    s = markActiveDay(s, "2026-09-30"); // clock went backwards
    expect(s.activeDays).toBe(4);
  });

  it("shows a streak alive through today, broken after a missed day", () => {
    let s = emptyUsageStats();
    s = markActiveDay(s, "2026-10-12");
    s = markActiveDay(s, "2026-10-13");
    expect(displayStreak(s, at(2026, 10, 13))).toBe(2);
    expect(displayStreak(s, at(2026, 10, 14, 23))).toBe(2); // not over yet
    expect(displayStreak(s, at(2026, 10, 15, 1))).toBe(0);
    expect(displayStreak(emptyUsageStats(), at(2026, 10, 15))).toBe(0);
  });
});

describe("usageStats: foreground sessions", () => {
  it("counts ticks, attributes time to the local day and hour", () => {
    const t0 = at(2026, 10, 13, 21, 0);
    usageSessionStart(t0);
    usageSessionTick(t0 + 30_000);
    usageSessionTick(t0 + 60_000, true);
    usageSessionEnd(t0 + 75_000);
    const s = getUsageStats();
    expect(s.foregroundMs).toBe(75_000);
    expect(s.offlineMs).toBe(30_000);
    expect(s.hourMs[21]).toBe(75_000);
    expect(s.dayMs["2026-10-13"]).toBe(75_000);
    expect(s.activeDays).toBe(1);
    expect(s.lastActiveDay).toBe("2026-10-13");
  });

  it("never counts a suspended gap beyond one tick's worth", () => {
    const t0 = at(2026, 10, 13, 9);
    usageSessionStart(t0);
    usageSessionTick(t0 + 60 * 60_000); // JS was frozen for an hour
    expect(getUsageStats().foregroundMs).toBe(MAX_TICK_GAP_MS);
  });

  it("caps one session, and a new session starts fresh", () => {
    const t0 = at(2026, 10, 13, 8);
    usageSessionStart(t0);
    let now = t0;
    for (let i = 0; i < 500; i++) usageSessionTick((now += 30_000)); // 4h10m
    expect(getUsageStats().foregroundMs).toBe(SESSION_CAP_MS);
    usageSessionEnd(now);
    usageSessionStart(now + 1000);
    usageSessionTick(now + 31_000);
    expect(getUsageStats().foregroundMs).toBe(SESSION_CAP_MS + 30_000);
  });

  it("a session over midnight makes the new day active too", () => {
    const t0 = at(2026, 10, 13, 23, 59);
    usageSessionStart(t0);
    usageSessionTick(t0 + 61_000);
    const s = getUsageStats();
    expect(s.activeDays).toBe(2);
    expect(s.currentStreak).toBe(2);
  });

  it("does nothing without a session, or while tracking is off", () => {
    usageSessionTick(at(2026, 10, 13));
    expect(stored()).toBeUndefined();
    setUsageTracking(false);
    usageSessionStart(at(2026, 10, 13));
    usageSessionTick(at(2026, 10, 13) + 30_000);
    expect(getUsageStats().foregroundMs).toBe(0);
    expect(getUsageStats().activeDays).toBe(0);
  });
});
