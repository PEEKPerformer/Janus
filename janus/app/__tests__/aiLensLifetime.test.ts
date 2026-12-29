import {
  __resetLifetimeMemory,
  attributeLensItem,
  backfillLifetimeStats,
  COMMUNITY_MIN_SAMPLE,
  lensAttributionPending,
  lifetimeBackfillDue,
  lifetimeStats,
  noteLifetimeTooShort,
  noteLifetimeVerdict,
  resetLifetimeStats,
  topAiCommunities,
  TREND_DAYS,
} from "../aiLensLifetime";
import {
  __resetAiLensMemory,
  backfillLifetimeFromCache,
  detectAi,
  markScratchText,
  noteVerdictItem,
  textKey,
  type PangramEngine,
} from "../aiLens";
import { noteAiVerdict } from "../aiLensAutoMute";
import { localDay } from "../aiLensStats";
import type { PangramTokenizer } from "../pangramTokenizer";

const DAY = 24 * 60 * 60 * 1000;
const noon = new Date(2026, 9, 13, 12, 0, 0).getTime();
const v = (index: number, confidence = 0.8) => ({ index, confidence });

const REDDIT_POST = "reddit:www.reddit.com:post:t3_a";
const REDDIT_COMMENT = "reddit:www.reddit.com:comment:t1_a";
const LEMMY_COMMENT = "lemmy:lemmy.world:comment:7";

beforeEach(() => {
  __resetLifetimeMemory();
  __resetAiLensMemory();
});

describe("aiLensLifetime counting", () => {
  it("starts empty with a full 30-day series", () => {
    const s = lifetimeStats(noon);
    expect(s.judged).toBe(0);
    expect(s.first).toBeNull();
    expect(s.days).toHaveLength(TREND_DAYS);
    expect(s.days[TREND_DAYS - 1].day).toBe(localDay(noon));
  });

  it("counts levels, likely-AI and the confident threshold", () => {
    noteLifetimeVerdict("a", v(0), noon);
    noteLifetimeVerdict("b", v(1), noon);
    noteLifetimeVerdict("c", v(2), noon);
    noteLifetimeVerdict("d", v(3, 0.95), noon);
    noteLifetimeVerdict("e", v(3, 0.9), noon); // exactly the bar: counts
    noteLifetimeVerdict("f", v(3, 0.89), noon); // just under: doesn't
    noteLifetimeVerdict("g", v(2, 0.99), noon); // confident but not top level
    const s = lifetimeStats(noon);
    expect(s.judged).toBe(7);
    expect(s.levels).toEqual([1, 1, 2, 3]);
    expect(s.likelyAi).toBe(5);
    expect(s.confident).toBe(2);
    expect(s.first).toBe(noon);
  });

  it("clamps out-of-range level indexes onto the 4-level scale", () => {
    noteLifetimeVerdict("a", v(5), noon);
    noteLifetimeVerdict("b", v(-1), noon);
    expect(lifetimeStats(noon).levels).toEqual([1, 0, 0, 1]);
  });

  it("counts each text once", () => {
    expect(noteLifetimeVerdict("same", v(3), noon)).toBe(true);
    expect(noteLifetimeVerdict("same", v(0), noon + 1000)).toBe(false);
    expect(lifetimeStats(noon).judged).toBe(1);
  });

  it("counts too-short refusals once each, separate from verdicts", () => {
    expect(noteLifetimeTooShort("t", noon)).toBe(true);
    expect(noteLifetimeTooShort("t", noon)).toBe(false);
    // The same hash can still get a real verdict later (a different keyspace).
    expect(noteLifetimeVerdict("t", v(0), noon)).toBe(true);
    const s = lifetimeStats(noon);
    expect(s.tooShort).toBe(1);
    expect(s.judged).toBe(1);
  });

  it("keeps per-level daily buckets for the last 30 days, rolling", () => {
    noteLifetimeVerdict("a", v(3), noon - 2 * DAY);
    noteLifetimeVerdict("b", v(0), noon - 2 * DAY);
    noteLifetimeVerdict("c", v(2), noon);
    let s = lifetimeStats(noon);
    const twoAgo = s.days[TREND_DAYS - 3];
    expect(twoAgo).toMatchObject({ judged: 2, ai: 1 });
    expect(twoAgo.levels).toEqual([1, 0, 0, 1]);
    expect(s.days[TREND_DAYS - 1]).toMatchObject({ judged: 1, ai: 1 });

    // 29 days later the old day has rolled out of the window (and is pruned
    // on the next write); the all-time totals keep it.
    const later = noon + 29 * DAY;
    noteLifetimeVerdict("d", v(1), later);
    s = lifetimeStats(later);
    expect(s.days.reduce((n, d) => n + d.judged, 0)).toBe(2);
    expect(s.days[0].judged).toBe(1); // the "c" day is now the oldest
    expect(s.judged).toBe(4);
  });
});

