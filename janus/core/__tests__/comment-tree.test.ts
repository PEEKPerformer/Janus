import {
  buildCommentTree,
  countComments,
  filledRows,
  flattenVisible,
  hangContinuation,
  loadMoreKey,
  missingReplies,
  type CommentNode,
} from "../comment-tree";
import type { Comment, LoadMoreRef } from "../model";
import { buildId, dedupKey, type JanusId } from "../ids";
import { Vote } from "../vote";

// Minimal Comment factory for tree-shape testing (only fields the builder reads).
function cmt(nativeId: string, parent?: JanusId): Comment {
  const id = buildId({
    source: "reddit",
    instance: "www.reddit.com",
    kind: "comment",
    nativeId,
  });
  return {
    id,
    dedupKey: dedupKey(nativeId),
    source: "reddit",
    instance: "www.reddit.com",
    postId: buildId({
      source: "reddit",
      instance: "www.reddit.com",
      kind: "post",
      nativeId: "t3_p",
    }),
    parentId: parent,
    author: {
      id: buildId({
        source: "reddit",
        instance: "www.reddit.com",
        kind: "user",
        nativeId: "u",
      }),
      username: "u",
      handle: "u/u",
    },
    body: {},
    createdAt: 0,
    score: 0,
    scoreHidden: false,
    userVote: Vote.None,
    saved: false,
    isOP: false,
    isStickied: false,
    distinguished: null,
    depth: 0,
    childCount: 0,
    permalinkRoute: {
      source: "reddit",
      instance: "www.reddit.com",
      kind: "post",
      params: {},
    },
    ext: { source: "reddit", distinguished: null },
  };
}

const ids = (nodes: CommentNode[]): string[] =>
  nodes.map((n) => n.comment.dedupKey);

describe("buildCommentTree", () => {
  it("nests children under parents and preserves order", () => {
    const a = cmt("a");
    const b = cmt("b", a.id);
    const c = cmt("c", a.id);
    const d = cmt("d", b.id);
    const e = cmt("e"); // second root

    const forest = buildCommentTree([a, b, c, d, e]);
    expect(ids(forest)).toEqual(["a", "e"]);
    const aNode = forest[0];
    expect(ids(aNode.replies)).toEqual(["b", "c"]); // order preserved
    expect(ids(aNode.replies[0].replies)).toEqual(["d"]);
    expect(countComments(forest)).toBe(5);
  });

  it("treats a comment with an unknown parent as a root (orphan tolerance)", () => {
    const a = cmt("a");
    const orphan = cmt(
      "z",
      buildId({
        source: "reddit",
        instance: "www.reddit.com",
        kind: "comment",
        nativeId: "missing",
      }),
    );
    const forest = buildCommentTree([a, orphan]);
    expect(ids(forest)).toEqual(["a", "z"]);
  });

  it("handles an empty list", () => {
    expect(buildCommentTree([])).toEqual([]);
    expect(countComments([])).toBe(0);
  });

  it("degrades a self-parented comment to a root (no vanish)", () => {
    const a = cmt("a");
    const selfish = cmt("s");
    (selfish as { parentId?: typeof selfish.id }).parentId = selfish.id;
    const forest = buildCommentTree([a, selfish]);
    expect(ids(forest)).toEqual(["a", "s"]);
  });

  it("breaks a 2-cycle into roots instead of infinite-recursing", () => {
    const a = cmt("a");
    const b = cmt("b");
    (a as { parentId?: typeof b.id }).parentId = b.id;
    (b as { parentId?: typeof a.id }).parentId = a.id;
    const forest = buildCommentTree([a, b]);
    expect(forest).toHaveLength(2); // both roots; did not hang or drop
  });
});

describe("flattenVisible", () => {
  it("flattens with depth tags and hides collapsed subtrees", () => {
    const a = cmt("a");
    const b = cmt("b", a.id);
    const c = cmt("c", b.id);
    const d = cmt("d"); // second root
    const forest = buildCommentTree([a, b, c, d]);

    const all = flattenVisible(forest, new Set());
    expect(all.map((v) => v.comment.dedupKey)).toEqual(["a", "b", "c", "d"]);
    expect(all.map((v) => v.depth)).toEqual([0, 1, 2, 0]);
    expect(all[0].descendantCount).toBe(2); // a has b + c
    expect(all[0].hasChildren).toBe(true);
    expect(all[3].hasChildren).toBe(false);

    const collapsed = flattenVisible(forest, new Set([a.id]));
    expect(collapsed.map((v) => v.comment.dedupKey)).toEqual(["a", "d"]); // b, c hidden
    expect(collapsed[0].collapsed).toBe(true);
    expect(collapsed[0].descendantCount).toBe(2); // still reports full subtree for "+N"
  });

  it("emits a load-more row for a truncated subtree, suppressed once expanded", () => {
    const a = cmt("a");
    a.loadMore = { kind: "lemmy-subtree", parentId: 1, depth: 1 };
    const forest = buildCommentTree([a]);

    const rows = flattenVisible(forest, new Set());
    expect(rows).toHaveLength(2); // the comment + a load-more row
    expect(rows[0].loadMore).toBeUndefined();
    expect(rows[1].loadMore).toEqual({
      kind: "lemmy-subtree",
      parentId: 1,
      depth: 1,
    });
    expect(rows[1].depth).toBe(1); // indented under its parent

    // Already-expanded parents don't re-emit the row.
    expect(flattenVisible(forest, new Set(), new Set([a.id]))).toHaveLength(1);
    // Collapsed parents hide the load-more row too.
    expect(flattenVisible(forest, new Set([a.id]))).toHaveLength(1);
  });
});

