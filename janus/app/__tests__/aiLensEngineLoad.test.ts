/**
 * Cold start: the first feed-prefetch check and the boot warmup both resolve
 * the engine. They must share ONE load — two ORT sessions (one leaked) or two
 * Core ML compiles racing the crash fence was the bug.
 */
const mockLoadPangram = jest.fn();
const mockLoadCoreMl = jest.fn();

jest.mock("../pangramEngine", () => ({
  engineAvailable: () => true,
  engineBackend: () => "CPU",
  loadPangramEngine: (...a: unknown[]) => mockLoadPangram(...a),
}));
jest.mock("../coremlEngine", () => ({
  coreMlAvailable: () => false,
  coreMlCrashCount: () => 0,
  coreMlLoadFail: () => null,
  loadCoreMlEngine: (...a: unknown[]) => mockLoadCoreMl(...a),
  resetCoreMlFence: jest.fn(),
  unloadCoreMlEngine: jest.fn(),
}));
jest.mock("../pangramFs", () => ({
  createPangramFs: () => ({
    path: (p: string) => `/docs/${p}`,
    readText: async () => "",
  }),
}));
jest.mock("../pangramTokenizer", () => ({
  createTokenizer: () => ({
    padId: 1,
    bosId: 0,
    eosId: 2,
    encode: () => [5, 6],
    encodeWindows: () => [[0, 5, 6, 2]],
  }),
}));
jest.mock("../pangramGraphAsset", () => ({ MANIFEST: null }));

/* eslint-disable import/first */
import { checkTextWithAiLens, warmAiLens } from "../aiLensService";
import { setPangramState } from "../pangramModel";
/* eslint-enable import/first */

beforeEach(() => {
  mockLoadPangram.mockReset();
  mockLoadCoreMl.mockReset();
  setPangramState({ phase: "ready", sha: "abc", numLabels: 4 });
});

it("concurrent first callers share one engine load", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const engine = {
    classify: jest.fn(async (w: number[][]) => w.map(() => [0, 0, 0, 0])),
  };
  mockLoadPangram.mockImplementation(async () => {
    await gate;
    return engine;
  });
  const warm = warmAiLens();
  const check = checkTextWithAiLens("short text");
  // Let both callers reach the engine load.
  for (let i = 0; i < 5; i++) await Promise.resolve();
  release();
  await Promise.all([warm, check]);
  expect(mockLoadPangram).toHaveBeenCalledTimes(1);
});

it("a failed load doesn't stick: the next call loads again", async () => {
  mockLoadPangram.mockRejectedValueOnce(new Error("boom"));
  await expect(checkTextWithAiLens("x")).rejects.toThrow("boom");
  mockLoadPangram.mockResolvedValueOnce({ classify: async () => [] });
  await expect(checkTextWithAiLens("x")).resolves.toMatchObject({
    kind: "too-short",
  });
  expect(mockLoadPangram).toHaveBeenCalledTimes(2);
});
