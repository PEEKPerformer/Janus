/**
 * A thread read from Reddit's JSON: the comments it holds back stay a tap
 * away, and what a tap loads lands where its row was.
 */
import { buildCommentTree, flattenVisible } from "../../../core/comment-tree";
import {
  ForbiddenError,
  NetworkError,
  NotFoundError,
} from "../../../core/errors";
import type { Comment, LoadMoreRef } from "../../../core/model";
import { loadGqlFixture } from "../gql/testing/fixtures";
import { rid } from "../mappers/shared";
import { __resetRoutesForTests, setRouteOverrides } from "../routes";
import { gqlAdapter } from "../testing/gqlHarness";

beforeEach(() => __resetRoutesForTests());

const post = rid("post", "t3_p");

const t1 = (id: string, parent: string, replies: any[] = []) => ({
  kind: "t1",
  data: {
    name: `t1_${id}`,
    id,
    parent_id: parent,
    author: "someone",
    body: id,
    created: 1_700_000_000,
    ups: 1,
    replies: replies.length ? { data: { children: replies } } : "",
  },
});
const stub = (parent: string, children: string[], count = children.length) => ({
  kind: "more",
  data: { parent_id: parent, children, count, depth: 0 },
});
const listing = (children: any[]) => [{}, { data: { children } }];

/** The thread as drawn: "<depth>:<body>", stubs as "<depth>:more <n>". */
const drawn = (comments: Comment[], loaded: string[] = []) =>
  flattenVisible(
    buildCommentTree(comments),
    new Set(),
    new Set(loaded) as never,
  ).map(
    (v) =>
      `${v.depth}:${v.loadMore ? "more" : (v.comment.body.text as string)}`,
  );

/** Only the JSON hosts: what happens when the app API is no help. */
const jsonOnly = () =>
  setRouteOverrides({ version: 1, ops: { comments: ["www"] } });

type JsonRef = Extract<LoadMoreRef, { kind: "reddit" }>;

describe("the thread's first page", () => {
  it("hangs the roots Reddit held back on the last one", async () => {
    const r = gqlAdapter({
      account: "me",
      json: () =>
        listing([
          t1("a", "t3_p", [t1("a1", "t1_a")]),
          t1("b", "t3_p"),
          stub("t3_p", ["c", "d"], 900),
        ]),
    });
    const { items } = await r.adapter.getComments(post, { sort: "top" });
    expect(drawn(items)).toEqual(["0:a", "1:a1", "0:b", "0:more"]);
    expect(items[2].continuation).toEqual({
      kind: "reddit",
      childIds: ["c", "d"],
      missingCount: 900,
      depth: 0,
      parentId: "t3_p",
      sort: "top",
      shownRoots: ["a", "b"],
    });
    expect(r.jsonCalls()[0].url).toContain("limit=200");
  });
});

