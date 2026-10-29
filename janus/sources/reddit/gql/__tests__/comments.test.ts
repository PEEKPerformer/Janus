import {
  buildCommentTree,
  flattenVisible,
} from "../../../../core/comment-tree";
import { NotFoundError } from "../../../../core/errors";
import type { Comment } from "../../../../core/model";
import { REDDIT_CAPABILITIES } from "../../capabilities";
import { rid } from "../../mappers/shared";
import { isFinal, isPreflight, isUpstream } from "../../routeMarks";
import { GqlHashError, GqlSchemaError } from "../errors";
import type { GqlLoadMoreRef } from "../mappers/comment";
import { __resetGqlRegistryForTests } from "../operations";
import {
  CRAFTED_FIRST_PAGE,
  craftedChildrenCursor,
  gqlComments,
  gqlCommentsByIds,
  gqlMoreComments,
  postCommentsVariables,
} from "../reads/comments";
import { fakeGqlCtx, type FakeResponse } from "../testing/fakeCtx";
import {
  COMMENT_FRAGMENT_VARIABLES,
  COMMENT_SORT,
  POST_COMMENTS_VARIABLES,
} from "../vars";

beforeEach(() => __resetGqlRegistryForTests());

const postId = rid("post", "t3_1xh2sk9");

/** A 400 for a variable Reddit won't take, as gql-fed sends it. */
const badInput = (variable: string): FakeResponse => ({
  status: 400,
  body: {
    errors: [
      {
        message: "Invalid input",
        path: ["variable", variable],
        extensions: { code: "INVALID_INPUT" },
      },
    ],
  },
});

/** A thread Reddit answered with a forest of `trees`. */
const forestOf = (trees: unknown[], commentCount: number): FakeResponse => ({
  body: {
    data: {
      postInfoById: {
        __typename: "SubredditPost",
        commentCount,
        commentForest: { appliedSort: "CONFIDENCE", trees },
      },
    },
  },
});

/** The rows the thread screen shows, with `collapsed` folded. */
const rowsOf = (items: Comment[], collapsed: Comment[] = []) =>
  flattenVisible(buildCommentTree(items), new Set(collapsed.map((c) => c.id)));

/**
 * The thread ends with exactly one "more comments" row: `lastRoot`'s
 * continuation, at depth 0, after that root's whole subtree, and still
 * there when the root is collapsed.
 */
function expectOneRootContinuation(items: Comment[], lastRoot: string) {
  const root = items.find((c) => c.dedupKey === lastRoot)!;
  for (const collapsed of [[], [root]]) {
    const rows = rowsOf(items, collapsed);
    const more = rows.filter((v) => v.continuation);
    expect(more).toHaveLength(1);
    expect(rows[rows.length - 1]).toMatchObject({
      comment: { dedupKey: lastRoot },
      depth: 0,
      continuation: true,
      loadMore: root.continuation,
    });
  }
  // Nothing else carries a further-roots stub.
  expect(
    items.filter(
      (c) => c !== root && (c.continuation || (c.loadMore as any)?.topLevel),
    ),
  ).toEqual([]);
}

const CRAFTED_EVENT = {
  kind: "op",
  op: "PostComments",
  outcome: "schema_error",
  code: "PostComments:crafted",
};

describe("postCommentsVariables", () => {
  it("sends Hydra's whole set with the post, and no sort unless asked", () => {
    expect(postCommentsVariables("t3_1xh2sk9", {})).toEqual({
      ...POST_COMMENTS_VARIABLES,
      id: "t3_1xh2sk9",
    });
    expect(postCommentsVariables("t3_1xh2sk9", {})).not.toHaveProperty(
      "sortType",
    );
  });

  it("adds the sort as Reddit's enum, the cursor and the page size", () => {
    expect(
      postCommentsVariables("t3_x", {
        sort: "confidence",
        after: CRAFTED_FIRST_PAGE,
        count: 100,
      }),
    ).toEqual({
      ...POST_COMMENTS_VARIABLES,
      id: "t3_x",
      sortType: "CONFIDENCE",
      after: "commenttree:00000000,::0:exr:",
      count: 100,
    });
    // A ref carries the enum Reddit applied; it goes back as is.
    expect(postCommentsVariables("t3_x", { sort: "QA" }).sortType).toBe("QA");
    // A sort Reddit has no enum for is left to the post's suggested sort.
    expect(
      postCommentsVariables("t3_x", { sort: "random" }),
    ).not.toHaveProperty("sortType");
    expect(postCommentsVariables("t3_x", { count: 500 }).count).toBe(200);
    expect(postCommentsVariables("t3_x", { count: 0 }).count).toBe(1);
  });

  it("has an enum for every comment sort Janus offers", () => {
    for (const { id } of REDDIT_CAPABILITIES.sorts.comment)
      expect(COMMENT_SORT[id]).toEqual(expect.stringMatching(/^[A-Z]+$/));
    expect(COMMENT_SORT).toEqual({
      confidence: "CONFIDENCE",
      best: "CONFIDENCE",
      top: "TOP",
      new: "NEW",
      controversial: "CONTROVERSIAL",
      old: "OLD",
      qa: "QA",
      live: "LIVE",
    });
  });
});

