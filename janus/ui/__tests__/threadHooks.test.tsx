/**
 * Wave-2 review regressions in the thread hooks:
 *  - #3  a posted reply shows once after the server copy arrives
 *  - #9  find-in-thread doesn't re-jump when the tree rebuilds (live tick…)
 *  - #14 resume-scroll fires for a cached thread whose rows render before
 *        the visit store has loaded
 */
import { AccessibilityInfo } from "react-native";
import { act, renderHook } from "@testing-library/react-native";
import { useThreadSearch } from "../screens/post/useThreadSearch";
import {
  flattenAll,
  mergeComments,
  useThreadComments,
} from "../screens/post/useThreadComments";
import { useThreadVisit } from "../screens/post/useThreadVisit";
import {
  buildCommentTree,
  flattenVisible,
  loadMoreKey,
} from "../../core/comment-tree";
import { indexByIdOf } from "../screens/post/threadNav";
import { mapLemmyComment, mapLemmyPost } from "../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../sources/lemmy/__fixtures__/lemmySamples";
import {
  __resetThreadVisits,
  initThreadVisits,
  recordVisit,
  updateVisitScroll,
} from "../../app/threadVisits";
import type { Comment, LoadMoreRef } from "../../core/model";
import type { JanusId } from "../../core/ids";
import { settle } from "./testUtils";

const post = mapLemmyPost(lemmyListFixture.posts[0], "lemmy.world");
const mk = (id: number, content: string, path = `0.${id}`): Comment =>
  mapLemmyComment(
    {
      comment: {
        id,
        content,
        path,
        published: "2024-05-01T12:00:00",
        ap_id: `https://lemmy.world/comment/${id}`,
      },
      creator: { name: "carol" },
      counts: { score: 1 },
    },
    post.id,
    "lemmy.world",
  );

describe("mergeComments (review #3)", () => {
  it("drops a local extra once the server returns the same id", () => {
    const a = mk(1, "first");
    const mine = mk(2, "my reply");
    const merged = mergeComments([a, { ...mine }], [mine]);
    expect(merged.map((c) => c.id)).toEqual([a.id, mine.id]);
    const roots = buildCommentTree(merged);
    expect(flattenAll(roots, new Set()).length).toBe(2);
  });

  it("keeps extras the server hasn't returned, once each", () => {
    const a = mk(1, "first");
    const mine = mk(2, "my reply");
    expect(mergeComments([a], [mine, mine]).map((c) => c.id)).toEqual([
      a.id,
      mine.id,
    ]);
  });
});

