import { act, renderHook } from "@testing-library/react-native";

import { useReelBridge } from "../../screens/feed/useReelBridge";
import { useFeedRowActions } from "../../screens/feed/useFeedRowActions";
import { getReelSession, __resetReelSession } from "../../reelSession";
import { isSeen } from "../../../app/seenPosts";
import type { Post } from "../../../core/model";

jest.mock("../../../app/analytics", () => ({ track: jest.fn() }));

const post = (id: string) =>
  ({ id, source: "lemmy", instance: "lemmy.world" }) as unknown as Post;

type P = {
  galleryPosts: Post[];
  allowDownvote?: (p: Post) => boolean;
  cardOf?: (p: Post) => Post[];
  guest?: boolean;
};

function bridge(initial: P) {
  const navigation = { navigate: jest.fn() };
  const loadMore = jest.fn();
  const hook = renderHook(
    (p: P) =>
      useReelBridge({
        galleryPosts: p.galleryPosts,
        loadMore,
        allowDownvote: p.allowDownvote ?? (() => true),
        adapterForEntity: (() => ({
          account: { isGuest: p.guest ?? false },
        })) as any,
        cardOf: p.cardOf,
        navigation,
      }),
    { initialProps: initial },
  );
  const sessionOf = (call: number) =>
    navigation.navigate.mock.calls[call][1].sessionId as string;
  return { ...hook, navigation, loadMore, sessionOf };
}

beforeEach(() => __resetReelSession());

describe("useReelBridge", () => {
  it("two instances get distinct live sessions; unmount drops only its own", () => {
    const posts = [post("a")];
    const a = bridge({ galleryPosts: posts });
    const b = bridge({ galleryPosts: posts });
    act(() => a.result.current.openReel(posts[0], 0));
    act(() => b.result.current.openReel(posts[0]));
    const idA = a.sessionOf(0);
    const idB = b.sessionOf(0);
    expect(idA).not.toBe(idB);
    expect(a.navigation.navigate).toHaveBeenCalledWith("Reel", {
      postId: "a",
      mediaIndex: 0,
      sessionId: idA,
    });
    b.unmount();
    expect(getReelSession(idB)).toBeNull();
    expect(getReelSession(idA)).not.toBeNull();
  });

  it("re-opening replaces only this feed's previous session", () => {
    const posts = [post("a")];
    const a = bridge({ galleryPosts: posts });
    const other = bridge({ galleryPosts: posts });
    act(() => other.result.current.openReel(posts[0]));
    act(() => a.result.current.openReel(posts[0]));
    act(() => a.result.current.openReel(posts[0]));
    expect(getReelSession(a.sessionOf(0))).toBeNull();
    expect(getReelSession(a.sessionOf(1))).not.toBeNull();
    expect(getReelSession(other.sessionOf(0))).not.toBeNull();
  });

  it("unmounting a feed that never opened a Reel drops nothing", () => {
    const posts = [post("a")];
    const a = bridge({ galleryPosts: posts });
    act(() => a.result.current.openReel(posts[0]));
    const idle = bridge({ galleryPosts: posts });
    idle.unmount();
    expect(getReelSession(a.sessionOf(0))).not.toBeNull();
  });

  it("followsReelSession is stable and matches only its own session", () => {
    const posts = [post("a")];
    const a = bridge({ galleryPosts: posts });
    const b = bridge({ galleryPosts: posts });
    const follows = a.result.current.followsReelSession;
    act(() => a.result.current.openReel(posts[0]));
    act(() => b.result.current.openReel(posts[0]));
    a.rerender({ galleryPosts: [post("x")] });
    expect(a.result.current.followsReelSession).toBe(follows);
    expect(follows(a.sessionOf(0))).toBe(true);
    expect(follows(b.sessionOf(0))).toBe(false);
    expect(follows(undefined)).toBe(false);
  });

  it("the channel updates only when galleryPosts changes identity", () => {
    const posts = [post("a")];
    const a = bridge({ galleryPosts: posts });
    act(() => a.result.current.openReel(posts[0]));
    const session = getReelSession(a.sessionOf(0))!;
    const onChange = jest.fn();
    session.subscribe!(onChange);
    a.rerender({ galleryPosts: posts });
    expect(onChange).not.toHaveBeenCalled();
    const next = [post("a"), post("b")];
    a.rerender({ galleryPosts: next });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(session.getPosts()).toBe(next);
  });

  it("what the Reel shows is read, with the copies folded into its card", () => {
    const posts = [post("a"), post("b")];
    const a = bridge({
      galleryPosts: posts,
      cardOf: (p) => [p, post(`${p.id}-twin`)],
    });
    const read = () => ["a", "a-twin", "b", "b-twin"].filter(isSeen).join(" ");
    act(() => a.result.current.openReel(posts[0]));
    expect(read()).toBe("a a-twin");
    getReelSession(a.sessionOf(0))!.onActive!("b");
    expect(read()).toBe("a a-twin b b-twin");
  });

  it("the session reads the latest downvote/guest rules", () => {
    const posts = [post("a")];
    const a = bridge({ galleryPosts: posts, allowDownvote: () => true });
    act(() => a.result.current.openReel(posts[0]));
    const session = getReelSession(a.sessionOf(0))!;
    expect(session.allowDownvote!(posts[0])).toBe(true);
    a.rerender({
      galleryPosts: posts,
      allowDownvote: () => false,
      guest: true,
    });
    expect(session.allowDownvote!(posts[0])).toBe(false);
    expect(session.isGuest!(posts[0])).toBe(true);
    session.loadMore!();
    expect(a.loadMore).toHaveBeenCalled();
  });
});

