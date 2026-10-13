import { benchSummary, lastBench, runAiBench } from "../aiLensBench";
import { cachedVerdict, detectAi, type AiLensResult } from "../aiLens";
import { todayStats } from "../aiLensStats";

const ok: AiLensResult = { kind: "too-short", tokens: 1 };

describe("runAiBench", () => {
  it("times the full window and the short check separately, and persists", async () => {
    // now() is consulted exactly four times: t0, t1, t2, and the timestamp
    // (the warmup check is untimed).
    const ticks = [0, 3200, 3650, 3650];
    const now = () => ticks.shift() ?? 9999;
    const texts: string[] = [];
    const result = await runAiBench(
      async (t) => {
        texts.push(t);
        return ok;
      },
      { now, salt: "fixed" },
    );
    expect(result.fullMs).toBe(3200);
    expect(result.shortMs).toBe(450);
    // warmup (untimed), then full, then short
    expect(texts).toHaveLength(3);
    expect(texts[0]).toContain("Warmup");
    expect(texts[1].length).toBeGreaterThan(texts[2].length);
    // Salted so the verdict cache can't fake an instant result.
    expect(texts[1]).toContain("fixed");
    expect(lastBench()).toMatchObject({ fullMs: 3200, shortMs: 450 });
  });

  it("doesn't inflate 'judged today' or the verdict cache", async () => {
    const before = todayStats().judged;
    const engine = {
      classify: async (w: number[][]) => w.map(() => [3, 0, 0, 0]),
    };
    const tokenizer = {
      encode: (t: string) => t.split(/\s+/).map((_, i) => 10 + i),
      encodeWindows(t: string) {
        return [[0, ...this.encode(t).slice(0, 510), 2]];
      },
      bosId: 0,
      eosId: 2,
      padId: 1,
    };
    const texts: string[] = [];
    await runAiBench(
      (t) => {
        texts.push(t);
        return detectAi(t, { tokenizer, engine, modelSha: "m" });
      },
      { salt: "s1" },
    );
    expect(todayStats().judged).toBe(before);
    for (const t of texts) expect(cachedVerdict(t, "m")).toBeNull();
  });

  it("benchSummary speaks seconds and milliseconds", () => {
    expect(
      benchSummary({ backend: "XNNPACK", fullMs: 3200, shortMs: 450, at: 1 }),
    ).toBe("XNNPACK · 3.2s full window · 450ms typical comment");
    expect(
      benchSummary({ backend: null, fullMs: 900, shortMs: 80, at: 1 }),
    ).toMatch(/^engine · 900ms/);
  });
});
