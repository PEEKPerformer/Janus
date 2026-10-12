import { act, renderHook } from "@testing-library/react-native";

import { useVoteOverlay } from "../../screens/feed/useVoteOverlay";
import { NetworkError, NotAuthenticatedError } from "../../../core/errors";
import { Vote } from "../../../core/vote";
import type { Post } from "../../../core/model";

jest.mock("../../../app/outbox", () => ({ enqueueVote: jest.fn() }));
jest.mock("../../../app/offline", () => ({ isOffline: jest.fn(() => false) }));
jest.mock("../../../app/analytics", () => ({ track: jest.fn() }));

/* eslint-disable import/first */
import { enqueueVote } from "../../../app/outbox";
import { isOffline } from "../../../app/offline";
/* eslint-enable import/first */

const post = {
  id: "p1",
  source: "lemmy",
  instance: "lemmy.world",
  userVote: Vote.None,
  score: 10,
  saved: false,
} as unknown as Post;

function setup(adapter: { vote?: jest.Mock; save?: jest.Mock }) {
  const adapterForEntity = jest.fn(() => adapter) as any;
  return renderHook(() => useVoteOverlay(adapterForEntity));
}

/** Resolve-later helper so the optimistic state can be observed. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  jest.clearAllMocks();
  (isOffline as jest.Mock).mockReturnValue(false);
});

describe("useVoteOverlay", () => {
  it("applies a vote optimistically, then reconciles with the server", async () => {
    const d = deferred<{ userVote: Vote; score: number }>();
    const vote = jest.fn(() => d.promise);
    const { result } = setup({ vote });
    act(() => result.current.swipeVotePost(post, Vote.Up));
    expect(vote).toHaveBeenCalledWith("p1", Vote.Up);
    expect(result.current.effectivePost(post)).toMatchObject({
      userVote: Vote.Up,
      score: 11,
      saved: false,
    });
    await act(async () => d.resolve({ userVote: Vote.Up, score: 42 }));
    expect(result.current.effectivePost(post).score).toBe(42);
  });

  it("rolls back on a non-connectivity failure", async () => {
    const d = deferred<never>();
    const { result } = setup({ vote: jest.fn(() => d.promise) });
    act(() => result.current.swipeVotePost(post, Vote.Up));
    await act(async () => d.reject(new NotAuthenticatedError()));
    expect(result.current.effectivePost(post)).toBe(post);
    expect(enqueueVote).not.toHaveBeenCalled();
  });

  it("a connectivity failure keeps the optimistic vote and queues it", async () => {
    const d = deferred<never>();
    const { result } = setup({ vote: jest.fn(() => d.promise) });
    act(() => result.current.swipeVotePost(post, Vote.Up));
    await act(async () => d.reject(new NetworkError("down")));
    expect(enqueueVote).toHaveBeenCalledWith("p1", Vote.Up);
    expect(result.current.effectivePost(post).userVote).toBe(Vote.Up);
  });

  it("offline queues the vote without calling the adapter", () => {
    (isOffline as jest.Mock).mockReturnValue(true);
    const vote = jest.fn();
    const { result } = setup({ vote });
    act(() => result.current.swipeVotePost(post, Vote.Down));
    expect(vote).not.toHaveBeenCalled();
    expect(enqueueVote).toHaveBeenCalledWith("p1", Vote.Down);
    expect(result.current.effectivePost(post)).toMatchObject({
      userVote: Vote.Down,
      score: 9,
    });
  });

  it("save is optimistic and rolls back on failure", async () => {
    const d = deferred<never>();
    const save = jest.fn(() => d.promise);
    const { result } = setup({ save });
    act(() => result.current.swipeSavePost(post));
    expect(save).toHaveBeenCalledWith("p1", true);
    expect(result.current.effectivePost(post).saved).toBe(true);
    await act(async () => d.reject(new Error("nope")));
    expect(result.current.effectivePost(post).saved).toBe(false);
  });

  it("setVoteOverlay (the Reel's onVote) writes straight through", () => {
    const { result } = setup({});
    act(() =>
      result.current.setVoteOverlay((o) => ({
        ...o,
        p1: { userVote: Vote.Up, score: 99, saved: true },
      })),
    );
    expect(result.current.effectivePost(post)).toMatchObject({
      score: 99,
      saved: true,
    });
  });
});
