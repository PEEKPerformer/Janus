import { applyUsage, emptyUsageStats, type UsageStats } from "../usageStats";
import {
  FAVORITE_HOUR_MIN_MS,
  favoriteHour,
  formatDuration,
  readingShare,
  spokenDuration,
  weeklyMinutes,
} from "../usageInsights";

const at = (y: number, mo: number, d: number, h = 12) =>
  new Date(y, mo - 1, d, h).getTime();

function withTime(entries: [number, number][]): UsageStats {
  let s = emptyUsageStats();
  for (const [when, ms] of entries)
    s = applyUsage(s, { foregroundMs: ms }, when);
  return s;
}

describe("weeklyMinutes", () => {
  it("buckets per-day time into rolling 7-day windows, oldest first", () => {
    const now = at(2026, 10, 13);
    const s = withTime([
      [at(2026, 10, 13), 10 * 60_000], // this week
      [at(2026, 10, 7), 5 * 60_000], // this week (7th day back)
      [at(2026, 10, 6), 20 * 60_000], // last week
      [at(2026, 8, 19), 60 * 60_000], // oldest bucket (Aug 19–25)
      [at(2026, 8, 1), 99 * 60_000], // too old to show
    ]);
    const w = weeklyMinutes(s, now);
    expect(w).toHaveLength(8);
    expect(w[7]).toEqual({
      start: "2026-10-07",
      end: "2026-10-13",
      minutes: 15,
    });
    expect(w[6]).toMatchObject({
      start: "2026-09-30",
      end: "2026-10-06",
      minutes: 20,
    });
    expect(w[0]).toMatchObject({
      start: "2026-08-19",
      end: "2026-08-25",
      minutes: 60,
    });
    expect(w.reduce((a, b) => a + b.minutes, 0)).toBe(95);
  });

  it("is all zeros with no data", () => {
    expect(
      weeklyMinutes(emptyUsageStats(), at(2026, 10, 13)).every(
        (b) => b.minutes === 0,
      ),
    ).toBe(true);
  });
});

describe("favoriteHour", () => {
  it("needs enough data, then picks the busiest local hour", () => {
    expect(favoriteHour(withTime([[at(2026, 10, 1, 21), 60_000]]))).toBeNull();
    const s = withTime([
      [at(2026, 10, 1, 8), 10 * 60_000],
      [at(2026, 10, 1, 21), FAVORITE_HOUR_MIN_MS],
    ]);
    expect(favoriteHour(s)).toBe(21);
  });
});

describe("readingShare", () => {
  it("combines posts seen and threads opened per network", () => {
    const s = emptyUsageStats();
    expect(readingShare(s)).toBeNull();
    s.seenBySource = { reddit: 50, lemmy: 30 };
    s.openedBySource = { reddit: 10, lemmy: 10 };
    expect(readingShare(s)).toEqual({
      reddit: 60,
      lemmy: 40,
      total: 100,
      redditShare: 0.6,
    });
  });
});

describe("durations", () => {
  it("formats compactly and speaks in words", () => {
    expect(formatDuration(0)).toBe("0m");
    expect(formatDuration(20_000)).toBe("<1m");
    expect(formatDuration(45 * 60_000)).toBe("45m");
    expect(formatDuration(200 * 60_000)).toBe("3h 20m");
    expect(formatDuration(120 * 60_000)).toBe("2h");
    expect(formatDuration(1234 * 3_600_000)).toBe("1,234h");
    expect(spokenDuration(0)).toBe("0 minutes");
    expect(spokenDuration(20_000)).toBe("less than a minute");
    expect(spokenDuration(61 * 60_000)).toBe("1 hour 1 minute");
    expect(spokenDuration(200 * 60_000)).toBe("3 hours 20 minutes");
  });
});
