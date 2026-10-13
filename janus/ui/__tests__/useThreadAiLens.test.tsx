import { act, renderHook, waitFor } from "@testing-library/react-native";

import { useThreadAiLens } from "../screens/post/useThreadAiLens";
import { aiQueue } from "../../app/aiLensQueue";
import { setAiLensPolicy } from "../../app/aiLensPolicy";
import type { AiLensResult } from "../../app/aiLens";
import type { DeviceConditions } from "../../app/aiLensConditions";
import type { Comment, Post } from "../../core/model";

/**
 * The open thread's automatic pass, end to end through the REAL app-wide
 * queue and guardrail table — only the model call and the device signals are
 * faked: unlimited on the Neural Engine, capped on CPU, held in the
 * background and resumed on foreground, cancelled when the screen goes.
 */

const mockCheck = jest.fn<Promise<AiLensResult>, [string]>();
const mockEnv: { fast: boolean; cond: DeviceConditions } = {
  fast: true,
  cond: { lowPower: false, thermal: "nominal", active: true },
};

jest.mock("../../app/aiLensService", () => ({
  aiLensStatus: () => "ready",
  checkTextWithAiLens: (text: string) => mockCheck(text),
}));
jest.mock("../../app/aiLensConditions", () => {
  const actual = jest.requireActual("../../app/aiLensConditions");
  return {
    ...actual,
    aiLensFastPath: () => mockEnv.fast,
    readConditions: () => mockEnv.cond,
    subscribeConditions: () => () => {},
  };
});

const verdict = (index = 0): AiLensResult => ({
  kind: "verdict",
  verdict: {
    index,
    label: "x",
    probs: [1, 0, 0, 0],
    confidence: 0.9,
    peakIndex: index,
    windows: 1,
    tokens: 80,
    truncated: false,
  },
});

const post = { id: "post-1", body: { text: "" } } as unknown as Post;
const comments = (n: number): Comment[] =>
  Array.from(
    { length: n },
    (_, i) =>
      ({
        id: `c${i}`,
        score: n - i,
        body: { text: `comment number ${i} with enough words to judge` },
      }) as unknown as Comment,
  );

const mount = (n: number) =>
  renderHook(() =>
    useThreadAiLens({ post, allComments: comments(n), loaded: true }),
  );

beforeEach(() => {
  mockEnv.fast = true;
  mockEnv.cond = { lowPower: false, thermal: "nominal", active: true };
  mockCheck.mockReset();
  mockCheck.mockImplementation(
    () => new Promise((r) => setTimeout(() => r(verdict(0)), 1)),
  );
  setAiLensPolicy({ auto: "threads", autoCap: 12 });
});

describe("useThreadAiLens — automatic thread pass", () => {
  it("on the Neural Engine every comment is judged, not a top slice", async () => {
    const { result, unmount } = mount(40);
    await waitFor(() => expect(result.current.scanning).toBeNull(), {
      timeout: 4000,
    });
    await waitFor(() => expect(result.current.verdicts.size).toBe(40));
    expect(result.current.aiSummary).toMatchObject({
      judged: 40,
      likelyAi: 0,
      total: 40,
    });
    unmount();
  });

  it("on a CPU engine the per-visit cap still applies", async () => {
    mockEnv.fast = false;
    // CPU pacing (250 ms) is real time here — keep the pass short.
    setAiLensPolicy({ auto: "threads", autoCap: 6 });
    const { result, unmount } = mount(20);
    await waitFor(() => expect(result.current.scanning).toBeNull(), {
      timeout: 4000,
    });
    await waitFor(() => expect(result.current.verdicts.size).toBe(6));
    expect(mockCheck).toHaveBeenCalledTimes(6);
    unmount();
  });

  it("holds while backgrounded and resumes on foreground", async () => {
    mockEnv.cond = { ...mockEnv.cond, active: false };
    const { result, unmount } = mount(5);
    await waitFor(() =>
      expect(result.current.aiSummary?.paused).toBe("background"),
    );
    expect(mockCheck).not.toHaveBeenCalled();
    mockEnv.cond = { ...mockEnv.cond, active: true };
    act(() => aiQueue.wake()); // the AppState "active" event
    await waitFor(() => expect(result.current.verdicts.size).toBe(5), {
      timeout: 4000,
    });
    // The status event is coalesced (~150 ms), so it trails the verdicts.
    await waitFor(() => expect(result.current.aiSummary?.paused).toBeNull());
    unmount();
  });

  it("leaving the screen cancels the rest of the pass", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    mockCheck.mockImplementation(async () => {
      await gate;
      return verdict(0);
    });
    const { unmount } = mount(30);
    await waitFor(() => expect(mockCheck).toHaveBeenCalledTimes(1));
    expect(aiQueue.size()).toBeGreaterThan(0); // lookahead queued the next
    unmount();
    expect(aiQueue.size()).toBe(0);
    release();
    await new Promise((r) => setTimeout(r, 20));
    expect(mockCheck).toHaveBeenCalledTimes(1);
  });
});

describe("useThreadAiLens — manual scan vs automatic passes", () => {
  it("an automatic call never stops a running manual scan", async () => {
    setAiLensPolicy({ auto: "off" });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    mockCheck.mockImplementation(async () => {
      await gate;
      return verdict(0);
    });
    const { result, unmount } = mount(3);
    act(() => void result.current.startThreadScan(false));
    await waitFor(() => expect(result.current.scanning).not.toBeNull());
    // e.g. the policy flipped to "threads" mid-scan → an automatic start.
    act(() => void result.current.startThreadScan(true));
    release();
    await waitFor(() => expect(result.current.scanning).toBeNull(), {
      timeout: 4000,
    });
    await waitFor(() => expect(result.current.verdicts.size).toBe(3));
    unmount();
  });

  it("Stop is sticky: comments arriving later don't restart an automatic pass", async () => {
    let release!: () => void;
    let gate = new Promise<void>((r) => (release = r));
    mockCheck.mockImplementation(async () => {
      await gate;
      return verdict(0);
    });
    let list = comments(5);
    const { result, rerender, unmount } = renderHook(() =>
      useThreadAiLens({ post, allComments: list, loaded: true }),
    );
    await waitFor(() => expect(mockCheck).toHaveBeenCalled());
    act(() => result.current.stopScan());
    release();
    await waitFor(() => expect(result.current.scanning).toBeNull(), {
      timeout: 4000,
    });
    const calls = mockCheck.mock.calls.length;
    gate = Promise.resolve();
    // Load more: 5 new comments land.
    list = [
      ...list,
      ...comments(10)
        .slice(5)
        .map((c) => ({ ...c, id: `more-${c.id}` }) as unknown as Comment),
    ];
    rerender({});
    await new Promise((r) => setTimeout(r, 30));
    expect(mockCheck.mock.calls.length).toBe(calls);
    expect(result.current.scanning).toBeNull();
    unmount();
  });
});
