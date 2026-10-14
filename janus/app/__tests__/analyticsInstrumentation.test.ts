import { configureAnalytics } from "../analytics";
import {
  foregroundElapsed,
  foregroundMark,
  noteAppState,
  onForeground,
  __resetForegroundClock,
} from "../foregroundClock";
import { judgedReport, type JudgedBaseline } from "../aiLensDailyReport";
import type { LifetimeStats } from "../aiLensLifetime";
import { trackPackRun, type PackSummary } from "../packer";
import { feedPageShape } from "../../ui/hooks";
import { AggregateFeedError, type SourceFailure } from "../../ui/feedFailures";
import {
  NetworkError,
  RateLimitError,
  type RateLimitInfo,
} from "../../core/errors";
import { makeLemmyFetchJson } from "../../sources/lemmy";

function capturing() {
  const events: { event: string; props: Record<string, unknown> }[] = [];
  configureAnalytics({
    capture: (event, props) => void events.push({ event, props: props ?? {} }),
    screen: () => {},
  });
  return events;
}

afterEach(() => configureAnalytics(null));

describe("foreground clock", () => {
  beforeEach(() => __resetForegroundClock());

  it("subtracts time spent in the background and flags it", () => {
    const mark = foregroundMark(1_000);
    noteAppState("background", 2_000);
    noteAppState("active", 92_000); // 90 s locked
    const took = foregroundElapsed(mark, 93_000);
    expect(took).toEqual({ ms: 2_000, backgrounded: true });
  });

  it("is plain elapsed time when the app stayed in front", () => {
    const mark = foregroundMark(1_000);
    noteAppState("inactive", 1_500); // Control Center: JS keeps running
    noteAppState("active", 1_700);
    expect(foregroundElapsed(mark, 2_200)).toEqual({
      ms: 1_200,
      backgrounded: false,
    });
  });

  it("excludes the ongoing background stretch too", () => {
    const mark = foregroundMark(0);
    noteAppState("background", 500);
    expect(foregroundElapsed(mark, 10_000)).toEqual({
      ms: 500,
      backgrounded: true,
    });
  });

  it("notifies foreground listeners on return", () => {
    const fn = jest.fn();
    const off = onForeground(fn);
    noteAppState("background", 0);
    noteAppState("active", 10);
    off();
    noteAppState("background", 20);
    noteAppState("active", 30);
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe("feed_page shape", () => {
  const failure = (source: "reddit" | "lemmy"): SourceFailure => ({
    key: `${source}:x`,
    source,
    instance: "x",
    guest: true,
    error: new Error("nope"),
  });

  it("names the networks a page touched, never ids", () => {
    expect(
      feedPageShape({ items: [{ source: "reddit" }, { source: "reddit" }] }),
    ).toEqual({ source: "reddit", failed: 0 });
    expect(
      feedPageShape({ items: [{ source: "reddit" }, { source: "lemmy" }] }),
    ).toEqual({ source: "mixed", failed: 0 });
    expect(feedPageShape({ items: [1, 2] })).toEqual({
      source: undefined,
      failed: 0,
    });
  });

  it("counts failed sources (partial pages, aggregate and single errors)", () => {
    const partial = Object.assign(
      { items: [{ source: "lemmy" }] },
      { partialFailures: [failure("reddit")] },
    );
    expect(feedPageShape(partial)).toEqual({ source: "mixed", failed: 1 });
    expect(
      feedPageShape(
        null,
        new AggregateFeedError([failure("lemmy"), failure("lemmy")]),
      ),
    ).toEqual({ source: "lemmy", failed: 2 });
    expect(feedPageShape(null, new RateLimitError())).toEqual({
      source: undefined,
      failed: 1,
    });
  });
});

describe("ai_lens_judged daily aggregate", () => {
  const stats = (o: Partial<LifetimeStats> = {}): LifetimeStats =>
    ({
      judged: 100,
      likelyAi: 10,
      tooShort: 5,
      kinds: { post: 20, comment: 80 },
      since: 1,
      backfilled: 0,
      ...o,
    }) as LifetimeStats;
  const base = (o: Partial<JudgedBaseline> = {}): JudgedBaseline => ({
    day: "2026-10-12",
    since: 1,
    backfilled: 0,
    posts: 10,
    comments: 50,
    judged: 60,
    ai: 4,
    tooShort: 3,
    ...o,
  });

  it("sends yesterday's delta once, counts only", () => {
    const { props, next } = judgedReport(stats(), base(), "2026-10-13");
    expect(props).toEqual({
      posts: 10,
      comments: 30,
      judged: 40,
      ai_share: 0.15,
      too_short: 2,
    });
    expect(next.day).toBe("2026-10-13");
    // Same day again: nothing.
    expect(judgedReport(stats(), next, "2026-10-13").props).toBeNull();
  });

  it("baselines silently on first sight, reset, backfill or no activity", () => {
    expect(judgedReport(stats(), null, "2026-10-13").props).toBeNull();
    expect(
      judgedReport(stats({ since: 99 }), base(), "2026-10-13").props,
    ).toBeNull();
    expect(
      judgedReport(stats({ backfilled: 30 }), base(), "2026-10-13").props,
    ).toBeNull();
    const idle = base({
      posts: 20,
      comments: 80,
      judged: 100,
      ai: 10,
      tooShort: 5,
    });
    expect(judgedReport(stats(), idle, "2026-10-13").props).toBeNull();
  });
});

describe("pack lifecycle events", () => {
  const summary = (o: Partial<PackSummary> = {}): PackSummary => ({
    total: 40,
    packed: 30,
    partial: 2,
    failed: 1,
    cancelled: false,
    skipped: 0,
    bytes: 52 * 1024 * 1024,
    images: 120,
    budgetReached: false,
    ...o,
  });

  it("pack_completed carries counts, size and duration", () => {
    const events = capturing();
    trackPackRun(summary(), 95_400, true);
    expect(events[0].event).toBe("pack_completed");
    expect(events[0].props).toMatchObject({
      threads: 30,
      partial: 2,
      failed: 1,
      images: 120,
      mb: 52,
      duration_s: 95,
      reason: "done",
      auto: true,
      budget_reached: false,
    });
  });

  it("pack_stopped carries why", () => {
    const events = capturing();
    trackPackRun(
      summary({ cancelled: true, interrupted: "background" }),
      1_000,
      true,
    );
    expect(events[0]).toMatchObject({
      event: "pack_stopped",
      props: { reason: "background" },
    });
  });
});

describe("Lemmy rate-limit telemetry", () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  function respond429(retryAfter: string | null) {
    global.fetch = jest.fn(async () => ({
      ok: false,
      status: 429,
      headers: {
        get: (h: string) => (h === "Retry-After" ? retryAfter : null),
      },
      clone: () => ({ json: async () => ({}) }),
    })) as unknown as typeof fetch;
  }

  it("reports a 429 with Retry-After (throttled), and the error carries it", async () => {
    const infos: RateLimitInfo[] = [];
    const fetchJson = makeLemmyFetchJson({
      onRateLimited: (i) => infos.push(i),
    });
    respond429("30");
    await expect(
      fetchJson("https://lemmy.test/api/v3/post/list"),
    ).rejects.toMatchObject({ code: "RATE_LIMITED", retryAfterSeconds: 30 });
    // A burst right after doesn't spam the event.
    await expect(
      fetchJson("https://lemmy.test/api/v3/post/list"),
    ).rejects.toBeInstanceOf(RateLimitError);
    // The instance's low-priority requests are held for the Retry-After.
    expect(infos).toEqual([{ retryAfterSeconds: 30, cooldownSeconds: 30 }]);
  });

  it("no Retry-After header → has none", async () => {
    const infos: RateLimitInfo[] = [];
    respond429(null);
    await expect(
      makeLemmyFetchJson({ onRateLimited: (i) => infos.push(i) })(
        "https://lemmy.test/api/v3/site",
      ),
    ).rejects.toBeInstanceOf(RateLimitError);
    // No Retry-After: the Lemmy default pause (30 s).
    expect(infos).toEqual([
      { retryAfterSeconds: undefined, cooldownSeconds: 30 },
    ]);
  });

  it("other failures don't report", async () => {
    const onRateLimited = jest.fn();
    global.fetch = jest.fn(async () => {
      throw new TypeError("Network request failed");
    }) as unknown as typeof fetch;
    await expect(
      makeLemmyFetchJson({ onRateLimited })("https://lemmy.test/api/v3/site"),
    ).rejects.toBeInstanceOf(NetworkError);
    expect(onRateLimited).not.toHaveBeenCalled();
  });
});