describe("a level's continuation row", () => {
  const replies: LoadMoreRef = {
    kind: "lemmy-subtree",
    parentId: 1,
    depth: 1,
  };
  const rest: LoadMoreRef = { kind: "count-only", missingCount: 9, depth: 0 };
  const root = { ...mk(1, "last root"), loadMore: replies, continuation: rest };
  const reply = mk(2, "a reply", "0.1.2");
  const later = mk(3, "a later root", "0.3");

  const threadWith = (loadMoreComments: jest.Mock, items: Comment[] = [root]) =>
    renderHook(() =>
      useThreadComments({
        post,
        adapter: {
          capabilities: { sorts: { comment: [{ id: "Hot", label: "Hot" }] } },
          getComments: jest.fn(async () => ({ items })),
          loadMoreComments,
        } as any,
        defaultSortSetting: "hot",
        rememberCommunitySort: false,
        collapseAutoModerator: false,
        focused: true,
      }),
    );

  const shape = (
    rows: { comment: Comment; depth: number; continuation?: boolean }[],
  ) =>
    rows.map((v: any) =>
      v.continuation
        ? `more@${v.depth}`
        : v.loadMore
          ? `replies@${v.depth}`
          : `${v.comment.body.text}@${v.depth}`,
    );

  const key = loadMoreKey({ comment: root, continuation: true });

  it("loads under its own key: the replies row is untouched", async () => {
    const pending: (() => void)[] = [];
    const loadMoreComments = jest.fn(
      (_post: JanusId, ref: LoadMoreRef) =>
        new Promise<Comment[]>((resolve) =>
          pending.push(() => resolve(ref === rest ? [later] : [reply])),
        ),
    );
    const { result } = threadWith(loadMoreComments);
    await settle();
    expect(shape(result.current.visible)).toEqual([
      "last root@0",
      "replies@1",
      "more@0",
    ]);
    let done: Promise<Comment[] | null> | undefined;
    act(() => {
      done = result.current.loadMore(root, rest, true);
    });
    expect(loadMoreComments).toHaveBeenCalledWith(post.id, rest);
    expect([...result.current.loadingMore]).toEqual([key]);
    // The replies row isn't the busy one, so it still loads.
    act(() => {
      void result.current.loadMore(root, replies);
    });
    expect(loadMoreComments).toHaveBeenCalledTimes(2);
    await act(async () => {
      pending[0]();
      await done;
    });
    expect([...result.current.loadedMore]).toEqual([key]);
    expect(shape(result.current.visible)).toEqual([
      "last root@0",
      "replies@1",
      "a later root@0",
    ]);
    await act(async () => pending[1]());
  });

  it("outlives a batch that ends on a comment that's here already", async () => {
    // Its root joined from a conversation, so it isn't the thread's own copy.
    const known = mk(9, "known root", "0.9");
    const rest2: LoadMoreRef = { ...rest, missingCount: 5 };
    const rest3: LoadMoreRef = { ...rest, missingCount: 2 };
    const ended = mk(8, "ended too", "0.8");
    const loadMoreComments = jest
      .fn()
      .mockResolvedValueOnce([later, { ...known, continuation: rest2 }])
      .mockResolvedValueOnce([{ ...ended, continuation: rest3 }]);
    const { result } = threadWith(loadMoreComments, [
      { ...root, loadMore: undefined },
    ]);
    await settle();
    act(() => result.current.addComments([known, ended]));
    await act(async () => {
      await result.current.loadMore(root, rest, true);
    });
    // It goes with the last new one, at the end of the list.
    expect(shape(result.current.visible)).toEqual([
      "last root@0",
      "known root@0",
      "ended too@0",
      "a later root@0",
      "more@0",
    ]);
    // Nothing new at all: it's on the one that was here.
    let got: Comment[] | null = null;
    await act(async () => {
      got = await result.current.loadMore(later, rest2, true);
    });
    expect(loadMoreComments).toHaveBeenLastCalledWith(post.id, rest2);
    expect(got).toHaveLength(1); // not "No more comments"
    expect(shape(result.current.visible)).toEqual([
      "last root@0",
      "known root@0",
      "ended too@0",
      "more@0",
      "a later root@0",
    ]);
  });

  it("clears the rows the answer filled in along the way", async () => {
    // Lemmy: a's row loads everything under a, b's four replies included.
    const a = { ...mk(1, "a"), loadMore: replies };
    const b = {
      ...mk(2, "b", "0.1.2"),
      loadMore: { ...replies, parentId: 2, depth: 2 },
    };
    const c = {
      ...mk(3, "c", "0.1.3"),
      loadMore: { ...replies, parentId: 3, depth: 2 },
    };
    const { result } = threadWith(
      jest.fn(async () => [
        a,
        mk(2, "b", "0.1.2"),
        mk(4, "b's reply", "0.1.2.4"),
        c, // still short
        mk(5, "a's other reply", "0.1.5"),
      ]),
      [a, b, c],
    );
    await settle();
    await act(async () => {
      await result.current.loadMore(a, replies);
    });
    expect(shape(result.current.visible)).toEqual([
      "a@0",
      "b@1",
      "b's reply@2",
      "c@1",
      "replies@2",
      "a's other reply@1",
    ]);
  });

  it("folding one comment leaves the other rows' objects alone, so only it is drawn again", async () => {
    const a = mk(1, "a");
    const a1 = mk(2, "a1", "0.1.2");
    const b = mk(3, "b");
    const { result } = threadWith(jest.fn(), [a, a1, b]);
    await settle();
    const [rowA, rowA1, rowB] = result.current.visible;
    act(() => result.current.toggleCollapsed(a.id));
    expect(shape(result.current.visible)).toEqual(["a@0", "b@0"]);
    expect(result.current.visible[0]).not.toBe(rowA);
    expect(result.current.visible[1]).toBe(rowB);
    act(() => result.current.toggleCollapsed(a.id));
    expect(result.current.visible[1]).toEqual(rowA1);
    expect(result.current.visible[2]).toBe(rowB);
  });

  it("a failed load marks only the continuation row", async () => {
    const { result } = threadWith(
      jest.fn(async () => {
        throw new Error("nope");
      }),
    );
    await settle();
    await act(async () => {
      await result.current.loadMore(root, rest, true);
    });
    expect([...result.current.failedMore]).toEqual([key]);
    expect(shape(result.current.visible)).toEqual([
      "last root@0",
      "replies@1",
      "more@0",
    ]);
  });
});

