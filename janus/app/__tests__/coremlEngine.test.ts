import {
  coreMlPoisoned,
  coreMlCrashCount,
  resetCoreMlFence,
  loadCoreMlEngine,
  coreMlLoadFail,
  createCoreMlEngine,
  nativeConditions,
} from "../coremlEngine";

/**
 * The crash budget and its recovery. The native module is absent under Jest
 * (requireNativeModule throws), so no real compile happens — but the budget
 * is pure MMKV logic: it must self-heal a transient failure yet stop thrashing
 * on a deterministic one, and recover without a re-download.
 */
describe("Core ML crash budget", () => {
  // Reach the same MMKV-backed fence the module uses (id janus.coreml.v1).
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { createMMKV } = require("react-native-mmkv");
  const fence = createMMKV({ id: "janus.coreml.v1" });

  beforeEach(() => resetCoreMlFence());

  it("starts unpoisoned with a zero crash count", () => {
    expect(coreMlPoisoned()).toBe(false);
    expect(coreMlCrashCount()).toBe(0);
  });

  it("tolerates one native crash, gives up on the second (bounded, no thrash)", () => {
    // Simulate a compile that set in-flight and died natively (process gone).
    fence.set("compileInFlight", "1");
    expect(coreMlPoisoned()).toBe(false); // 1 crash — still within budget
    expect(coreMlCrashCount()).toBe(1);

    // The in-flight flag was consumed, so re-checking this session never
    // double-counts the same crash.
    expect(coreMlCrashCount()).toBe(1);

    // A second crash exhausts the budget.
    fence.set("compileInFlight", "1");
    expect(coreMlPoisoned()).toBe(true);
    expect(coreMlCrashCount()).toBe(2);
  });

  it("resetCoreMlFence clears the budget — recovery without a re-download", () => {
    fence.set("compileCrashes", "2");
    expect(coreMlPoisoned()).toBe(true);
    resetCoreMlFence();
    expect(coreMlPoisoned()).toBe(false);
    expect(coreMlCrashCount()).toBe(0);
  });

  it("ignores the legacy binary poison flag (upgrade grants a fresh budget)", () => {
    fence.set("poisoned", "1"); // pre-budget scheme
    expect(coreMlPoisoned()).toBe(false);
  });

  it("module absent ⇒ null, not mislabeled as a spent budget", async () => {
    const engine = await loadCoreMlEngine("/tmp/pkg", "key", 1);
    expect(engine).toBeNull();
    expect(coreMlLoadFail()).not.toBe("poisoned");
  });
});

describe("createCoreMlEngine (static [1,512] windows)", () => {
  it("pads every window to 512 with a matching attention mask", async () => {
    const classify = jest.fn(async () => [0.1, 0.2, 0.3, 0.4]);
    const engine = createCoreMlEngine({ classify }, 7);
    await engine.classify([[0, 5, 6, 2]]);
    const [ids, mask] = classify.mock.calls[0] as unknown as [
      number[],
      number[],
    ];
    expect(ids).toHaveLength(512);
    expect(ids.slice(0, 5)).toEqual([0, 5, 6, 2, 7]);
    expect(mask.slice(0, 5)).toEqual([1, 1, 1, 1, 0]);
    expect(mask.reduce((a, b) => a + b, 0)).toBe(4);
  });

  it("sends a long post's windows in ONE batch call when the module has it", async () => {
    const classify = jest.fn(async () => [0, 0, 0, 1]);
    const classifyBatch = jest.fn(async (ids: number[][]) =>
      ids.map((_, i) => [i, 0, 0, 0]),
    );
    const engine = createCoreMlEngine({ classify, classifyBatch });
    const out = await engine.classify([[1], [2], [3]]);
    expect(classifyBatch).toHaveBeenCalledTimes(1);
    expect(classify).not.toHaveBeenCalled();
    expect(out).toEqual([
      [0, 0, 0, 0],
      [1, 0, 0, 0],
      [2, 0, 0, 0],
    ]);
    const [ids, masks] = classifyBatch.mock.calls[0] as unknown as [
      number[][],
      number[][],
    ];
    expect(ids.every((w) => w.length === 512)).toBe(true);
    expect(masks.every((w) => w.length === 512)).toBe(true);
  });

  it("single windows (comments) and older builds use per-window calls", async () => {
    const classify = jest.fn(async () => [0, 0, 0, 1]);
    const classifyBatch = jest.fn(async () => [[9]]);
    await createCoreMlEngine({ classify, classifyBatch }).classify([[1]]);
    expect(classifyBatch).not.toHaveBeenCalled();
    const legacy = jest.fn(async () => [1, 0, 0, 0]);
    const out = await createCoreMlEngine({ classify: legacy }).classify([
      [1],
      [2],
    ]);
    expect(legacy).toHaveBeenCalledTimes(2);
    expect(out).toHaveLength(2);
  });
});

describe("nativeConditions", () => {
  it("module absent (Jest, sim, Android) ⇒ no functions, never a throw", () => {
    expect(nativeConditions()).toEqual({});
  });
});
