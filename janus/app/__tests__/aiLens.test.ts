import {
  __resetAiLensMemory,
  cachedVerdict,
  markScratchText,
  sweepVerdictCache,
  unjudgeableReason,
  VERDICT_CACHE_CAP,
  VERDICT_MAX_AGE_MS,
  detectAi,
  judgedText,
  labelsFor,
  softmax,
  textKey,
  verdictSummary,
  DEFAULT_LABELS,
  MAX_WINDOWS,
  MIN_TOKENS,
  type PangramEngine,
} from "../aiLens";
import type { PangramTokenizer } from "../pangramTokenizer";
import { todayStats } from "../aiLensStats";

/** Tokenizer stub: 1 token per word, windows of `windowBody` words. */
const stubTokenizer = (windowBody = 510): PangramTokenizer => ({
  encode: (text) =>
    text
      .split(/\s+/)
      .filter(Boolean)
      .map((_, i) => 100 + i),
  encodeWindows(text, maxLen = windowBody + 2) {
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
});

const words = (n: number) =>
  Array.from({ length: n }, (_, i) => `w${i}`).join(" ");

const engineOf = (
  logitsPerWindow: number[][],
): PangramEngine & {
  calls: number[][][];
} => {
  const calls: number[][][] = [];
  return {
    calls,
    async classify(windows) {
      calls.push(windows);
      return windows.map((_, i) => logitsPerWindow[i % logitsPerWindow.length]);
    },
  };
};

describe("softmax / labels", () => {
  it("softmax is stable and sums to 1", () => {
    const p = softmax([1000, 1001, 999]);
    expect(p.reduce((a, b) => a + b, 0)).toBeCloseTo(1);
    expect(p[1]).toBeGreaterThan(p[0]);
  });

  it("labelsFor prefers checkpoint labels, falls back to Pangram's scheme", () => {
    expect(labelsFor(2, ["human", "ai"])).toEqual(["human", "ai"]);
    expect(labelsFor(4)).toEqual(DEFAULT_LABELS);
    expect(labelsFor(3)).toEqual(["Level 0", "Level 1", "Level 2"]);
  });
});

describe("detectAi", () => {
  const deps = (engine: PangramEngine, sha = "sha-a") => ({
    tokenizer: stubTokenizer(),
    engine,
    modelSha: sha,
  });

  it("refuses text below MIN_TOKENS", async () => {
    const engine = engineOf([[0, 0, 0, 9]]);
    const res = await detectAi(words(MIN_TOKENS - 1), deps(engine));
    expect(res).toEqual({ kind: "too-short", tokens: MIN_TOKENS - 1 });
    expect(engine.calls).toHaveLength(0);
  });

  it("returns the argmax verdict with calibrated-ish confidence", async () => {
    const engine = engineOf([[0, 0, 0, 6]]); // "fully AI" wins hard
    const res = await detectAi(words(60), deps(engine));
    if (res.kind !== "verdict") throw new Error("expected verdict");
    expect(res.verdict.index).toBe(3);
    expect(res.verdict.label).toBe("Fully AI-generated");
    expect(res.verdict.confidence).toBeGreaterThan(0.9);
    expect(res.verdict.windows).toBe(1);
    expect(verdictSummary(res.verdict)).toMatch(/^Likely fully ai-generated/i);
  });

  it("weights windows by token count and flags an AI-heavy section", async () => {
    // Window 1 (510 tokens): clearly human. Window 2 (90 tokens): clearly AI.
    const engine = engineOf([
      [8, 0, 0, 0],
      [0, 0, 0, 8],
    ]);
    const res = await detectAi(words(600), deps(engine, "sha-b"));
    if (res.kind !== "verdict") throw new Error("expected verdict");
    expect(res.verdict.index).toBe(0); // the long human window dominates
    expect(res.verdict.peakIndex).toBe(3); // …but the AI section surfaces
    expect(verdictSummary(res.verdict)).toMatch(/one section reads more AI/);
  });

  it("caps very long inputs at MAX_WINDOWS and says so", async () => {
    const engine = engineOf([[5, 0, 0, 0]]);
    const res = await detectAi(
      words(510 * (MAX_WINDOWS + 3)),
      deps(engine, "sha-c"),
    );
    if (res.kind !== "verdict") throw new Error("expected verdict");
    expect(res.verdict.windows).toBe(MAX_WINDOWS);
    expect(res.verdict.truncated).toBe(true);
  });

  it("caches by text + model revision — the engine runs once", async () => {
    const engine = engineOf([[0, 5, 0, 0]]);
    const text = words(80);
    const first = await detectAi(text, deps(engine, "sha-d"));
    const second = await detectAi(text, deps(engine, "sha-d"));
    expect(engine.calls).toHaveLength(1);
    expect(second).toEqual(first);
    // Different revision -> different cache namespace.
    await detectAi(text, deps(engine, "sha-e"));
    expect(engine.calls).toHaveLength(2);
  });

  describe("pictures in a text", () => {
    // As a Reddit photo reply's body reads once its token has a URL, and a
    // tokenizer that, like the real one, splits a URL at every symbol.
    const photo =
      "![](https://preview.redd.it/1abcd2efgh3e1.jpeg?width=1080&format=pjpg&auto=webp&s=0123456789abcdef0123456789abcdef01234567)";
    const bySymbol: PangramTokenizer = {
      ...stubTokenizer(),
      encode: (text) =>
        (text.match(/[a-z]+|\d|[^\sa-z\d]/gi) ?? []).map(() => 9),
    };
    const photoDeps = (engine: PangramEngine) => ({
      tokenizer: bySymbol,
      engine,
      modelSha: "sha-photo",
    });

    it("a reply that is only a photo is too short, not a verdict on its URL", async () => {
      const engine = engineOf([[0, 0, 0, 9]]);
      expect(bySymbol.encode(photo).length).toBeGreaterThan(MIN_TOKENS);
      for (const text of [photo, `nice one ${photo}\n`]) {
        const res = await detectAi(text, photoDeps(engine));
        expect(res.kind).toBe("too-short");
        expect(unjudgeableReason(text, "sha-photo")).toBe("too-short");
      }
      expect(engine.calls).toHaveLength(0);
    });

    it("judges only the words around it, and finds that verdict again", async () => {
      const engine = engineOf([[0, 0, 0, 9]]);
      const res = await detectAi(`${words(60)}\n\n${photo}`, photoDeps(engine));
      if (res.kind !== "verdict") throw new Error("expected verdict");
      expect(res.verdict.tokens).toBe(bySymbol.encode(words(60)).length);
      // The same words with the picture signed anew.
      const again = `${words(60)}\n\n${photo.replace("0123", "ffff")}`;
      expect(cachedVerdict(again, "sha-photo")).toEqual(res.verdict);
    });

    it("leaves text without one as it is, so cached verdicts keep their keys", () => {
      expect(judgedText(" a [link](https://x.y) and ![ no picture\n")).toBe(
        "a [link](https://x.y) and ![ no picture",
      );
    });
  });

  it("textKey separates near-identical texts and revisions", () => {
    expect(textKey("abc", "m1")).not.toBe(textKey("abd", "m1"));
    expect(textKey("abc", "m1")).not.toBe(textKey("abc", "m2"));
    expect(textKey("abc", "m1")).toBe(textKey("abc", "m1"));
  });

  it("textKey ignores surrounding whitespace so trimmed and raw bodies match", () => {
    // The prefetcher trims comment bodies; the thread view reads them raw.
    // Both must resolve to the same cache key or prefetched verdicts vanish.
    expect(textKey("  hello world\n", "m1")).toBe(textKey("hello world", "m1"));
    expect(textKey("\n\ntext\n", "rev")).toBe(textKey("text", "rev"));
  });

  it("rejects malformed engine output", async () => {
    const engine: PangramEngine = { classify: async () => [] };
    await expect(
      detectAi(words(80), {
        tokenizer: stubTokenizer(),
        engine,
        modelSha: "x",
      }),
    ).rejects.toThrow(/malformed/);
  });
});

describe("judged-today tally", () => {
  it("counts real inferences only — not cache hits or too-short refusals", async () => {
    const engine = engineOf([[0, 0, 0, 5]]);
    const deps = { tokenizer: stubTokenizer(), engine, modelSha: "sha-stats" };
    await detectAi(words(MIN_TOKENS - 1), deps); // refused
    const text = words(80);
    await detectAi(text, deps); // judged
    await detectAi(text, deps); // cache hit
    expect(todayStats()).toMatchObject({ judged: 1, windows: 1 });
  });
});

describe("verdict cache bounds (old revisions, age, cap)", () => {
  const { createMMKV } = jest.requireMock("react-native-mmkv") as {
    createMMKV: (o: { id: string }) => {
      set: (k: string, v: string) => void;
      getString: (k: string) => string | undefined;
      getAllKeys: () => string[];
    };
  };
  const store = () => createMMKV({ id: "janus.aiLens.v1" });
  const DAY = 24 * 60 * 60 * 1000;

  it("purges an old model revision's verdicts at launch, keeps the installed one's", async () => {
    const tok = stubTokenizer();
    const engine = engineOf([[0, 0, 0, 5]]);
    await detectAi(words(60), { tokenizer: tok, engine, modelSha: "oldsha00" });
    await detectAi(words(61), { tokenizer: tok, engine, modelSha: "newsha00" });
    expect(store().getAllKeys()).toHaveLength(2);
    expect(sweepVerdictCache("newsha00aaaa", 10 * DAY)).toBe(1);
    expect(cachedVerdict(words(60), "oldsha00")).toBeNull();
    expect(cachedVerdict(words(61), "newsha00")).not.toBeNull();
  });

  it("drops verdicts older than the max age; stamps legacy (un-dated) ones instead of dropping them", () => {
    const now = 100 * DAY;
    store().set(textKey("ancient", "s"), JSON.stringify({ index: 0, at: 1 }));
    store().set(textKey("legacy", "s"), JSON.stringify({ index: 0 }));
    store().set(textKey("fresh", "s"), JSON.stringify({ index: 0, at: now }));
    sweepVerdictCache("s", now);
    expect(cachedVerdict("ancient", "s")).toBeNull();
    expect(cachedVerdict("legacy", "s")).not.toBeNull();
    expect(cachedVerdict("fresh", "s")).not.toBeNull();
    expect(JSON.parse(store().getString(textKey("legacy", "s"))!).at).toBe(now);
    expect(now - 1).toBeGreaterThan(VERDICT_MAX_AGE_MS);
  });

  it("over the cap, the oldest-written verdicts go first", () => {
    const now = 10 * DAY;
    for (let i = 0; i < VERDICT_CACHE_CAP + 10; i++)
      store().set(
        textKey(`t${i}`, "s"),
        JSON.stringify({ index: 0, at: now - DAY + i }),
      );
    sweepVerdictCache("s", now);
    const left = store()
      .getAllKeys()
      .filter((k) => !k.startsWith("~"));
    expect(left.length).toBeLessThanOrEqual(VERDICT_CACHE_CAP);
    expect(cachedVerdict("t0", "s")).toBeNull();
    expect(cachedVerdict(`t${VERDICT_CACHE_CAP + 9}`, "s")).not.toBeNull();
  });

  it("an empty cache stays empty (no meta key — priorUse reads any key)", () => {
    sweepVerdictCache("s", 5 * DAY);
    expect(store().getAllKeys()).toEqual([]);
  });

  it("repeated reads hand back the same parsed object (feed rows keep their memo)", async () => {
    await detectAi(words(60), {
      tokenizer: stubTokenizer(),
      engine: engineOf([[5, 0, 0, 0]]),
      modelSha: "m",
    });
    __resetAiLensMemory();
    const a = cachedVerdict(words(60), "m");
    expect(a).not.toBeNull();
    expect(cachedVerdict(words(60), "m")).toBe(a);
    expect(a).not.toHaveProperty("at");
  });
});

describe("scratch texts (the speed test)", () => {
  it("are timed but never cached or counted in today's stats", async () => {
    const before = todayStats().judged;
    const text = words(80);
    markScratchText(text);
    const r = await detectAi(text, {
      tokenizer: stubTokenizer(),
      engine: engineOf([[0, 5, 0, 0]]),
      modelSha: "m",
    });
    expect(r.kind).toBe("verdict");
    expect(todayStats().judged).toBe(before);
    expect(cachedVerdict(text, "m")).toBeNull();
    // A later real check of the same text counts as usual.
    await detectAi(text, {
      tokenizer: stubTokenizer(),
      engine: engineOf([[0, 5, 0, 0]]),
      modelSha: "m",
    });
    expect(todayStats().judged).toBe(before + 1);
  });

  it("too-short texts are remembered as unjudgeable", async () => {
    await detectAi(words(10), {
      tokenizer: stubTokenizer(),
      engine: engineOf([[0, 0, 0, 0]]),
      modelSha: "m",
    });
    expect(unjudgeableReason(words(10), "m")).toBe("too-short");
  });
});