describe("craftedChildrenCursor", () => {
  it("asks for every reply of a comment, and a post's roots as the first page", () => {
    expect(craftedChildrenCursor("t1_19rr559apbbkx")).toBe(
      "commenttree:00000000,::1:d1:t1_19rr559apbbkx",
    );
    expect(craftedChildrenCursor("t3_1xh2sk9")).toBe(CRAFTED_FIRST_PAGE);
  });
});

describe("gqlComments", () => {
  it("reads the thread in one call with the crafted cursor", async () => {
    const ctx = fakeGqlCtx({
      responses: { PostComments: "PostComments-politics-top-crafted" },
    });
    const page = await gqlComments(ctx, postId, { sort: "top" });
    expect(ctx.calls).toEqual([
      {
        op: "PostComments",
        vars: {
          ...POST_COMMENTS_VARIABLES,
          id: "t3_1xh2sk9",
          sortType: "TOP",
          after: CRAFTED_FIRST_PAGE,
          count: 200,
        },
      },
    ]);
    expect(page.nextCursor).toBeUndefined();
    expect(page.items).toHaveLength(21);
    expect(ctx.events).toEqual([]);
  });

  it("makes the further roots the last root's continuation", async () => {
    const ctx = fakeGqlCtx({
      responses: { PostComments: "PostComments-politics-top-crafted" },
    });
    const { items } = await gqlComments(ctx, postId, {});
    const roots = items.filter((c) => c.depth === 0);
    expect(roots[roots.length - 1]).toMatchObject({
      dedupKey: "t1_19rrva9o6cj39",
      continuation: {
        kind: "reddit-gql",
        topLevel: true,
        missingCount: 219,
        depth: 0,
        sort: "TOP",
      },
    });
    expect(roots[roots.length - 1].loadMore).toBeUndefined();
    expectOneRootContinuation(items, "t1_19rrva9o6cj39");
  });

  it("keeps the further roots when every root has a reply stub (plain page, follow failed)", async () => {
    // Every root of the plain page has replies behind a stub, so the old
    // rule (the last root with no stub) found none and dropped the rest.
    const ctx = fakeGqlCtx({
      responses: {
        PostComments: (_vars, n) =>
          n === 0
            ? "PostComments-error-missing-var"
            : n === 1
              ? "PostComments-big-confidence"
              : {
                  body: {
                    errors: [
                      {
                        message: "upstream request timeout",
                        extensions: { code: "UPSTREAM_TIMEOUT" },
                      },
                    ],
                  },
                },
      },
    });
    const { items } = await gqlComments(ctx, postId, {});
    expect(ctx.calls).toHaveLength(3);
    const last = items.find((c) => c.dedupKey === "t1_19rrajdwsbp7o")!;
    expect(last.loadMore).toMatchObject({ missingCount: 225, depth: 1 });
    expect(last.continuation).toMatchObject({
      topLevel: true,
      missingCount: 2084,
      depth: 0,
    });
    expectOneRootContinuation(items, "t1_19rrajdwsbp7o");
    // The root's own replies row comes first, one level in.
    const rows = rowsOf(items);
    expect(rows.slice(-2).map((v) => [v.depth, !!v.continuation])).toEqual([
      [1, false],
      [0, true],
    ]);
  });

  it("hangs the follow's further roots on its last root (plain page)", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        PostComments: (_vars, n) =>
          n === 0
            ? "PostComments-error-missing-var"
            : n === 1
              ? "PostComments-big-confidence"
              : "PostComments-big-more-toplevel",
      },
    });
    const { items } = await gqlComments(ctx, postId, {});
    expect(
      items.find((c) => c.dedupKey === "t1_19rs1985arr6q")?.continuation,
    ).toMatchObject({ topLevel: true, missingCount: 412, depth: 0 });
    expectOneRootContinuation(items, "t1_19rs1985arr6q");
  });

  it("takes deleted comments' permalinks from the remembered post", async () => {
    const ctx = fakeGqlCtx({
      responses: { PostComments: "PostComments-politics-top-crafted" },
      postMeta: {
        [postId]: { sub: "pics", permalink: "/r/pics/comments/1xh2sk9/slug/" },
      },
    });
    const { items } = await gqlComments(ctx, postId, {});
    expect(
      items.find((c) => c.dedupKey === "t1_19rrmwudkejdw")?.permalinkRoute
        .params.permalink,
    ).toBe("/r/pics/comments/1xh2sk9/slug/19rrmwudkejdw/");
  });

  it("sends the asked page size, capped at 200, and the sort", async () => {
    const ctx = fakeGqlCtx({
      responses: { PostComments: "PostComments-tiny-qa" },
    });
    const { items } = await gqlComments(ctx, postId, {
      sort: "qa",
      limit: 100,
    });
    expect(ctx.calls[0].vars).toMatchObject({ sortType: "QA", count: 100 });
    expect(items.map((c) => c.dedupKey)).toEqual([
      "t1_19rs4wm8c4ggz",
      "t1_19rs08sjqw8dg",
      "t1_19rs78wy66jxc",
      "t1_19rs0a3hog7z7",
    ]);
    const capped = fakeGqlCtx({
      responses: { PostComments: "PostComments-big-crafted-count500" },
    });
    await gqlComments(capped, postId, { limit: 500 });
    expect(capped.calls[0].vars.count).toBe(200);
  });

  it("reads plainly, then follows the further roots once, when the crafted cursor is refused", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        PostComments: (vars) =>
          vars.after === CRAFTED_FIRST_PAGE
            ? badInput("after")
            : vars.after
              ? "PostComments-small-contest-crafted"
              : "PostComments-small-contest",
      },
    });
    const { items } = await gqlComments(ctx, postId, { sort: "new" });
    expect(ctx.calls.map((c) => c.vars.after)).toEqual([
      CRAFTED_FIRST_PAGE,
      undefined,
      expect.stringContaining("::0:exr:pgsdq8f,19rrnf5dsag8w"),
    ]);
    // The follow keeps the sort Reddit applied to the plain page.
    expect(ctx.calls.map((c) => c.vars.sortType)).toEqual([
      "NEW",
      "NEW",
      "NEW",
    ]);
    expect(ctx.events).toContainEqual(CRAFTED_EVENT);
    // The plain page's roots, then the follow's, each once.
    expect(items.map((c) => c.dedupKey)).toEqual([
      "t1_pgsdq8f",
      "t1_19rrnf5dsag8w",
      "t1_19rpekwwd12o0",
      "t1_19rpdehvd5ebp",
      "t1_ph83xe6",
      "t1_ph6vk4j",
      "t1_pgsqxdx",
    ]);
    // The follow had no further stub, so nothing hangs as rest.
    expect(items.filter((c) => c.continuation)).toEqual([]);
    expect(
      items.filter((c) => (c.loadMore as GqlLoadMoreRef)?.topLevel),
    ).toEqual([]);
  });

  it("keeps the plain page and its stub when the follow fails", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        PostComments: (vars) =>
          vars.after === CRAFTED_FIRST_PAGE
            ? badInput("after")
            : vars.after
              ? { status: 502, body: "Bad gateway" }
              : "PostComments-small-contest",
      },
    });
    const { items } = await gqlComments(ctx, postId, {});
    expect(ctx.calls).toHaveLength(3);
    expect(items).toHaveLength(4);
    expect(items[3]).toMatchObject({
      dedupKey: "t1_19rpdehvd5ebp",
      continuation: { topLevel: true, missingCount: 11, sort: "NEW" },
    });
  });

  it("falls back when the crafted page comes back empty on a thread with comments", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        PostComments: (vars) =>
          vars.after === CRAFTED_FIRST_PAGE
            ? forestOf([], 6)
            : "PostComments-tiny-unknown-var-ignored",
      },
    });
    const { items } = await gqlComments(ctx, postId, {});
    expect(ctx.calls).toHaveLength(2);
    expect(items).toHaveLength(4);
    expect(ctx.events).toEqual([CRAFTED_EVENT]);
  });

  it("falls back when Reddit sends the post without a forest", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        PostComments: (vars) =>
          vars.after === CRAFTED_FIRST_PAGE
            ? {
                body: {
                  data: {
                    postInfoById: {
                      __typename: "SubredditPost",
                      commentCount: 6,
                      commentForest: null,
                    },
                  },
                },
              }
            : "PostComments-tiny-live",
      },
    });
    expect((await gqlComments(ctx, postId, {})).items).toHaveLength(4);
    expect(ctx.calls).toHaveLength(2);
  });

  it("falls back when Reddit rejects the cursor while running", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        PostComments: (vars) =>
          vars.after === CRAFTED_FIRST_PAGE
            ? {
                body: {
                  data: { postInfoById: null },
                  errors: [
                    {
                      message: "Invalid cursor",
                      path: ["postInfoById"],
                      extensions: { code: "INVALID_INPUT" },
                    },
                  ],
                },
              }
            : "PostComments-tiny-qa",
      },
    });
    expect((await gqlComments(ctx, postId, {})).items).toHaveLength(4);
    expect(ctx.events).toContainEqual(CRAFTED_EVENT);
  });

  it("returns an empty thread from one call", async () => {
    const ctx = fakeGqlCtx({ responses: { PostComments: forestOf([], 0) } });
    expect(await gqlComments(ctx, postId, {})).toEqual({ items: [] });
    expect(ctx.calls).toHaveLength(1);
  });

  it("says a missing post isn't there, without a second try", async () => {
    const ctx = fakeGqlCtx({
      responses: { PostComments: "PostComments-error-nonexistent" },
    });
    const e = await gqlComments(ctx, rid("post", "t3_0"), {}).catch((x) => x);
    expect(e).toBeInstanceOf(NotFoundError);
    expect(e.message).toBe("Post not found.");
    expect(isFinal(e)).toBe(false);
    expect(ctx.calls).toHaveLength(1);
  });

  it("throws the plain request's error when both are refused", async () => {
    // gql-fed sends a rejected variable as a 400.
    const refusing = fakeGqlCtx({
      responses: {
        PostComments: { file: "PostComments-error-bad-sort", status: 400 },
      },
    });
    const e = await gqlComments(refusing, postId, {}).catch((x) => x);
    expect(e).toBeInstanceOf(GqlSchemaError);
    expect(e.reason).toBe("bad_variables");
    expect(refusing.calls).toHaveLength(2);
    // As a 200 with no data it reads the same.
    const ctx = fakeGqlCtx({
      responses: { PostComments: "PostComments-error-bad-sort" },
    });
    await expect(gqlComments(ctx, postId, {})).rejects.toBeInstanceOf(
      GqlSchemaError,
    );
    expect(ctx.calls).toHaveLength(2);
  });

  it("leaves a backend failure to the next route", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        PostComments: {
          body: {
            data: null,
            errors: [{ message: "internal error", extensions: { code: 0 } }],
          },
        },
      },
    });
    const e = await gqlComments(ctx, postId, {}).catch((x) => x);
    expect(isUpstream(e)).toBe(true);
    expect(ctx.calls).toHaveLength(1);
  });

  it("reads through the backup document when the primary hash is dead", async () => {
    const ctx = fakeGqlCtx({
      responses: { PostCommentsAmqx: "PostComments-tiny-qa" },
      usable: { PostComments: false },
    });
    expect((await gqlComments(ctx, postId, {})).items).toHaveLength(4);
    expect(ctx.calls.map((c) => c.op)).toEqual(["PostCommentsAmqx"]);
    expect(ctx.events).toContainEqual({
      kind: "op",
      op: "PostComments",
      outcome: "backup_used",
      code: "PostCommentsAmqx",
    });
  });

  it("doesn't blame the cursor for a retired hash", async () => {
    const ctx = fakeGqlCtx({
      responses: {},
      usable: { PostComments: false, PostCommentsAmqx: false },
    });
    const e = await gqlComments(ctx, postId, {}).catch((x) => x);
    expect(e).toBeInstanceOf(GqlHashError);
    expect(isPreflight(e)).toBe(true);
    expect(ctx.events).not.toContainEqual(CRAFTED_EVENT);
  });
});