describe("useFeedRowActions", () => {
  type R = {
    community: { id: string } | null;
    openPost: jest.Mock;
  };
  function rows(initial: R) {
    const navigation = { navigate: jest.fn(), push: jest.fn() };
    const openMenu = jest.fn();
    const hook = renderHook(
      (p: R) =>
        useFeedRowActions({
          navigation: navigation as any,
          community: p.community as any,
          openPost: p.openPost,
          swipeVotePost: jest.fn(),
          swipeSavePost: jest.fn(),
          openMenu,
        }),
      { initialProps: initial },
    );
    return { ...hook, navigation, openMenu };
  }

  it("keeps one identity across renders while calls reach the latest closures", () => {
    const first = jest.fn();
    const r = rows({ community: null, openPost: first });
    const actions = r.result.current;
    const second = jest.fn();
    r.rerender({ community: null, openPost: second });
    expect(r.result.current).toBe(actions);
    actions.open(post("a"), [post("b")]);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith(post("a"), [post("b")]);
    actions.menu(post("a"));
    expect(r.openMenu).toHaveBeenCalledWith(post("a"));
  });

  it("tapping the community already shown is a no-op; another pushes it", () => {
    const id = "lemmy:lemmy.world:community:7";
    const r = rows({ community: { id }, openPost: jest.fn() });
    r.result.current.openCommunity({ id } as any);
    expect(r.navigation.push).not.toHaveBeenCalled();

    const other = "lemmy:lemmy.world:community:8";
    r.result.current.openCommunity({ id: other } as any);
    expect(r.navigation.push).toHaveBeenCalledWith("Community", {
      community: expect.objectContaining({ id: other }),
    });
  });

  it("merged discussions, linked posts and images navigate", () => {
    const r = rows({ community: null, openPost: jest.fn() });
    r.result.current.openMerged(post("a"), [post("b")]);
    expect(r.navigation.navigate).toHaveBeenCalledWith("MergedDiscussion", {
      posts: [post("a"), post("b")],
    });
    r.result.current.openLinkedPost(post("c"));
    expect(r.navigation.navigate).toHaveBeenCalledWith("Post", {
      post: post("c"),
    });
    r.result.current.openImage(["u"], 0);
    expect(r.navigation.navigate).toHaveBeenCalledWith("ImageViewer", {
      images: ["u"],
      index: 0,
      placeholders: undefined,
    });
  });
});