describe("find in thread (review #9)", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("a rebuilt tree with the same hits doesn't move the scroll", async () => {
    const comments = [
      mk(1, "needle one"),
      mk(2, "hay"),
      mk(3, "needle two"),
      mk(4, "hay"),
    ];
    const scrollTo = jest.fn();
    const build = (cs: Comment[]) => {
      const roots = buildCommentTree(cs);
      const rows = flattenAll(roots, new Set());
      return {
        roots,
        indexById: indexByIdOf(rows),
        byId: new Map(cs.map((c) => [c.id as string, c])),
      };
    };
    let data = build(comments);
    const loadedMore = new Set<JanusId>();
    const collapsed = new Set<JanusId>();
    const expand = jest.fn();
    const hook = renderHook(() =>
      useThreadSearch({
        post,
        roots: data.roots,
        loadedMore,
        byId: data.byId,
        indexById: data.indexById,
        collapsed,
        expand,
        scrollTo,
        currentIndex: () => 0,
      }),
    );
    await act(async () => {
      await Promise.resolve(); // initSavedSearches
    });
    act(() => hook.result.current.setQuery("needle"));
    act(() => jest.advanceTimersByTime(300));
    expect(scrollTo).toHaveBeenLastCalledWith(0, 0.2);
    // The reader steps to the 2nd hit.
    act(() => hook.result.current.gotoMatch(1));
    expect(scrollTo).toHaveBeenLastCalledWith(2, 0.2);
    expect(hook.result.current.status).toBe("2 of 2");
    const calls = scrollTo.mock.calls.length;
    // A live tick: same comments plus a new non-matching one → new arrays.
    data = build([...comments, mk(5, "more hay")]);
    hook.rerender({});
    expect(scrollTo.mock.calls.length).toBe(calls);
    expect(hook.result.current.status).toBe("2 of 2");
    // A new hit arriving keeps the cursor on the same comment.
    data = build([mk(9, "needle zero"), ...comments]);
    hook.rerender({});
    expect(scrollTo.mock.calls.length).toBe(calls);
    expect(hook.result.current.currentMatchId).toBe(comments[2].id);
    expect(hook.result.current.status).toBe("3 of 3");
  });
});