describe("more replies, by id", () => {
  beforeEach(jsonOnly);

  it("land under their parent, at its level", async () => {
    const r = gqlAdapter({
      account: "me",
      json: (u) =>
        u.includes("/comment/a2")
          ? listing([t1("a2", "t1_a", [t1("a2x", "t1_a2")])])
          : u.includes("/comment/a3")
            ? listing([t1("a3", "t1_a")])
            : listing([
                t1("a", "t3_p", [t1("a1", "t1_a"), stub("t1_a", ["a2", "a3"])]),
                t1("b", "t3_p"),
              ]),
    });
    const { items } = await r.adapter.getComments(post, {});
    const more = await r.adapter.loadMoreComments(post, items[0].loadMore!);
    expect(more.map((c) => c.depth)).toEqual([1, 2, 1]);
    expect(drawn([...items, ...more], [items[0].id])).toEqual([
      "0:a",
      "1:a1",
      "1:a2",
      "2:a2x",
      "1:a3",
      "0:b",
    ]);
  });

  const ref = (n: number, over: Partial<JsonRef> = {}): JsonRef => ({
    kind: "reddit",
    childIds: Array.from({ length: n }, (_, i) => `c${i}`),
    depth: 1,
    parentId: "t1_a",
    ...over,
  });
  const byId = (u: string) => /\/comment\/([a-z0-9]+)/.exec(u)![1];

  it("20 a tap; the others wait on the last one loaded", async () => {
    const r = gqlAdapter({
      account: "me",
      json: (u) => listing([t1(byId(u), "t1_a")]),
    });
    const more = await r.adapter.loadMoreComments(
      post,
      ref(50, { missingCount: 90, sort: "new" }),
    );
    expect(r.jsonCalls()).toHaveLength(20);
    expect(r.jsonCalls()[0].url).toContain("sort=new");
    expect(more).toHaveLength(20);
    expect(more.filter((c) => c.continuation)).toEqual([more[19]]);
    expect(more[19].continuation).toMatchObject({
      childIds: ref(50).childIds.slice(20),
      missingCount: 70,
      depth: 1,
      parentId: "t1_a",
      sort: "new",
    });
  });

  it("one that failed to load stays loadable; one that's gone doesn't", async () => {
    const r = gqlAdapter({
      account: "me",
      json: (u) =>
        byId(u) === "c0"
          ? listing([t1("c0", "t1_a")])
          : byId(u) === "c1"
            ? new NetworkError("down", 502)
            : new NotFoundError(),
    });
    const [c0, ...rest] = await r.adapter.loadMoreComments(post, ref(3));
    expect(rest).toEqual([]);
    expect(c0.continuation).toMatchObject({ childIds: ["c1"] });
  });

  it("says so when none loads, and when there's nothing left", async () => {
    const down = gqlAdapter({
      account: "me",
      json: () => new NetworkError("offline"),
    });
    await expect(
      down.adapter.loadMoreComments(post, ref(2)),
    ).rejects.toBeInstanceOf(NetworkError);
    const gone = gqlAdapter({
      account: "me",
      json: () => new NotFoundError(),
    });
    expect(await gone.adapter.loadMoreComments(post, ref(2))).toEqual([]);
  });

  it("'continue this thread' reads the replies off their parent", async () => {
    const r = gqlAdapter({
      account: "me",
      json: () =>
        listing([
          t1("deep", "t1_up", [
            t1("d1", "t1_deep", [t1("d2", "t1_d1")]),
            stub("t1_deep", ["d3"]),
          ]),
        ]),
    });
    const more = await r.adapter.loadMoreComments(
      post,
      ref(0, { depth: 10, parentId: "t1_deep" }),
    );
    expect(r.jsonCalls()).toHaveLength(1);
    expect(r.jsonCalls()[0].url).toContain("/comments/p/comment/deep.json");
    expect(more.map((c) => [c.dedupKey, c.depth, c.parentId])).toEqual([
      ["t1_d1", 10, rid("comment", "t1_deep")],
      ["t1_d2", 11, rid("comment", "t1_d1")],
    ]);
    expect(more[0].continuation).toMatchObject({ childIds: ["d3"], depth: 10 });
  });
});

