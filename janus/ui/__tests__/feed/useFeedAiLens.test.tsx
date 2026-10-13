import { act, renderHook } from "@testing-library/react-native";
import { createMMKV } from "react-native-mmkv";

import { useFeedAiLens } from "../../screens/feed/useFeedAiLens";
import { DEFAULT_AI_POLICY } from "../../../app/aiLensPolicy";
import type { FeedEntry } from "../../../app/crosspostCollapse";
import type { Post } from "../../../core/model";

const mockStatus = { value: "ready" as string };
const mockPolicy = { value: { ...DEFAULT_AI_POLICY } };
const mockPrefetchers: { owner: object; run: jest.Mock }[] = [];

jest.mock("../../../app/aiLensService", () => ({
  aiLensStatus: () => mockStatus.value,
}));
jest.mock("../../../app/aiLensPolicy", () => {
  const actual = jest.requireActual("../../../app/aiLensPolicy");
  return { ...actual, getAiLensPolicy: () => mockPolicy.value };
});
jest.mock("../../aiPrefetch", () => {
  const actual = jest.requireActual("../../aiPrefetch");
  return {
    ...actual,
    createAiPrefetcher: (deps: { owner: object }) => {
      const run = jest.fn(async () => {});
      mockPrefetchers.push({ owner: deps.owner, run });
      return run;
    },
  };
});

/* eslint-disable import/first */
import { aiQueue } from "../../../app/aiLensQueue";
import {
  __resetAiLensMemory,
  noteUnjudgeable,
  textKey,
} from "../../../app/aiLens";
/* eslint-enable import/first */

/** A verdict written to the cache the way the detector stores one. */
function seedVerdict(text: string) {
  createMMKV({ id: "janus.aiLens.v1" }).set(
    textKey(text, undefined),
    JSON.stringify({
      index: 0,
      label: "Human-written",
      probs: [0.9, 0.05, 0.03, 0.02],
      confidence: 0.9,
      peakIndex: 0,
      windows: 1,
      tokens: 90,
      truncated: false,
      at: 1,
    }),
  );
}

const long = "x".repeat(400);
const entries: FeedEntry[] = [
  {
    post: { id: "p1", body: { text: long } } as unknown as Post,
    companions: [],
  },
  {
    post: { id: "p2", body: { text: "short" } } as unknown as Post,
    companions: [],
  },
];

type P = { offline: boolean };
const adapterForEntity = jest.fn() as any;
const render = (initial: P = { offline: false }) =>
  renderHook(
    (p: P) =>
      useFeedAiLens({
        feedEntries: entries,
        offline: p.offline,
        adapterForEntity,
        defaultCommentSort: "top",
        rememberCommunitySort: false,
      }),
    { initialProps: initial },
  );

beforeEach(() => {
  mockStatus.value = "ready";
  mockPolicy.value = { ...DEFAULT_AI_POLICY, auto: "ahead" };
  mockPrefetchers.length = 0;
});
afterEach(() => jest.restoreAllMocks());

