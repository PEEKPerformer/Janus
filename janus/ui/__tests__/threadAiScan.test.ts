import {
  scanCandidates,
  scanThreadComments,
  visibleFirstOrder,
  THREAD_SCAN_CAP,
} from "../threadAiScan";
import { AiJobCancelledError } from "../../app/aiLensQueue";
import type { Comment } from "../../core/model";
import type { AiLensResult } from "../../app/aiLens";

const c = (
  id: string,
  over: { parentId?: string; score?: number; text?: string } = {},
): Comment =>
  ({
    id,
    parentId: over.parentId,
    score: over.score ?? 0,
    body: { text: over.text ?? `comment ${id}` },
  }) as unknown as Comment;

const verdict = (index: number): AiLensResult => ({
  kind: "verdict",
  verdict: {
    index,
    label: "x",
    probs: [],
    confidence: 0.9,
    peakIndex: index,
    windows: 1,
    tokens: 60,
    truncated: false,
  },
});

describe("scanCandidates", () => {
  it("orders roots by score, then replies, capped", () => {
    const comments = [
      c("r-low", { score: 1 }),
      c("reply-hot", { parentId: "r-low", score: 99 }),
      c("r-high", { score: 50 }),
      c("empty", { score: 80, text: "  " }),
    ];
    expect(scanCandidates(comments).map((x) => x.id)).toEqual([
      "r-high",
      "r-low",
      "reply-hot",
    ]);
    expect(scanCandidates(comments, 2).map((x) => x.id)).toEqual([
      "r-high",
      "r-low",
    ]);
  });

  it("spends nothing on a comment that is only a picture", () => {
    const photo = "![](https://preview.redd.it/a.jpeg?width=1080&s=abc)";
    expect(
      scanCandidates([
        c("photo", { score: 9, text: photo }),
        c("captioned", { text: `look at this ${photo}` }),
      ]).map((x) => x.id),
    ).toEqual(["captioned"]);
  });

  it("defaults to a bounded budget", () => {
    const many = Array.from({ length: 100 }, (_, i) => c(`c${i}`));
    expect(scanCandidates(many)).toHaveLength(THREAD_SCAN_CAP);
  });
});

describe("scanThreadComments", () => {
  it("judges unjudged comments, skips judged ones, reports progress", async () => {
    const comments = [c("a", { score: 3 }), c("b", { score: 2 }), c("c")];
    const check = jest.fn(async () => verdict(3));
    const seen: [string, AiLensResult][] = [];
    const progress: number[] = [];
    const summary = await scanThreadComments(comments, {
      check,
      onVerdict: (id, res) => seen.push([id, res]),
      alreadyJudged: (id) => id === "b",
      onProgress: (p) => progress.push(p.done),
    });
    expect(summary).toEqual({
      judged: 2,
      tooShort: 0,
      failed: 0,
      cancelled: false,
    });
    expect(check).toHaveBeenCalledTimes(2);
    expect(seen.map(([id]) => id)).toEqual(["a", "c"]);
    expect(progress[progress.length - 1]).toBe(2);
  });

  it("counts too-short refusals separately and survives failures", async () => {
    const comments = [c("a"), c("b"), c("x")];
    const check = jest
      .fn<Promise<AiLensResult>, [string]>()
      .mockResolvedValueOnce({ kind: "too-short", tokens: 5 })
      .mockRejectedValueOnce(new Error("engine hiccup"))
      .mockResolvedValueOnce(verdict(0));
    const summary = await scanThreadComments(comments, {
      check,
      onVerdict: () => {},
      alreadyJudged: () => false,
    });
    expect(summary).toEqual({
      judged: 1,
      tooShort: 1,
      failed: 1,
      cancelled: false,
    });
  });

  it("filters judged comments BEFORE the cap — repeat scans dig deeper", async () => {
    const comments = [
      c("a", { score: 9 }),
      c("b", { score: 8 }),
      c("d", { score: 7 }),
      c("e", { score: 6 }),
    ];
    const judged = new Set(["a", "b"]);
    const seen: string[] = [];
    const summary = await scanThreadComments(comments, {
      check: async () => verdict(0),
      onVerdict: (id) => seen.push(id),
      alreadyJudged: (id) => judged.has(id),
      cap: 2,
    });
    // A top-slice-then-filter would have scanned nothing (a, b already done);
    // the next batch (d, e) gets the budget instead.
    expect(seen).toEqual(["d", "e"]);
    expect(summary.judged).toBe(2);
  });

  it("paces between inferences when asked (automatic scans)", async () => {
    const sleeps: number[] = [];
    await scanThreadComments([c("a"), c("b"), c("d")], {
      check: async () => verdict(0),
      onVerdict: () => {},
      alreadyJudged: () => false,
      paceMs: 250,
      sleep: async (ms) => void sleeps.push(ms),
    });
    expect(sleeps).toEqual([250, 250]); // breathers between, not after the last
  });

  it("stops when asked and says so", async () => {
    let calls = 0;
    const summary = await scanThreadComments([c("a"), c("b"), c("d")], {
      check: async () => {
        calls++;
        return verdict(1);
      },
      onVerdict: () => {},
      alreadyJudged: () => false,
      shouldStop: () => calls >= 1,
    });
    expect(summary.cancelled).toBe(true);
    expect(summary.judged).toBe(1);
  });
});