describe("missingReplies (a source that only counts)", () => {
  const counted = (n: string, childCount: number, parent?: Comment) => ({
    ...cmt(n, parent?.id),
    childCount,
  });
  const named = (comments: Comment[]) =>
    Object.fromEntries(
      [...missingReplies(comments)].map(([id, n]) => [
        comments.find((c) => c.id === id)!.dedupKey,
        n,
      ]),
    );

  it("counts each missing reply once, on the deepest comment it's under", () => {
    // a has 9 in all; b is loaded with 2 of its 5, c with none of its 1.
    const a = counted("a", 9);
    const b = counted("b", 5, a);
    const b1 = counted("b1", 0, b);
    const b2 = counted("b2", 1, b);
    const c = counted("c", 1, a);
    // b lacks 2 of its own besides b2's one; a lacks 9 - (b, b1, b2, c) - 4.
    expect(named([a, b, b1, b2, c])).toEqual({ a: 1, b: 2, b2: 1, c: 1 });
  });

  it("is empty when everything came, whatever order it came in", () => {
    const a = counted("a", 2);
    const b = counted("b", 1, a);
    const c = counted("c", 0, b);
    expect(named([c, b, a])).toEqual({});
    // More loaded than counted (a reply of your own): not a gap either.
    expect(named([{ ...a, childCount: 1 }, b, c])).toEqual({});
  });

  it("survives comments that name each other as parents", () => {
    const a = counted("a", 3);
    const b = counted("b", 3, a);
    (a as { parentId?: typeof b.id }).parentId = b.id;
    expect(() => missingReplies([a, b])).not.toThrow();
  });
});

describe("continuations (more comments at a level)", () => {
  const rest: LoadMoreRef = { kind: "count-only", missingCount: 40, depth: 0 };
  const replies: LoadMoreRef = {
    kind: "count-only",
    missingCount: 3,
    depth: 1,
  };
  const shape = (rows: ReturnType<typeof flattenVisible>) =>
    rows.map((v) =>
      v.continuation
        ? `${v.comment.dedupKey}#more@${v.depth}`
        : v.loadMore
          ? `${v.comment.dedupKey}+replies@${v.depth}`
          : `${v.comment.dedupKey}@${v.depth}`,
    );

  it("ends the level: after the comment's subtree and its replies row, at its own depth", () => {
    const a = cmt("a");
    const b = cmt("b");
    const b1 = cmt("b1", b.id);
    b.loadMore = replies;
    b.continuation = rest;
    const rows = flattenVisible(buildCommentTree([a, b, b1]), new Set());
    expect(shape(rows)).toEqual([
      "a@0",
      "b@0",
      "b1@1",
      "b+replies@1",
      "b#more@0",
    ]);
    expect(rows[4]).toMatchObject({ loadMore: rest, continuation: true });
    expect(rows[3].continuation).toBeUndefined();
  });

  it("stays when its comment is collapsed: it belongs to the level", () => {
    const a = cmt("a");
    const a1 = cmt("a1", a.id);
    a.loadMore = replies;
    a.continuation = rest;
    const rows = flattenVisible(buildCommentTree([a, a1]), new Set([a.id]));
    expect(shape(rows)).toEqual(["a@0", "a#more@0"]);
  });

  it("keeps its loaded state apart from the replies row's", () => {
    const a = cmt("a");
    a.loadMore = replies;
    a.continuation = rest;
    const forest = buildCommentTree([a]);
    const more = loadMoreKey({ comment: a, continuation: true });
    expect(more).toBe(`${a.id}#more`);
    expect(loadMoreKey({ comment: a })).toBe(a.id);
    expect(shape(flattenVisible(forest, new Set(), new Set([a.id])))).toEqual([
      "a@0",
      "a#more@0",
    ]);
    expect(shape(flattenVisible(forest, new Set(), new Set([more])))).toEqual([
      "a@0",
      "a+replies@1",
    ]);
  });

  it("a nested level's row sits under its parent, before the parent's next sibling", () => {
    const a = cmt("a");
    const a1 = cmt("a1", a.id);
    const a2 = cmt("a2", a.id);
    const b = cmt("b");
    a2.continuation = { ...rest, depth: 1 };
    // Loaded later: a3 names a as its parent, so it lands after a2.
    const a3 = cmt("a3", a.id);
    expect(
      shape(flattenVisible(buildCommentTree([a, a1, a2, b]), new Set())),
    ).toEqual(["a@0", "a1@1", "a2@1", "a2#more@1", "b@0"]);
    expect(
      shape(
        flattenVisible(
          buildCommentTree([a, a1, a2, b, a3]),
          new Set(),
          new Set([loadMoreKey({ comment: a2, continuation: true })]),
        ),
      ),
    ).toEqual(["a@0", "a1@1", "a2@1", "a3@1", "b@0"]);
  });

  it("hangContinuation picks the level's last comment, whatever stub it has", () => {
    const a = cmt("a");
    const a1 = { ...cmt("a1", a.id), depth: 1 };
    const b = cmt("b");
    const b1 = { ...cmt("b1", b.id), depth: 1 };
    b.loadMore = replies;
    const flat = [a, a1, b, b1];
    expect(hangContinuation(flat, rest)).toBe(true);
    expect(b.continuation).toBe(rest);
    expect(b.loadMore).toBe(replies);
    expect(a.continuation).toBeUndefined();

    // Under a given parent only, and at a given depth.
    const nested = { ...rest, depth: 1 };
    expect(hangContinuation(flat, nested, { parentId: a.id })).toBe(true);
    expect(a1.continuation).toBe(nested);
    expect(b1.continuation).toBeUndefined();
    const other: LoadMoreRef = { ...replies, depth: 4 };
    expect(hangContinuation(flat, other, { depth: 1 })).toBe(true);
    expect(b1.continuation).toBe(other);

    // No comment at that level: nothing to hang it on.
    expect(hangContinuation(flat, { ...rest, depth: 2 })).toBe(false);
    expect(hangContinuation([], rest)).toBe(false);
  });
});