describe("attribution (kind / source / community)", () => {
  it("counts kind and source once, only for fresh verdicts", () => {
    noteLifetimeVerdict("p", v(3), noon);
    noteLifetimeVerdict("c1", v(0), noon);
    noteLifetimeVerdict("c2", v(2), noon);
    expect(lensAttributionPending()).toBe(true);
    expect(attributeLensItem("p", { id: REDDIT_POST })).toBe(true);
    expect(attributeLensItem("p", { id: REDDIT_POST })).toBe(false); // once
    attributeLensItem("c1", { id: REDDIT_COMMENT });
    attributeLensItem("c2", { id: LEMMY_COMMENT });
    // A text never judged fresh this session (a cache hit) attributes nothing.
    expect(attributeLensItem("cached", { id: REDDIT_POST })).toBe(false);
    const s = lifetimeStats(noon);
    expect(s.kinds).toEqual({ post: 1, comment: 2 });
    expect(s.sources).toEqual({ reddit: 2, lemmy: 1 });
    expect(lensAttributionPending()).toBe(false);
  });

  it("counts a Hacker News comment by kind, outside the Reddit/Lemmy split", () => {
    noteLifetimeVerdict("h", v(1), noon);
    const id = "hn:news.ycombinator.com:comment:610";
    expect(attributeLensItem("h", { id })).toBe(true);
    const s = lifetimeStats(noon);
    expect(s.kinds).toEqual({ post: 0, comment: 1 });
    expect(s.sources).toEqual({ reddit: 0, lemmy: 0 });
  });

  it("ignores ids that aren't posts or comments", () => {
    noteLifetimeVerdict("x", v(0), noon);
    expect(
      attributeLensItem("x", { id: "reddit:www.reddit.com:user:t2_a" }),
    ).toBe(false);
    expect(lifetimeStats(noon).kinds).toEqual({ post: 0, comment: 0 });
  });

  it("ranks the top 3 AI-heavy communities with a minimum sample", () => {
    let n = 0;
    const feed = (
      community: { id: string; handle: string },
      judged: number,
      ai: number,
    ) => {
      for (let i = 0; i < judged; i++) {
        const id = `t${n++}`;
        noteLifetimeVerdict(id, v(i < ai ? 3 : 0), noon);
        attributeLensItem(id, { id: REDDIT_POST, community });
      }
    };
    const sub = (name: string) => ({
      id: `reddit:www.reddit.com:community:${name}`,
      handle: `r/${name}`,
    });
    feed(sub("a"), COMMUNITY_MIN_SAMPLE, 10); // 50%
    feed(sub("b"), 25, 20); // 80%
    feed(sub("c"), COMMUNITY_MIN_SAMPLE - 1, 19); // 100% but too small
    feed(sub("d"), 40, 4); // 10%
    feed(sub("e"), 30, 9); // 30%
    feed(sub("f"), 30, 0); // no AI: never ranks
    const top = topAiCommunities(3);
    expect(top.map((r) => r.handle)).toEqual(["r/b", "r/a", "r/e"]);
    expect(top[0]).toMatchObject({ judged: 25, ai: 20, share: 0.8 });
  });
});