describe("scanThreadComments — whole-thread passes (Neural Engine)", () => {
  const many = (n: number) =>
    Array.from({ length: n }, (_, i) => c(`c${i}`, { score: n - i }));

  it("an unlimited cap judges EVERY comment, not a top slice", async () => {
    const comments = many(120);
    const seen: string[] = [];
    const summary = await scanThreadComments(comments, {
      check: async () => verdict(0),
      onVerdict: (id) => seen.push(id),
      alreadyJudged: () => false,
      cap: Number.POSITIVE_INFINITY,
    });
    expect(summary.judged).toBe(120);
    expect(new Set(seen).size).toBe(120);
  });

  it("the CPU cap still bounds a pass", async () => {
    const summary = await scanThreadComments(many(50), {
      check: async () => verdict(0),
      onVerdict: () => {},
      alreadyJudged: () => false,
      cap: () => 12,
    });
    expect(summary.judged).toBe(12);
  });

  it("follows a live order (re-read each pick) and picks up late arrivals", async () => {
    const shown = [c("a"), c("b"), c("d")];
    let order = shown;
    const seen: string[] = [];
    await scanThreadComments(shown, {
      check: async (text) => {
        // The reader scrolls / loads more mid-pass.
        if (text === "comment a") order = [c("late"), c("d"), c("b")];
        return verdict(0);
      },
      onVerdict: (id) => seen.push(id),
      alreadyJudged: () => false,
      order: () => order,
      cap: Number.POSITIVE_INFINITY,
    });
    expect(seen).toEqual(["a", "late", "d", "b"]);
  });

  it("keeps `lookahead` checks in flight so the thread's next job is always queued", async () => {
    let inflight = 0;
    let peak = 0;
    await scanThreadComments(many(6), {
      check: async () => {
        inflight++;
        peak = Math.max(peak, inflight);
        await new Promise((r) => setTimeout(r, 1));
        inflight--;
        return verdict(0);
      },
      onVerdict: () => {},
      alreadyJudged: () => false,
      cap: Number.POSITIVE_INFINITY,
      lookahead: 2,
    });
    expect(peak).toBe(2);
  });

  it("a queue cancellation (leaving the screen) ends the pass as cancelled", async () => {
    let n = 0;
    const summary = await scanThreadComments(many(5), {
      check: async () => {
        if (++n >= 2) throw new AiJobCancelledError();
        return verdict(1);
      },
      onVerdict: () => {},
      alreadyJudged: () => false,
      cap: Number.POSITIVE_INFINITY,
    });
    expect(summary).toMatchObject({ judged: 1, failed: 0, cancelled: true });
    expect(n).toBe(2); // stopped picking after the cancellation
  });
});

describe("visibleFirstOrder", () => {
  it("on-screen rows downward, then above nearest-first, then hidden by score", () => {
    const rows = ["r0", "r1", "r2", "r3", "r4"].map((id) => c(id));
    const hidden = [
      c("h-low", { parentId: "r1", score: 1 }),
      c("h-high", { parentId: "r1", score: 9 }),
    ];
    const order = visibleFirstOrder(rows, 2, [...rows, ...hidden]);
    expect(order.map((x) => x.id)).toEqual([
      "r2",
      "r3",
      "r4",
      "r1",
      "r0",
      "h-high",
      "h-low",
    ]);
  });

  it("an anchor of -1 (header on screen) starts at the top", () => {
    const rows = [c("a"), c("b")];
    expect(visibleFirstOrder(rows, -1, rows).map((x) => x.id)).toEqual([
      "a",
      "b",
    ]);
  });
});
