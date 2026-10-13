import { renderHook } from "@testing-library/react-native";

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
/* eslint-enable import/first */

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

  it("doesn't prefetch offline, when not ready, or outside ahead mode", () => {
    render({ offline: true });
    expect(mockPrefetchers[0].run).not.toHaveBeenCalled();

    mockStatus.value = "not-installed";
    render();
    expect(mockPrefetchers[1].run).not.toHaveBeenCalled();

    mockStatus.value = "ready";
    mockPolicy.value = { ...DEFAULT_AI_POLICY, auto: "off" as any };
    render();
    expect(mockPrefetchers[2].run).not.toHaveBeenCalled();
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

  it("status and policy are read live on every render", () => {
    const { result, rerender } = render();
    expect(result.current.aiLensOn).toBe(true);
    mockStatus.value = "not-installed";
    rerender({ offline: false });
    expect(result.current.aiLensOn).toBe(false);
    expect(result.current.isPending(entries[0].post)).toBe(false);
  });
});