describe("backfill and reset", () => {
  it("seeds from the cache exactly once, skipping already-counted texts", () => {
    noteLifetimeVerdict("known", v(0), noon);
    const entries = [
      { id: "known", index: 3, confidence: 0.99, at: noon - DAY },
      { id: "old", index: 3, confidence: 0.95, at: noon - 40 * DAY },
      { id: "recent", index: 2, confidence: 0.7, at: noon - DAY },
      { id: "undated", index: 0, confidence: 0.9 },
    ];
    expect(lifetimeBackfillDue()).toBe(true);
    expect(backfillLifetimeStats(() => entries, noon)).toBe(3);
    expect(lifetimeBackfillDue()).toBe(false);
    expect(backfillLifetimeStats(() => entries, noon)).toBe(0);
    const s = lifetimeStats(noon);
    expect(s.judged).toBe(4);
    expect(s.backfilled).toBe(3);
    expect(s.levels).toEqual([2, 0, 1, 1]);
    expect(s.confident).toBe(1);
    expect(s.first).toBe(noon - 40 * DAY);
    // Only the dated, in-window verdicts land in the trend.
    expect(s.days[TREND_DAYS - 2]).toMatchObject({ judged: 1, ai: 1 });
    expect(s.days[TREND_DAYS - 1].judged).toBe(2); // "known" + "undated"
  });

  it("reset zeroes everything, keeps dedupe and never re-backfills", () => {
    noteLifetimeVerdict("a", v(3), noon);
    attributeLensItem("a", {
      id: REDDIT_POST,
      community: { id: "reddit:www.reddit.com:community:x", handle: "r/x" },
    });
    noteLifetimeVerdict("b", v(2), noon);
    resetLifetimeStats(noon + DAY);
    let s = lifetimeStats(noon + DAY);
    expect(s.judged).toBe(0);
    expect(s.kinds).toEqual({ post: 0, comment: 0 });
    expect(s.since).toBe(noon + DAY);
    expect(s.first).toBeNull();
    expect(lensAttributionPending()).toBe(false);
    expect(topAiCommunities(3, 1)).toEqual([]);
    expect(lifetimeBackfillDue()).toBe(false);
    // A text counted before the reset still counts only once.
    expect(noteLifetimeVerdict("a", v(3), noon + DAY)).toBe(false);
    noteLifetimeVerdict("c", v(0), noon + DAY);
    s = lifetimeStats(noon + DAY);
    expect(s.judged).toBe(1);
  });

  it("loads a partial / corrupt blob: known fields kept, the rest zeroed", () => {
    const stores = (
      globalThis as { __mmkvById?: Map<string, Map<string, string>> }
    ).__mmkvById!;
    // Make sure the store exists, then hand-write an older/partial shape.
    lifetimeStats(noon);
    stores
      .get("janus.aiLensLifetime.v1")!
      .set(
        "stats",
        JSON.stringify({ v: 1, levels: [4, "x", 2], kinds: { post: 3 } }),
      );
    let s = lifetimeStats(noon);
    expect(s.levels).toEqual([4, 0, 2, 0]);
    expect(s.kinds).toEqual({ post: 3, comment: 0 });
    expect(s.sources).toEqual({ reddit: 0, lemmy: 0 });
    expect(s.judged).toBe(6);
    stores.get("janus.aiLensLifetime.v1")!.set("stats", "{not json");
    s = lifetimeStats(noon);
    expect(s.judged).toBe(0);
  });
});

/** Tokenizer stub: 1 token per word. */
const tokenizer: PangramTokenizer = {
  encode: (text) =>
    text
      .split(/\s+/)
      .filter(Boolean)
      .map((_, i) => 100 + i),
  encodeWindows(text, maxLen = 512) {
    const ids = this.encode(text);
    const body = maxLen - 2;
    const out: number[][] = [];
    for (let i = 0; i < ids.length; i += body)
      out.push([0, ...ids.slice(i, i + body), 2]);
    return out;
  },
  bosId: 0,
  eosId: 2,
  padId: 1,
};
const words = (n: number, tag = "w") =>
  Array.from({ length: n }, (_, i) => `${tag}${i}`).join(" ");