describe("filledRows: a comment's row after an answer brought it again", () => {
  const having = (c: Comment, loadMore?: LoadMoreRef): Comment => ({
    ...c,
    loadMore,
  });
  const shownAs = (...cs: Comment[]) => new Map(cs.map((c) => [c.id, c]));
  const a = cmt("t1_a");
  const b = cmt("t1_b", a.id);
  const c = cmt("t1_c", b.id);
  const lemmy: LoadMoreRef = {
    kind: "lemmy-subtree",
    parentId: 1,
    depth: 1,
    missingCount: 5,
  };

  it("Lemmy: goes unless the answer says there's more", () => {
    const shown = shownAs(having(a, lemmy));
    // Fewer came than were counted: the others are removed.
    expect(filledRows([a, b], shown)).toEqual([a.id]);
    expect(
      filledRows([having(a, { ...lemmy, missingCount: 4 }), b], shown),
    ).toEqual([]);
    // It had no row, or isn't on screen.
    expect(filledRows([a, b], shownAs(a))).toEqual([]);
    expect(filledRows([a, b], shownAs())).toEqual([]);
  });

  it("Reddit's JSON sends one reply and keeps quiet about the others", () => {
    const named = (...childIds: string[]): LoadMoreRef => ({
      kind: "reddit",
      childIds,
      depth: 1,
    });
    // b was asked for, and brought its own reply c.
    expect(filledRows([a, b, c], shownAs(having(a, named("b", "x"))))).toEqual(
      [],
    );
    expect(filledRows([a, b, c], shownAs(having(a, named("b"))))).toEqual([
      a.id,
    ]);
    // "Continue this thread" names none.
    expect(filledRows([a, b], shownAs(having(a, named())))).toEqual([]);
  });

  it("Hacker News names what a row is for: it goes when all of it came", () => {
    const row = (...ids: number[]): LoadMoreRef => ({
      kind: "hn",
      ids,
      depth: 1,
    });
    const one = cmt("1", a.id);
    const two = cmt("2", a.id);
    const shown = shownAs(having(a, row(1, 2)));
    expect(filledRows([a, one], shown)).toEqual([]);
    expect(filledRows([a, one, two], shown)).toEqual([a.id]);
  });

  it("a row that only counts goes once as many new ones came", () => {
    const counted = (missingCount: number): LoadMoreRef => ({
      kind: "reddit-gql",
      cursor: "x",
      missingCount,
      depth: 1,
    });
    const answer = [a, b, c];
    expect(filledRows(answer, shownAs(having(a, counted(3))))).toEqual([]);
    expect(filledRows(answer, shownAs(having(a, counted(2))))).toEqual([a.id]);
    // b was there already: one is still to come.
    expect(filledRows(answer, shownAs(having(a, counted(2)), b))).toEqual([]);
    expect(filledRows(answer, shownAs(having(a, counted(0))))).toEqual([]);
  });
});
