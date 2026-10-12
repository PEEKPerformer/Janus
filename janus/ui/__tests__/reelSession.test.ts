import {
  __resetReelSession,
  createPostsChannel,
  getLastReelActive,
  getReelSession,
  registerReelSession,
  reportReelActive,
  subscribeReelActive,
  unregisterReelSession,
} from "../reelSession";
import type { Post } from "../../core/model";

const post = (id: string) => ({ id }) as unknown as Post;

beforeEach(() => __resetReelSession());

describe("reelSession", () => {
  it("binds a session to the id it was registered under", () => {
    const a = { getPosts: () => [] };
    const idA = registerReelSession(a);
    expect(getReelSession(idA)).toBe(a);
    // A second feed (pushed Community screen) registers its own session —
    // the first stays live under its id.
    const b = { getPosts: () => [] };
    const idB = registerReelSession(b);
    expect(getReelSession(idA)).toBe(a);
    expect(getReelSession(idB)).toBe(b);
    expect(getReelSession()).toBe(b); // no id: the most recent
    unregisterReelSession(idA);
    expect(getReelSession(idA)).toBeNull(); // dropped: Reel uses its params
    expect(getReelSession(idB)).toBe(b);
    // A feed that never opened a Reel unmounting can't drop anyone's.
    unregisterReelSession(undefined);
    expect(getReelSession(idB)).toBe(b);
    unregisterReelSession(idB);
    expect(getReelSession(idB)).toBeNull();
  });

  it("two feeds' Reels don't cross: onActive and the active tag stay per session", () => {
    const rootActive = jest.fn();
    const communityActive = jest.fn();
    const rootId = registerReelSession({
      getPosts: () => [],
      onActive: rootActive,
    });
    const communityId = registerReelSession({
      getPosts: () => [],
      onActive: communityActive,
    });
    const heard: [string | null, string | undefined][] = [];
    const off = subscribeReelActive((p, sid) => heard.push([p, sid]));
    reportReelActive("p1", communityId);
    // Same post, other Reel: re-published with ITS session id.
    reportReelActive("p1", rootId);
    off();
    expect(communityActive).toHaveBeenCalledWith("p1");
    expect(rootActive).toHaveBeenCalledTimes(1); // still reachable
    expect(heard).toEqual([
      ["p1", communityId],
      ["p1", rootId],
    ]);
  });

  it("publishes the active post and forwards it to the session", () => {
    const onActive = jest.fn();
    const id = registerReelSession({ getPosts: () => [], onActive });
    const seen: (string | null)[] = [];
    const off = subscribeReelActive((p) => seen.push(p));
    reportReelActive("p1", id);
    reportReelActive("p1", id); // unchanged: no re-publish
    reportReelActive("p2", id);
    off();
    reportReelActive("p3", id);
    expect(seen).toEqual(["p1", "p2"]);
    expect(getLastReelActive()).toBe("p3");
    expect(onActive).toHaveBeenCalledTimes(4);
    // A foreign session id doesn't reach the session.
    reportReelActive("p4", "reel-nope");
    expect(onActive).toHaveBeenCalledTimes(4);
  });

  it("posts channel: stable snapshot until set, then notifies", () => {
    const ch = createPostsChannel([post("a")]);
    const first = ch.get();
    expect(ch.get()).toBe(first);
    const cb = jest.fn();
    const off = ch.subscribe(cb);
    ch.set(first); // same array: no notify
    expect(cb).not.toHaveBeenCalled();
    ch.set([post("a"), post("b")]);
    expect(cb).toHaveBeenCalledTimes(1);
    expect(ch.get()).toHaveLength(2);
    off();
    ch.set([]);
    expect(cb).toHaveBeenCalledTimes(1);
  });
});