describe("gqlMoreComments", () => {
  const nestedRef: GqlLoadMoreRef = {
    kind: "reddit-gql",
    cursor: "commenttree:19a5932b,::1:d1:t1_19rqw2u4l886a",
    missingCount: 226,
    depth: 1,
    parentId: "t1_19rqw2u4l886a",
    sort: "CONFIDENCE",
  };

  it("loads a stub with its cursor and sort, starting at its depth", async () => {
    const ctx = fakeGqlCtx({
      responses: { PostComments: "PostComments-big-more-nested" },
    });
    const comments = await gqlMoreComments(ctx, postId, nestedRef);
    expect(ctx.calls).toEqual([
      {
        op: "PostComments",
        vars: {
          ...POST_COMMENTS_VARIABLES,
          id: "t3_1xh2sk9",
          sortType: "CONFIDENCE",
          after: nestedRef.cursor,
        },
      },
    ]);
    expect(comments[0]).toMatchObject({
      dedupKey: "t1_19rr0fqpg7ski",
      depth: 1,
      parentId: rid("comment", "t1_19rqw2u4l886a"),
    });
  });

  it("makes the level's rest the continuation of its last comment", async () => {
    const ctx = fakeGqlCtx({
      responses: { PostComments: "PostComments-big-more-nested" },
    });
    const comments = await gqlMoreComments(ctx, postId, nestedRef);
    const last = comments[comments.length - 1];
    // The rest of t1_19rqw2u4l886a's replies: an `ex` cursor, a sibling
    // continuation one level in.
    expect(last).toMatchObject({
      dedupKey: "t1_19rsc7qorbm8x",
      depth: 1,
      continuation: {
        kind: "reddit-gql",
        cursor: expect.stringMatching(/^commenttree:e8965a52,::0:ex:/),
        missingCount: 4,
        depth: 1,
        parentId: "t1_19rqw2u4l886a",
        sort: "CONFIDENCE",
      },
    });
    expect(last.loadMore).toBeUndefined();
    // On screen, under the parent: one row at depth 1 after the last
    // reply, there while that reply is collapsed too.
    const parent = {
      ...comments[0],
      id: rid("comment", "t1_19rqw2u4l886a"),
      dedupKey: "t1_19rqw2u4l886a",
      parentId: undefined,
      depth: 0,
      loadMore: undefined,
      continuation: undefined,
    } as Comment;
    for (const collapsed of [[], [last]]) {
      const rows = rowsOf([parent, ...comments], collapsed);
      expect(rows.filter((v) => v.continuation)).toHaveLength(1);
      expect(rows[rows.length - 1]).toMatchObject({
        comment: { dedupKey: "t1_19rsc7qorbm8x" },
        depth: 1,
        continuation: true,
      });
    }
    // Comments that have their own stub keep it.
    expect(
      comments.find((c) => c.dedupKey === "t1_19rr1voto9y00")?.loadMore,
    ).toMatchObject({
      missingCount: 2,
      depth: 2,
      parentId: "t1_19rr1voto9y00",
    });
    expect(
      comments.find((c) => c.dedupKey === "t1_19rren07905ep")?.loadMore,
    ).toMatchObject({ depth: 11, missingCount: 1 });
  });

  it("loads further roots for a top-level stub", async () => {
    const ctx = fakeGqlCtx({
      responses: { PostComments: "PostComments-big-more-toplevel" },
    });
    const comments = await gqlMoreComments(ctx, postId, {
      kind: "reddit-gql",
      cursor: "commenttree:9a495933,::0:ex:,WY76",
      missingCount: 2084,
      depth: 0,
      sort: "CONFIDENCE",
      topLevel: true,
    });
    const roots = comments.filter((c) => c.depth === 0);
    expect(roots.map((c) => c.parentId)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    // The next "more comments" is the last root's continuation, though it
    // has a reply stub of its own.
    expect(roots[2]).toMatchObject({
      dedupKey: "t1_19rs1985arr6q",
      loadMore: { missingCount: 20, depth: 1 },
      continuation: { topLevel: true, missingCount: 412 },
    });
    expect(roots[0].loadMore).toBeUndefined();
    expectOneRootContinuation(comments, "t1_19rs1985arr6q");
  });

  it("rebuilds a refused cursor from the parent, once", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        PostComments: (vars) =>
          vars.after.includes("::1:d1:") &&
          vars.after.startsWith("commenttree:00000000")
            ? "PostComments-big-crafted-children"
            : badInput("after"),
      },
    });
    const comments = await gqlMoreComments(ctx, postId, {
      kind: "reddit-gql",
      cursor: "commenttree:0e2acad0,::0:ex:,WY_i",
      missingCount: 3,
      depth: 5,
      parentId: "t1_19rr559apbbkx",
      sort: "CONFIDENCE",
    });
    expect(ctx.calls.map((c) => c.vars.after)).toEqual([
      "commenttree:0e2acad0,::0:ex:,WY_i",
      "commenttree:00000000,::1:d1:t1_19rr559apbbkx",
    ]);
    expect(ctx.events).toContainEqual({
      kind: "op",
      op: "PostComments",
      outcome: "schema_error",
      code: "PostComments:cursor",
    });
    expect(comments.map((c) => [c.dedupKey, c.depth])).toEqual([
      ["t1_19rr8cvos5qap", 5],
      ["t1_19rrvcpg5e3xd", 6],
      ["t1_19rr9v55lzuxx", 5],
      ["t1_19rra6zgjwgv6", 6],
      ["t1_19rr5zdb08z8h", 5],
    ]);
  });

  it("rebuilds a cursor that comes back empty where replies were promised", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        PostComments: (_vars, n) =>
          n === 0 ? forestOf([], 3199) : "PostComments-big-crafted-children",
      },
    });
    const comments = await gqlMoreComments(ctx, postId, {
      kind: "reddit-gql",
      cursor: "commenttree:e61318df,::1:d1:t1_19rr559apbbkx",
      missingCount: 5,
      depth: 3,
      parentId: "t1_19rr559apbbkx",
    });
    expect(ctx.calls).toHaveLength(2);
    expect(comments).toHaveLength(5);
  });

  it("throws when the rebuilt cursor fails too, after one retry", async () => {
    const ctx = fakeGqlCtx({ responses: { PostComments: badInput("after") } });
    await expect(
      gqlMoreComments(ctx, postId, nestedRef),
    ).rejects.toBeInstanceOf(GqlSchemaError);
    expect(ctx.calls).toHaveLength(2);
  });

  it("can't rebuild a top-level stub's cursor", async () => {
    const ctx = fakeGqlCtx({ responses: { PostComments: badInput("after") } });
    await expect(
      gqlMoreComments(ctx, postId, {
        kind: "reddit-gql",
        cursor: "commenttree:9a495933,::0:ex:,WY76",
        missingCount: 10,
        depth: 0,
        topLevel: true,
      }),
    ).rejects.toBeInstanceOf(GqlSchemaError);
    expect(ctx.calls).toHaveLength(1);
  });

  it("doesn't retry a failure that isn't about the cursor", async () => {
    const upstreamCtx = fakeGqlCtx({
      responses: {
        PostComments: {
          body: {
            data: null,
            errors: [
              { message: "timeout", extensions: { code: "UPSTREAM_TIMEOUT" } },
            ],
          },
        },
      },
    });
    const e = await gqlMoreComments(upstreamCtx, postId, nestedRef).catch(
      (x) => x,
    );
    expect(isUpstream(e)).toBe(true);
    expect(upstreamCtx.calls).toHaveLength(1);

    const gone = fakeGqlCtx({
      responses: { PostComments: "PostComments-error-nonexistent" },
    });
    const missing = await gqlMoreComments(gone, postId, nestedRef).catch(
      (x) => x,
    );
    expect(missing).toBeInstanceOf(NotFoundError);
    expect(missing.message).toBe("Post not found.");
    expect(gone.calls).toHaveLength(1);
  });

  it("never sends a synthetic deleted-comment id", async () => {
    const ctx = fakeGqlCtx({ responses: { PostComments: badInput("after") } });
    await expect(
      gqlMoreComments(ctx, postId, {
        kind: "reddit-gql",
        cursor: "commenttree:1,::1:ex:,X",
        missingCount: 2,
        depth: 1,
        parentId: "t1_deleted_4",
      }),
    ).rejects.toBeInstanceOf(GqlSchemaError);
    expect(ctx.calls).toHaveLength(1);
    expect(JSON.stringify(ctx.calls)).not.toContain("t1_deleted_4");
  });

  it("reads a post-level parent's stub as roots", async () => {
    // A JSON thread's top-level "more" names the post as its parent.
    const ctx = fakeGqlCtx({
      responses: { PostComments: "PostComments-small-contest-crafted" },
    });
    const comments = await gqlMoreComments(ctx, postId, {
      kind: "reddit-gql",
      cursor: craftedChildrenCursor("t3_1xh2sk9"),
      missingCount: 3,
      depth: 0,
      parentId: "t3_1xh2sk9",
    });
    expect(ctx.calls[0].vars.after).toBe(CRAFTED_FIRST_PAGE);
    expect(comments.filter((c) => c.depth === 0)).toHaveLength(6);
    expect(comments.every((c) => c.depth > 0 || !c.parentId)).toBe(true);
  });
});

