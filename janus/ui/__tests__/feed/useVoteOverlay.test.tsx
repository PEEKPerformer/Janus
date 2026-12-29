import { act, renderHook } from "@testing-library/react-native";

import { useVoteOverlay } from "../../screens/feed/useVoteOverlay";
import { castPostVote } from "../../../app/viewerPosts";
import { NetworkError, NotAuthenticatedError } from "../../../core/errors";
import { Vote } from "../../../core/vote";
import type { Post } from "../../../core/model";

jest.mock("../../../app/outbox", () => ({
  enqueueVote: jest.fn(),
  dropQueuedVote: jest.fn(),
  onOutboxVoteSent: jest.fn(),
  queuedVoteFor: jest.fn(() => null),
}));
jest.mock("../../../app/offline", () => ({ isOffline: jest.fn(() => false) }));
jest.mock("../../../app/analytics", () => ({ track: jest.fn() }));
jest.mock("../../components/Toast", () => ({ showToast: jest.fn() }));

/* eslint-disable import/first */
import {
  dropQueuedVote,
  enqueueVote,
  queuedVoteFor,
} from "../../../app/outbox";
import { isOffline } from "../../../app/offline";
import { showToast } from "../../components/Toast";
import { __setScreenReader } from "../../a11y";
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

  it("keeps the optimistic score when the source sends none (Reddit)", async () => {
    const d = deferred<{ userVote: Vote }>();
    const { result } = setup({ vote: jest.fn(() => d.promise) });
    act(() => result.current.swipeVotePost(post, Vote.Up));
    await act(async () => d.resolve({ userVote: Vote.Up }));
    expect(result.current.effectivePost(post)).toMatchObject({
      userVote: Vote.Up,
      score: 11,
    });
  });

  it("a slow answer to an undone vote doesn't bring that vote back", async () => {
    const up = deferred<{ userVote: Vote; score: number }>();
    const undo = deferred<{ userVote: Vote; score: number }>();
    const vote = jest
      .fn()
      .mockReturnValueOnce(up.promise)
      .mockReturnValueOnce(undo.promise);
    const { result } = setup({ vote });
    act(() => result.current.swipeVotePost(post, Vote.Up));
    act(() => result.current.swipeVotePost(post, Vote.Up));
    expect(vote).toHaveBeenLastCalledWith("p1", Vote.None);
    await act(async () => up.resolve({ userVote: Vote.Up, score: 11 }));
    expect(result.current.effectivePost(post)).toMatchObject({
      userVote: Vote.None,
      score: 10,
    });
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

  it("shows a vote cast anywhere else, live", async () => {
    const { result } = setup({});
    const before = result.current.version;
    await act(async () => {
      await castPostVote(
        { vote: async () => ({ userVote: Vote.Up, score: 99 }) },
        post,
        Vote.Up,
      );
    });
    expect(result.current.version).not.toBe(before);
    expect(result.current.effectivePost(post)).toMatchObject({
      userVote: Vote.Up,
      score: 99,
    });
  });

  it("offline, a save says it can't, and changes nothing", async () => {
    (isOffline as jest.Mock).mockReturnValue(true);
    const save = jest.fn();
    const { result } = setup({ save });
    await act(async () => result.current.swipeSavePost(post));
    expect(save).not.toHaveBeenCalled();
    expect(result.current.effectivePost(post).saved).toBe(false);
    expect(showToast).toHaveBeenLastCalledWith(
      expect.objectContaining({ message: expect.stringMatching(/offline/) }),
    );
  });

  it("an archived post takes no vote, and says why", async () => {
    const vote = jest.fn();
    const { result } = setup({ vote });
    await act(async () =>
      result.current.swipeVotePost(
        { ...post, interactionStatus: "archived" },
        Vote.Up,
      ),
    );
    expect(vote).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenLastCalledWith(
      expect.objectContaining({ message: "Archived — voting is closed" }),
    );
  });

  it("a failed vote or save is never silent: danger toast (A12)", async () => {
    const vote = jest.fn(() => Promise.reject(new NotAuthenticatedError()));
    const save = jest.fn(() => Promise.reject(new Error("boom")));
    const { result } = setup({ vote, save });
    await act(async () => result.current.swipeVotePost(post, Vote.Up));
    expect(showToast).toHaveBeenLastCalledWith(
      expect.objectContaining({
        message: "Couldn't vote — try again",
        tone: "danger",
      }),
    );
    await act(async () => result.current.swipeSavePost(post));
    expect(showToast).toHaveBeenLastCalledWith(
      expect.objectContaining({ message: "Couldn't save — try again" }),
    );
    // A connectivity failure is queued, not an error.
    (showToast as jest.Mock).mockClear();
    const v2 = jest.fn(() => Promise.reject(new NetworkError("offline")));
    const r2 = setup({ vote: v2 });
    await act(async () => r2.result.current.swipeVotePost(post, Vote.Up));
    expect(showToast).not.toHaveBeenCalled();
  });

  it("with VoiceOver on, announces the outcome of a vote/save", async () => {
    __setScreenReader(true);
    const vote = jest.fn(() => new Promise(() => {}));
    const save = jest.fn(() => new Promise(() => {}));
    const { result } = setup({ vote, save });
    act(() => result.current.swipeVotePost(post, Vote.Up));
    act(() => result.current.swipeSavePost(post));
    act(() => result.current.swipeVotePost(post, Vote.Up));
    expect(
      (globalThis as { __announcements?: string[] }).__announcements,
    ).toEqual(["Upvoted", "Saved", "Upvote removed"]);
  });

  it("with VoiceOver off, says nothing", () => {
    const vote = jest.fn(() => new Promise(() => {}));
    const { result } = setup({ vote });
    act(() => result.current.swipeVotePost(post, Vote.Down));
    expect(
      (globalThis as { __announcements?: string[] }).__announcements,
    ).toEqual([]);
  });
});

describe("useVoteOverlay: votes still queued in the outbox (O4)", () => {
  afterEach(() => (queuedVoteFor as jest.Mock).mockReturnValue(null));

  it("shows a queued vote as cast before any local vote", () => {
    (queuedVoteFor as jest.Mock).mockReturnValue(Vote.Up);
    const { result } = setup({ vote: jest.fn() });
    expect(result.current.effectivePost(post)).toMatchObject({
      userVote: Vote.Up,
      score: 11,
    });
  });

  it("re-swiping the queued direction clears it from the queued state, not the server's", () => {
    (queuedVoteFor as jest.Mock).mockReturnValue(Vote.Up);
    (isOffline as jest.Mock).mockReturnValue(true);
    const { result } = setup({ vote: jest.fn() });
    act(() => result.current.swipeVotePost(post, Vote.Up));
    expect(enqueueVote).toHaveBeenLastCalledWith("p1", Vote.None);
    (isOffline as jest.Mock).mockReturnValue(false);
  });

  it("a vote sent live drops any stale queued one", async () => {
    const vote = jest.fn(async () => ({ userVote: Vote.Up, score: 11 }));
    const { result } = setup({ vote });
    await act(async () => result.current.swipeVotePost(post, Vote.Up));
    expect(dropQueuedVote).toHaveBeenCalledWith("p1");
  });
});