describe("more comments through the app API first", () => {
  // The fixture's answer: three replies of t1_19rr559apbbkx, two of them
  // with a reply of their own.
  const parent = "19rr559apbbkx";
  const [x, y, z] = ["19rr8cvos5qap", "19rr9v55lzuxx", "19rr5zdb08z8h"];

  it("one request for several replies, without the ones already shown", async () => {
    const r = gqlAdapter({
      account: "me",
      gql: { PostComments: "PostComments-big-crafted-children" },
      json: () => new Error("JSON must not be asked"),
    });
    const more = await r.adapter.loadMoreComments(post, {
      kind: "reddit",
      childIds: [y, z],
      depth: 1,
      parentId: `t1_${parent}`,
      sort: "new",
    });
    expect(r.gqlCalls()).toHaveLength(1);
    expect(r.gqlCalls()[0].vars).toMatchObject({
      after: `commenttree:00000000,::1:d1:t1_${parent}`,
      sortType: "NEW",
    });
    expect(
      more.filter((c) => c.depth === 1).map((c) => [c.dedupKey, c.parentId]),
    ).toEqual([
      [`t1_${y}`, rid("comment", `t1_${parent}`)],
      [`t1_${z}`, rid("comment", `t1_${parent}`)],
    ]);
    // y's own reply came along; x, on screen already, and its reply didn't.
    expect(more).toHaveLength(3);
    expect(more.some((c) => c.dedupKey === `t1_${x}`)).toBe(false);
  });

  it("a single hidden reply is one JSON request, for just that one", async () => {
    const r = gqlAdapter({
      account: "me",
      json: () => listing([t1("only", "t1_a")]),
    });
    const more = await r.adapter.loadMoreComments(post, {
      kind: "reddit",
      childIds: ["only"],
      depth: 1,
      parentId: "t1_a",
    });
    expect(more).toHaveLength(1);
    expect(r.gqlCalls()).toEqual([]);
  });

  const roots: JsonRef = {
    kind: "reddit",
    childIds: ["c", "d"],
    missingCount: 412,
    depth: 0,
    parentId: "t3_p",
    shownRoots: ["a", "b"],
  };

  it("further roots: the ones after those shown, and the rest after them", async () => {
    const r = gqlAdapter({
      account: "me",
      gql: { PostComments: "PostComments-big-more-toplevel" },
    });
    const more = await r.adapter.loadMoreComments(post, roots);
    expect(r.gqlCalls()[0].vars.after).toBe("commenttree:00000000,::0:exr:a,b");
    expect(r.jsonCalls()).toEqual([]);
    const top = more.filter((c) => !c.parentId);
    expect(top).toHaveLength(3);
    expect(top[2].continuation).toMatchObject({
      kind: "reddit-gql",
      topLevel: true,
      missingCount: 412,
    });
  });

  it("asks JSON when the app API sends only what's on screen", async () => {
    const shown = JSON.parse(loadGqlFixture("PostComments-big-more-toplevel"))
      .data.postInfoById.commentForest.trees.filter(
        (t: any) => t.depth === 0 && t.node,
      )
      .map((t: any) => t.node.id.slice(3));
    const r = gqlAdapter({
      account: "me",
      gql: { PostComments: "PostComments-big-more-toplevel" },
      json: (u) => listing([t1(/comment\/(\w+)/.exec(u)![1], "t3_p")]),
    });
    const more = await r.adapter.loadMoreComments(post, {
      ...roots,
      shownRoots: shown,
    });
    expect(more.map((c) => c.dedupKey)).toEqual(["t1_c", "t1_d"]);
    // An odd answer isn't a block: the app API stays in use.
    expect(r.events.filter((e) => e.outcome === "blocked")).toEqual([]);
  });

  it("asks JSON for replies the app API says nothing about", async () => {
    const r = gqlAdapter({
      account: "me",
      gql: {
        PostComments: {
          body: {
            data: {
              postInfoById: { commentCount: 9, commentForest: { trees: [] } },
            },
          },
        },
      },
      json: (u) => listing([t1(/comment\/(\w+)/.exec(u)![1], "t1_a")]),
    });
    const more = await r.adapter.loadMoreComments(post, {
      kind: "reddit",
      childIds: ["c1", "c2"],
      depth: 1,
      parentId: "t1_a",
    });
    expect(more.map((c) => c.dedupKey)).toEqual(["t1_c1", "t1_c2"]);
  });

  it("JSON takes over when the app API refuses", async () => {
    const r = gqlAdapter({
      account: "me",
      gql: { PostComments: { status: 403, body: "blocked" } },
      json: (u) =>
        u.includes("/comment/")
          ? listing([t1(/comment\/(\w+)/.exec(u)![1], "t1_a")])
          : new ForbiddenError(),
    });
    const more = await r.adapter.loadMoreComments(post, {
      kind: "reddit",
      childIds: ["c1", "c2"],
      depth: 1,
      parentId: "t1_a",
    });
    expect(more.map((c) => c.parentId)).toEqual([
      rid("comment", "t1_a"),
      rid("comment", "t1_a"),
    ]);
  });
});