describe("gqlCommentsByIds", () => {
  const ids = [
    "t1_19rr19znbxl5v",
    "t1_19rs1985arr6q",
    "t1_19rrnkpx62boh",
    "t1_19rr5y0et1tgk",
    "t1_0",
    "t1_19rrmk1gmwa77",
  ];

  it("returns comments in the order asked, null where there's none to show", async () => {
    const ctx = fakeGqlCtx({
      responses: { LiveCommentsByIds: "LiveCommentsByIds-mixed" },
    });
    const comments = await gqlCommentsByIds(ctx, ids);
    expect(ctx.calls).toEqual([
      {
        op: "LiveCommentsByIds",
        vars: { ...COMMENT_FRAGMENT_VARIABLES, ids },
      },
    ]);
    expect(comments.map((c) => c?.dedupKey ?? null)).toEqual([
      "t1_19rr19znbxl5v",
      "t1_19rs1985arr6q",
      // A deleted comment: its id, but no permalink to place it by.
      null,
      "t1_19rr5y0et1tgk",
      null,
      "t1_19rrmk1gmwa77",
    ]);
    expect(comments[0]).toMatchObject({
      postId: rid("post", "t3_1xh2sk9"),
      context: { community: { name: "AskReddit" } },
    });
    expect(comments[1]?.body.text).toBe("[removed]");
    expect(comments[5]).toMatchObject({
      distinguished: "moderator",
      postId: rid("post", "t3_1xhfx4e"),
      context: { community: { name: "pics" } },
    });
  });

  it("matches slots by id, not by position", async () => {
    const ctx = fakeGqlCtx({
      responses: { LiveCommentsByIds: "LiveCommentsByIds-mixed" },
    });
    const comments = await gqlCommentsByIds(ctx, [
      "t1_19rrmk1gmwa77",
      "t1_missing",
      "t1_19rr19znbxl5v",
    ]);
    expect(comments.map((c) => c?.dedupKey ?? null)).toEqual([
      "t1_19rrmk1gmwa77",
      null,
      "t1_19rr19znbxl5v",
    ]);
  });

  it("reads the same through the backup document", async () => {
    const ctx = fakeGqlCtx({
      responses: { LiveCommentsByIdsAmqx: "LiveCommentsByIds-amqx" },
      usable: { LiveCommentsByIds: false },
    });
    const comments = await gqlCommentsByIds(ctx, [
      "t1_0",
      "t1_19rr19znbxl5v",
      "t1_1",
    ]);
    expect(ctx.calls.map((c) => c.op)).toEqual(["LiveCommentsByIdsAmqx"]);
    expect(comments.map((c) => c?.dedupKey ?? null)).toEqual([
      null,
      "t1_19rr19znbxl5v",
      null,
    ]);
  });

  it("sends nothing for no ids, and never a synthetic or foreign one", async () => {
    const ctx = fakeGqlCtx({
      responses: { LiveCommentsByIds: "LiveCommentsByIds-mixed" },
    });
    expect(await gqlCommentsByIds(ctx, [])).toEqual([]);
    expect(await gqlCommentsByIds(ctx, ["t1_deleted_3", "t3_abc"])).toEqual([
      null,
      null,
    ]);
    expect(ctx.calls).toHaveLength(0);
  });

  it("asks 50 at a time, each id once", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        LiveCommentsByIds: (vars) => ({
          body: { data: { commentsByIds: vars.ids.map(() => null) } },
        }),
      },
    });
    const many = Array.from({ length: 120 }, (_, i) => `t1_${i.toString(36)}`);
    const out = await gqlCommentsByIds(ctx, [...many, many[0]]);
    expect(out).toHaveLength(121);
    expect(ctx.calls.map((c) => c.vars.ids.length)).toEqual([50, 50, 20]);
  });
});