describe("resume scroll (review #14)", () => {
  beforeEach(() => __resetThreadVisits());
  afterEach(() => __resetThreadVisits());

  it("restores for a cached thread whose rows render before visits load", async () => {
    await initThreadVisits();
    recordVisit(post, Date.now() - 60_000);
    updateVisitScroll(post.id, 1500);
    const scrollToOffset = jest.fn();
    const rows = flattenAll(buildCommentTree([mk(1, "a")]), new Set());
    jest.useFakeTimers();
    try {
      renderHook(() =>
        useThreadVisit({
          post,
          excludeNsfw: false,
          me: null,
          liveNewIds: new Set(),
          visible: rows, // cached: on screen from the first render
          scrollToOffset,
          scrollYRef: { current: 0 },
        }),
      );
      // initThreadVisits() resolves after the first render's effects.
      await act(async () => {
        await Promise.resolve();
      });
      act(() => jest.advanceTimersByTime(200));
      expect(scrollToOffset).toHaveBeenCalledWith(1500);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("live mode", () => {
  it("marks what was written since, not older comments a wider page brings", async () => {
    const at = (id: number, createdAt: number) => ({
      ...mk(id, `c${id}`),
      createdAt,
    });
    const shown = [at(71, 5_000), at(72, 9_000)];
    const say = jest
      .spyOn(AccessibilityInfo, "announceForAccessibility")
      .mockImplementation(() => {});
    const getComments = jest
      .fn()
      .mockResolvedValueOnce({ items: shown })
      .mockResolvedValue({
        items: [at(75, 9_500), ...shown, at(73, 4_000), at(74, 8_000)],
      });
    const { result, unmount } = renderHook(() =>
      useThreadComments({
        post: { ...post, id: `${post.id}-live` as JanusId },
        adapter: {
          capabilities: { sorts: { comment: [{ id: "Hot", label: "Hot" }] } },
          getComments,
        } as any,
        defaultSortSetting: "hot",
        rememberCommunitySort: false,
        collapseAutoModerator: false,
        focused: true,
      }),
    );
    await settle();
    // Your own reply is the newest thing here, and isn't what counts.
    act(() => result.current.addComments([at(76, 20_000)]));
    act(() => result.current.setLive(true));
    await settle();
    expect(result.current.allComments).toHaveLength(6);
    expect([...result.current.liveNewIds]).toEqual([at(75, 0).id]);
    expect(say).toHaveBeenCalledWith("1 new comment");
    unmount();
    say.mockRestore();
  });
});

describe("folded comments", () => {
  const root = mk(81, "a root");
  const reply = mk(82, "its reply", "0.81.82");
  const bot = {
    ...mk(83, "the rules", "0.83"),
    author: { ...root.author, username: "AutoModerator" },
  } as Comment;
  const open = (
    opts: {
      id?: string;
      getComments?: jest.Mock;
      loadMoreComments?: jest.Mock;
      bot?: boolean;
      repliesFolded?: boolean;
    } = {},
  ) =>
    renderHook(() =>
      useThreadComments({
        post: { ...post, id: `${post.id}-${opts.id ?? "folds"}` as JanusId },
        adapter: {
          capabilities: { sorts: { comment: [{ id: "Hot", label: "Hot" }] } },
          getComments:
            opts.getComments ??
            jest.fn(async () => ({ items: [root, reply, bot] })),
          loadMoreComments: opts.loadMoreComments,
        } as any,
        defaultSortSetting: "hot",
        rememberCommunitySort: false,
        collapseAutoModerator: !!opts.bot,
        startRepliesFolded: opts.repliesFolded,
        focused: true,
      }),
    );
  const texts = (hook: ReturnType<typeof open>) =>
    hook.result.current.visible.map(
      (v) =>
        `${v.comment.body.text}${v.collapsed ? " (folded)" : ""}${
          v.repliesHidden ? ` +${v.descendantCount}` : ""
        }`,
    );

  it("stay folded through a refresh and when you come back", async () => {
    const newer = mk(84, "a newer root", "0.84");
    const getComments = jest
      .fn()
      .mockResolvedValueOnce({ items: [root, reply, bot] })
      .mockResolvedValue({ items: [newer, root, reply, bot] });
    const first = open({ getComments });
    await settle();
    act(() => first.result.current.toggleCollapsed(root.id));
    expect(texts(first)).toEqual(["a root (folded)", "the rules"]);
    act(() => first.result.current.refresh());
    await settle();
    expect(texts(first)).toEqual([
      "a newer root",
      "a root (folded)",
      "the rules",
    ]);
    first.unmount();

    const again = open({ getComments });
    await settle();
    expect(texts(again)).toContain("a root (folded)");
    act(() => again.result.current.toggleCollapsed(root.id));
    expect(texts(again)).toContain("its reply");
    again.unmount();
    // Another thread has its own.
    const other = open({ id: "other" });
    await settle();
    expect(texts(other)).toEqual(["a root", "its reply", "the rules"]);
  });

  it("AutoModerator's starts folded, and stays open once you opened it", async () => {
    const first = open({ bot: true });
    await settle();
    expect(texts(first)).toContain("the rules (folded)");
    act(() => first.result.current.expand([root.id, bot.id]));
    expect(texts(first)).toContain("the rules");
    first.unmount();
    const again = open({ bot: true });
    await settle();
    expect(texts(again)).toEqual(["a root", "its reply", "the rules"]);
  });

  it("start with only the top-level comments, when you want that", async () => {
    const deeper = mk(85, "a deeper reply", "0.81.82.85");
    const later = mk(86, "a later root", "0.86");
    const underLater = mk(87, "under the later one", "0.86.87");
    const getComments = jest
      .fn()
      .mockResolvedValueOnce({ items: [root, reply, deeper, bot] })
      .mockResolvedValue({
        items: [root, reply, deeper, bot, later, underLater],
      });
    const hook = open({ getComments, repliesFolded: true, bot: true });
    await settle();
    // AutoModerator's own setting still folds the whole comment.
    expect(texts(hook)).toEqual(["a root +2", "the rules (folded)"]);
    // Opened, folded and opened again: as any other comment.
    act(() => hook.result.current.toggleCollapsed(root.id));
    expect(texts(hook).slice(0, 3)).toEqual([
      "a root",
      "its reply",
      "a deeper reply",
    ]);
    act(() => hook.result.current.toggleCollapsed(root.id));
    expect(texts(hook)[0]).toBe("a root (folded)");
    act(() => hook.result.current.toggleCollapsed(root.id));
    // What turns up later starts folded; what you opened stays open.
    act(() => hook.result.current.refresh());
    await settle();
    expect(texts(hook)).toEqual([
      "a root",
      "its reply",
      "a deeper reply",
      "the rules (folded)",
      "a later root +1",
    ]);
    // A search hit or a link opens its way.
    act(() => hook.result.current.expand([later.id]));
    expect(texts(hook)).toContain("under the later one");
  });

  it("AutoModerator's folded comment isn't also one that hides its replies", async () => {
    const thanks = mk(89, "thanks, bot", "0.83.89");
    const getComments = jest.fn(async () => ({
      items: [root, reply, bot, thanks],
    }));
    const hook = open({ getComments, repliesFolded: true, bot: true });
    await settle();
    // What's new under it isn't counted, as without the setting: only the
    // others say so (see "what's new under replies that start folded").
    expect([...hook.result.current.repliesHidden]).toEqual([root.id]);
    expect(texts(hook)).toEqual(["a root +1", "the rules (folded)"]);
    act(() => hook.result.current.toggleCollapsed(bot.id));
    expect(texts(hook)).toEqual(["a root +1", "the rules", "thanks, bot"]);
  });

  it("replies you asked for don't start folded, and a conversation opens whole", async () => {
    const more: LoadMoreRef = { kind: "lemmy-subtree", parentId: 1, depth: 1 };
    const cut = { ...root, loadMore: more };
    const getComments = jest.fn(async (_id: JanusId, q: any) => ({
      items: q.parentId
        ? [mk(90, "elsewhere", "0.90"), mk(91, "said there", "0.90.91")]
        : [cut, bot],
    }));
    const hook = open({
      getComments: getComments as jest.Mock,
      loadMoreComments: jest.fn(async () => [reply]),
      repliesFolded: true,
    });
    await settle();
    await act(async () => {
      await hook.result.current.loadMore(cut, more);
    });
    expect(texts(hook).slice(0, 2)).toEqual(["a root", "its reply"]);
    await act(async () => {
      await hook.result.current.openConversation(mk(91, "").id);
    });
    expect(texts(hook)).toEqual(["elsewhere", "said there"]);
  });

  it("in a thread of 1500, folding one draws one row again", async () => {
    // 100 threads of 15, each reply under the one before it.
    const big = Array.from({ length: 1500 }, (_, i) => {
      const n = 1000 + i;
      const top = n - (i % 15);
      const path = Array.from({ length: (i % 15) + 1 }, (_, d) => top + d);
      return mk(n, `c${n}`, `0.${path.join(".")}`);
    });
    const hook = open({ getComments: jest.fn(async () => ({ items: big })) });
    await settle();
    const before = new Set(hook.result.current.visible);
    expect(before.size).toBe(1500);
    act(() => hook.result.current.setCollapsedFor(big[15].id, true));
    const after = hook.result.current.visible;
    expect(after).toHaveLength(1500 - 14);
    expect(after.filter((v) => !before.has(v))).toEqual([
      expect.objectContaining({ collapsed: true, descendantCount: 14 }),
    ]);
  });

  it("what's new under replies that start folded is counted on the comment they answer", () => {
    const old = { ...root, createdAt: 1_000 };
    const was = { ...reply, createdAt: 2_000 };
    const live = mk(88, "just said", "0.81.82.88");
    const top = mk(89, "a new root", "0.89");
    const roots = buildCommentTree([old, was, live, top]);
    const none = new Set<JanusId>();
    const props = (repliesHidden: ReadonlySet<JanusId>) => ({
      post,
      excludeNsfw: false,
      me: null,
      liveNewIds: new Set<string>([live.id, top.id]),
      visible: flattenVisible(roots, none, none, repliesHidden),
      roots,
      repliesHidden,
      scrollToOffset: jest.fn(),
      scrollYRef: { current: 0 },
    });
    const hook = renderHook(
      (p: ReturnType<typeof props>) => useThreadVisit(p),
      {
        initialProps: props(new Set([old.id])),
      },
    );
    expect([...hook.result.current.newUnder]).toEqual([[old.id, 1]]);
    expect(hook.result.current.newIndices).toEqual([0, 1]);
    expect(hook.result.current.newCount).toBe(2);
    // Opened, the new one is a row of its own.
    hook.rerender(props(none));
    expect(hook.result.current.newIndices).toEqual([2, 3]);
    expect(hook.result.current.newCount).toBe(2);
  });
});