describe("useFeedAiLens", () => {
  it("each instance gets its own prefetch owner; unmount sheds only its own", () => {
    const shed = jest.spyOn(aiQueue, "shedPrefetch");
    const a = render();
    const b = render();
    expect(mockPrefetchers).toHaveLength(2);
    expect(mockPrefetchers[0].owner).not.toBe(mockPrefetchers[1].owner);
    b.unmount();
    expect(shed).toHaveBeenCalledTimes(1);
    expect(shed).toHaveBeenCalledWith(mockPrefetchers[1].owner);
    a.unmount();
    expect(shed).toHaveBeenLastCalledWith(mockPrefetchers[0].owner);
  });

  it("prefetches the page when ahead, online and ready", () => {
    render();
    expect(mockPrefetchers[0].run).toHaveBeenCalledWith(
      entries.map((e) => e.post),
    );
  });

  it("judges offline too (on-device; the prefetcher skips its network tier)", () => {
    render({ offline: true });
    expect(mockPrefetchers[0].run).toHaveBeenCalledWith(
      entries.map((e) => e.post),
    );
  });

  it("doesn't prefetch when not ready, or outside ahead mode", () => {
    mockStatus.value = "not-installed";
    render();
    expect(mockPrefetchers[0].run).not.toHaveBeenCalled();

    mockStatus.value = "ready";
    mockPolicy.value = { ...DEFAULT_AI_POLICY, auto: "off" as any };
    render();
    expect(mockPrefetchers[1].run).not.toHaveBeenCalled();
  });

  it("isPending: too-short or failed texts stop 'judging…'", () => {
    const { result } = render();
    expect(result.current.isPending(entries[0].post)).toBe(true);
    noteUnjudgeable(long, undefined, "too-short");
    expect(result.current.isPending(entries[0].post)).toBe(false);
    __resetAiLensMemory();
    noteUnjudgeable(long, undefined, "failed");
    expect(result.current.isPending(entries[0].post)).toBe(false);
  });

  it("queue ticks re-render only when a visible verdict lands, and never while unfocused", () => {
    let listener: (() => void) | null = null;
    jest.spyOn(aiQueue, "subscribe").mockImplementation((fn) => {
      listener = fn;
      return () => {
        listener = null;
      };
    });
    let focused = true;
    let onFocus: (() => void) | null = null;
    const navigation = {
      isFocused: () => focused,
      addListener: (_e: "focus", cb: () => void) => {
        onFocus = cb;
        return () => {};
      },
    };
    let renders = 0;
    const { result } = renderHook(() => {
      renders++;
      return useFeedAiLens({
        feedEntries: entries,
        offline: false,
        adapterForEntity,
        defaultCommentSort: "top",
        rememberCommunitySort: false,
        navigation,
      });
    });
    const before = renders;
    const firstMap = result.current.aiFeedVerdicts;
    // Ticks with nothing new: no re-render.
    act(() => {
      listener!();
      listener!();
    });
    expect(renders).toBe(before);
    // Unfocused (a thread pushed on top): a verdict lands, still no work.
    focused = false;
    seedVerdict(long);
    act(() => listener!());
    expect(renders).toBe(before);
    // Back in focus: one catch-up render with the new verdict.
    focused = true;
    act(() => onFocus!());
    expect(renders).toBe(before + 1);
    expect(result.current.aiFeedVerdicts).not.toBe(firstMap);
    expect(result.current.aiFeedVerdicts.get("p1")).toMatchObject({
      label: "Human-written",
    });
    // The parsed verdict is memoized: further ticks keep the same objects.
    const map = result.current.aiFeedVerdicts;
    act(() => listener!());
    expect(result.current.aiFeedVerdicts).toBe(map);
  });

  it("isPending: ahead + activity shown + no verdict + long enough body", () => {
    const { result } = render();
    expect(result.current.isPending(entries[0].post)).toBe(true);
    expect(result.current.isPending(entries[1].post)).toBe(false);
    mockPolicy.value = { ...DEFAULT_AI_POLICY, showActivity: false };
    const quiet = render();
    expect(quiet.result.current.isPending(entries[0].post)).toBe(false);
  });

  it("isPending: a queue held by Low Power / heat / background isn't 'judging'", () => {
    jest.spyOn(aiQueue, "status").mockReturnValue({
      pending: 3,
      running: false,
      paused: "lowPower",
      completed: 0,
    });
    const { result } = render();
    expect(result.current.isPending(entries[0].post)).toBe(false);
  });

  it("isPending: Low Power holds the feed tier even while an open thread's jobs keep the queue running", () => {
    jest.spyOn(aiQueue, "status").mockReturnValue({
      pending: 3,
      running: true,
      paused: null, // the thread's priority-1 jobs still run in Low Power
      completed: 0,
    });
    const conditions = jest.requireActual("../../../app/aiLensConditions");
    jest
      .spyOn(conditions, "readConditions")
      .mockReturnValue({ lowPower: true, thermal: "nominal", active: true });
    const { result } = render();
    expect(result.current.isPending(entries[0].post)).toBe(false);
  });

  it("status and policy are read live on every render", () => {
    const { result, rerender } = render();
    expect(result.current.aiLensOn).toBe(true);
    mockStatus.value = "not-installed";
    rerender({ offline: false });
    expect(result.current.aiLensOn).toBe(false);
    expect(result.current.isPending(entries[0].post)).toBe(false);
  });
});