/** Always "fully AI" at high confidence. */
const aiEngine: PangramEngine = {
  classify: async (windows) => windows.map(() => [0, 0, 0, 8]),
};

describe("detector integration", () => {
  const deps = (sha = "sha-a") => ({
    tokenizer,
    engine: aiEngine,
    modelSha: sha,
  });

  it("counts a real judgement; a cache hit doesn't count again", async () => {
    const text = words(80);
    await detectAi(text, deps());
    await detectAi(text, deps()); // cache hit
    const s = lifetimeStats();
    expect(s.judged).toBe(1);
    expect(s.levels[3]).toBe(1);
    expect(s.confident).toBe(1);
  });

  it("a re-judge under a new model revision doesn't inflate the count", async () => {
    const text = words(80);
    await detectAi(text, deps("sha-a"));
    await detectAi(text, deps("sha-b")); // a cache miss → a real run
    expect(lifetimeStats().judged).toBe(1);
  });

  it("speed-test (scratch) texts are never counted", async () => {
    const text = words(80, "bench");
    markScratchText(text);
    await detectAi(text, deps());
    const short = words(5, "bench");
    markScratchText(short);
    await detectAi(short, deps());
    const s = lifetimeStats();
    expect(s.judged).toBe(0);
    expect(s.tooShort).toBe(0);
  });

  it("counts too-short refusals", async () => {
    await detectAi(words(5), deps());
    expect(lifetimeStats().tooShort).toBe(1);
  });

  it("attributes through noteVerdictItem and the auto-mute hook (even with auto-mute off)", async () => {
    const post = words(80, "p");
    const comment = words(90, "c");
    await detectAi(post, deps());
    await detectAi(comment, deps());
    noteVerdictItem(post, {
      id: REDDIT_POST,
      community: { id: "reddit:www.reddit.com:community:x", handle: "r/x" },
    });
    const verdict = (await detectAi(comment, deps())) as {
      kind: "verdict";
      verdict: Parameters<typeof noteAiVerdict>[1];
    };
    noteAiVerdict(
      {
        itemId: LEMMY_COMMENT,
        kind: "comment",
        postId: "lemmy:lemmy.world:post:1",
        text: comment,
        author: { id: "lemmy:lemmy.world:user:9", handle: "bob" },
      },
      verdict.verdict,
    );
    const s = lifetimeStats();
    expect(s.kinds).toEqual({ post: 1, comment: 1 });
    expect(s.sources).toEqual({ reddit: 1, lemmy: 1 });
    expect(topAiCommunities(3, 1).map((r) => r.handle)).toEqual(["r/x"]);
  });

  it("backfills from the real verdict cache once, deduped against live counts", async () => {
    // Two cached verdicts judged "before" stats existed: simulate by
    // clearing the counters (not the cache) after judging.
    await detectAi(words(80, "x"), deps());
    await detectAi(words(80, "y"), deps());
    // Wipe the stats + seen stores but keep the verdict cache: the state of
    // an install upgrading to this feature.
    const stores = (
      globalThis as { __mmkvById?: Map<string, Map<string, string>> }
    ).__mmkvById!;
    stores.get("janus.aiLensLifetime.v1")!.clear();
    stores.get("janus.aiLensSeen.v1")!.clear();
    __resetLifetimeMemory();
    await detectAi(words(80, "z"), deps()); // a live one, then the backfill
    expect(backfillLifetimeFromCache()).toBe(2);
    expect(backfillLifetimeFromCache()).toBe(0);
    const s = lifetimeStats();
    expect(s.judged).toBe(3);
    expect(s.backfilled).toBe(2);
    expect(textKey("abc")).toMatch(/^:/); // model-independent ids
  });
});
