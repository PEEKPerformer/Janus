import {
  buildCommentTree,
  flattenVisible,
  type CommentNode,
} from "../../../../core/comment-tree";
import type { Comment } from "../../../../core/model";
import { Vote } from "../../../../core/vote";
import { rid } from "../../mappers/shared";
import {
  mapGqlComments,
  mapGqlStandaloneComment,
  resolveCommentMedia,
  type GqlCommentTree,
  type GqlCommentsContext,
} from "../mappers/comment";
import { loadGqlFixture } from "../testing/fixtures";

const postId = rid("post", "t3_1xh2sk9");

function forest(name: string): {
  appliedSort: string;
  trees: GqlCommentTree[];
} {
  return JSON.parse(loadGqlFixture(name)).data.postInfoById.commentForest;
}

function mapFixture(
  name: string,
  ctx: Partial<GqlCommentsContext> = {},
): ReturnType<typeof mapGqlComments> {
  const f = forest(name);
  return mapGqlComments(f.trees, { postId, sort: f.appliedSort, ...ctx });
}

const byName = (comments: Comment[], fullname: string) => {
  const c = comments.find((x) => x.dedupKey === fullname);
  if (!c) throw new Error(`no ${fullname}`);
  return c;
};

const liveNodes = (): any[] =>
  JSON.parse(loadGqlFixture("LiveCommentsByIds-mixed")).data.commentsByIds;

describe("mapGqlComments on a plain first page", () => {
  const { comments, rest, orphans } = mapFixture("PostComments-big-confidence");

  it("maps each root with its replies' stub as a reddit-gql loadMore", () => {
    expect(comments.map((c) => c.dedupKey)).toEqual([
      "t1_19rr19znbxl5v",
      "t1_19rr8fds3kj1h",
      "t1_19rrajdwsbp7o",
    ]);
    const counts = [140, 63, 225];
    comments.forEach((c, i) => {
      const fullname = c.dedupKey;
      expect(c.depth).toBe(0);
      expect(c.parentId).toBeUndefined();
      expect(c.childCount).toBe(counts[i]);
      expect(c.loadMore).toEqual({
        kind: "reddit-gql",
        cursor: expect.stringMatching(new RegExp(`::1:d1:${fullname}$`)),
        missingCount: counts[i],
        depth: 1,
        parentId: fullname,
        sort: "CONFIDENCE",
      });
    });
    expect(orphans).toEqual([]);
  });

  it("returns the further roots as a top-level rest", () => {
    expect(rest).toEqual({
      kind: "reddit-gql",
      cursor: expect.stringContaining("::0:ex:,"),
      missingCount: 2084,
      depth: 0,
      sort: "CONFIDENCE",
      topLevel: true,
    });
  });

  it("maps the comment fields the JSON route has", () => {
    const [first] = comments;
    expect(first).toMatchObject({
      id: rid("comment", "t1_19rr19znbxl5v"),
      source: "reddit",
      instance: "www.reddit.com",
      postId,
      author: {
        id: rid("user", "hopefullyhopeful"),
        username: "hopefullyhopeful",
        handle: "u/hopefullyhopeful",
      },
      body: {
        markdown: expect.stringMatching(/^The new\(ish\) treatment/),
        text: expect.stringMatching(/^The new\(ish\) treatment/),
      },
      createdAt: Date.UTC(2026, 9, 27, 21, 49, 21, 334),
      score: 11325,
      scoreHidden: false,
      userVote: Vote.None,
      saved: false,
      isOP: false,
      isStickied: false,
      distinguished: null,
      permalinkRoute: {
        source: "reddit",
        instance: "www.reddit.com",
        kind: "post",
        params: {
          permalink:
            "/r/AskReddit/comments/1xh2sk9/scientists_of_reddit_whats_a_discovery_that/19rr19znbxl5v/",
        },
      },
      ext: { source: "reddit", distinguished: null },
    });
    expect(first.body.html).toBeUndefined();
    expect(first.flair).toBeUndefined();
    expect(first.context).toBeUndefined();
  });
});

describe("mapGqlComments on the crafted first page", () => {
  const { comments, rest } = mapFixture("PostComments-politics-top-crafted");

  it("recovers deleted comments' ids from their replies", () => {
    for (const fullname of [
      "t1_19rrmwudkejdw",
      "t1_19rrnkpx62boh",
      "t1_19rrvf33sarhd",
    ]) {
      const c = byName(comments, fullname);
      expect(c.body).toEqual({ markdown: "[deleted]", text: "[deleted]" });
      expect(c.author.username).toBe("[deleted]");
      expect(c.score).toBe(0);
    }
    expect(byName(comments, "t1_19rrmwudkejdw")).toMatchObject({
      depth: 0,
      parentId: undefined,
    });
    expect(byName(comments, "t1_19rrnkpx62boh")).toMatchObject({
      depth: 1,
      parentId: rid("comment", "t1_19rrn93i7m4ys"),
    });
    // Its reply hangs under it by the recovered id.
    expect(byName(comments, "t1_19rrnuhgae36o").parentId).toBe(
      rid("comment", "t1_19rrnkpx62boh"),
    );
  });

  it("maps AutoModerator's sticky, the OP and hidden scores", () => {
    expect(byName(comments, "t1_19rrmk1gmwa77")).toMatchObject({
      distinguished: "moderator",
      isStickied: true,
      scoreHidden: true,
      ext: { source: "reddit", distinguished: "moderator" },
    });
    expect(byName(comments, "t1_19rrnmoufixlw").isOP).toBe(true);
    expect(byName(comments, "t1_19rrn0irtepia").isOP).toBe(false);
  });

  it("resolves giphy and image media in text, keeping the markdown raw", () => {
    const gif = byName(comments, "t1_19rrnj5n368x1");
    expect(gif.body.markdown).toBe("![gif](giphy|QJpGSiMvTWhkLeW2IH)");
    expect(gif.body.text).toBe(
      "![gif](https://external-preview.redd.it/NnqHe0abDJDveBESpzlBSD5t17CkaXnU9aV9YXAqwjU.gif?auto=webp&s=b8b6ea9a88fcd16534306606a935a67034d0e700)",
    );
    expect(byName(comments, "t1_19rrxnhyh16sj").body.text).toMatch(
      /^White Russians.*\n\n!\[gif\]\(https:\/\/external-preview\.redd\.it\/FnNWcc/s,
    );
    expect(byName(comments, "t1_19rrv03223dlx").body.text).toBe(
      "![img](https://i.redd.it/tjhn6sy2a6yh1.png)",
    );
  });

  it("gives a reply's stub to the reply, one level down", () => {
    expect(byName(comments, "t1_19rrpjcpdrb1f")).toMatchObject({
      depth: 1,
      childCount: 1,
      loadMore: {
        kind: "reddit-gql",
        cursor: expect.stringContaining("::2:ex:,"),
        missingCount: 1,
        depth: 2,
        parentId: "t1_19rrpjcpdrb1f",
        sort: "TOP",
      },
    });
  });

  it("stamps the applied sort into every ref", () => {
    const refs = comments.flatMap((c) => (c.loadMore ? [c.loadMore] : []));
    expect(refs.length).toBeGreaterThan(2);
    for (const ref of [...refs, rest])
      expect(ref).toMatchObject({ kind: "reddit-gql", sort: "TOP" });
  });

  it("returns the remaining roots as rest", () => {
    expect(rest).toMatchObject({
      missingCount: 219,
      depth: 0,
      topLevel: true,
    });
  });

  it("counts children as the JSON mapper does: inline replies plus the stub", () => {
    // Two inline replies, no stub.
    expect(byName(comments, "t1_19rrn0irtepia").childCount).toBe(2);
    // One inline reply plus a stub of 2.
    expect(byName(comments, "t1_19rrmwudkejdw").childCount).toBe(3);
    expect(byName(comments, "t1_19rrnmoufixlw").childCount).toBe(0);
  });

  it("nests through buildCommentTree the way the thread shows it", () => {
    const tree = buildCommentTree(comments);
    const shape = (nodes: CommentNode[]): unknown[] =>
      nodes.map((n) =>
        n.replies.length
          ? { [n.comment.dedupKey]: shape(n.replies) }
          : n.comment.dedupKey,
      );
    expect(shape(tree)).toEqual([
      "t1_19rrmk1gmwa77",
      { t1_19rrn0irtepia: ["t1_19rrnj5n368x1", "t1_19rrxnhyh16sj"] },
      "t1_19rrv03223dlx",
      {
        t1_19rrmtdybhdib: [{ t1_19rrpn2knuvfp: ["t1_19rrr9812u6cg"] }],
      },
      { t1_19rrmw6sxweck: ["t1_19rrnmoufixlw"] },
      { t1_19rrnkhbceppf: ["t1_19rrpjcpdrb1f"] },
      { t1_19rrmwudkejdw: ["t1_19rrt3xpi9t43"] },
      {
        t1_19rrn93i7m4ys: [{ t1_19rrnkpx62boh: ["t1_19rrnuhgae36o"] }],
      },
      {
        t1_19rrva9o6cj39: [
          { t1_19rrvf33sarhd: ["t1_19rrvkjbpwjvl", "t1_19rrvjhptxswx"] },
        ],
      },
    ]);
    // Flattened for display, every comment keeps its mapped depth, and each
    // stub becomes a row after its comment's replies, at the ref's depth.
    const rows = flattenVisible(tree, new Set());
    for (const row of rows)
      expect(row.depth).toBe(row.loadMore?.depth ?? row.comment.depth);
    const moreRows = rows.filter((r) => r.loadMore);
    expect(moreRows.map((r) => [r.comment.dedupKey, r.depth])).toEqual([
      ["t1_19rrr9812u6cg", 3],
      ["t1_19rrpjcpdrb1f", 2],
      ["t1_19rrmwudkejdw", 1],
      ["t1_19rrnuhgae36o", 3],
    ]);
  });
});

describe("mapGqlComments on load-more pages", () => {
  it("keeps a removed comment's replies and a suspended author's name", () => {
    const { comments, rest } = mapFixture("PostComments-big-more-toplevel");
    const removed = byName(comments, "t1_19rs1985arr6q");
    expect(removed.author.username).toBe("[deleted]");
    expect(removed.body).toEqual({ markdown: "[removed]", text: "[removed]" });
    expect(removed.editedAt).toBe(Date.UTC(2026, 9, 28, 11, 33, 51, 20));
    expect(removed.childCount).toBe(21);
    expect(removed.loadMore).toMatchObject({ missingCount: 20, depth: 1 });
    expect(byName(comments, "t1_19rs4820kk31h").parentId).toBe(removed.id);
    expect(byName(comments, "t1_19rr5y0et1tgk").author.username).toBe(
      "_MilkySparrow",
    );
    expect(rest).toMatchObject({ missingCount: 412, topLevel: true });
  });

  it("places a comment's replies under it, at its depth", () => {
    const { comments, rest, orphans } = mapFixture(
      "PostComments-big-more-nested",
      { baseDepth: 1, baseParentId: "t1_19rqw2u4l886a" },
    );
    expect(comments[0]).toMatchObject({
      dedupKey: "t1_19rr0fqpg7ski",
      depth: 1,
      parentId: rid("comment", "t1_19rqw2u4l886a"),
    });
    // Relative depth 10 is "continue this thread".
    expect(byName(comments, "t1_19rren07905ep")).toMatchObject({
      depth: 10,
      loadMore: {
        kind: "reddit-gql",
        cursor: expect.stringContaining("::10:d1:t1_19rren07905ep"),
        missingCount: 1,
        depth: 11,
        parentId: "t1_19rren07905ep",
      },
    });
    expect(byName(comments, "t1_19rsem32fc2u9").scoreHidden).toBe(true);
    // The level's own continuation: more replies to the same comment.
    expect(rest).toEqual({
      kind: "reddit-gql",
      cursor: expect.stringContaining("::0:ex:,"),
      missingCount: 4,
      depth: 1,
      parentId: "t1_19rqw2u4l886a",
      sort: "CONFIDENCE",
    });
    expect(orphans).toEqual([]);
    expect(buildCommentTree(comments).map((n) => n.comment.dedupKey)).toEqual([
      "t1_19rr0fqpg7ski",
      "t1_19rr1voto9y00",
      "t1_19rsc7qorbm8x",
    ]);
  });

  it("gives every reply of one comment from a crafted d1 cursor", () => {
    const { comments, rest } = mapFixture("PostComments-big-crafted-children", {
      baseDepth: 5,
      baseParentId: "t1_19rr559apbbkx",
    });
    expect(comments.map((c) => [c.dedupKey, c.depth])).toEqual([
      ["t1_19rr8cvos5qap", 5],
      ["t1_19rrvcpg5e3xd", 6],
      ["t1_19rr9v55lzuxx", 5],
      ["t1_19rra6zgjwgv6", 6],
      ["t1_19rr5zdb08z8h", 5],
    ]);
    expect(rest).toBeUndefined();
  });

  it("nests a loaded stub's replies under the comment it belonged to", () => {
    // The focused thread stubs t1_19rr559apbbkx's replies; loading that stub
    // (by its parent) appends them, as useThreadComments does.
    const thread = mapFixture("PostComments-big-focused-context2").comments;
    const focused = byName(thread, "t1_19rr559apbbkx");
    const ref = focused.loadMore;
    if (ref?.kind !== "reddit-gql") throw new Error("no gql stub");
    const loaded = mapFixture("PostComments-big-crafted-children", {
      baseDepth: ref.depth,
      baseParentId: ref.parentId,
    }).comments;
    const tree = buildCommentTree([...thread, ...loaded]);
    const node = tree[0].replies[0].replies[0];
    expect(node.comment.id).toBe(focused.id);
    expect(
      node.replies.map((n) => [
        n.comment.dedupKey,
        n.comment.depth,
        n.replies.map((r) => r.comment.dedupKey),
      ]),
    ).toEqual([
      ["t1_19rr8cvos5qap", 3, ["t1_19rrvcpg5e3xd"]],
      ["t1_19rr9v55lzuxx", 3, ["t1_19rra6zgjwgv6"]],
      ["t1_19rr5zdb08z8h", 3, []],
    ]);
  });
});

describe("mapGqlComments on a focused comment", () => {
  it("normalises negative depths and hangs each stub on its parent", () => {
    const { comments, rest, orphans } = mapFixture(
      "PostComments-big-focused-context2",
    );
    expect(comments.map((c) => [c.dedupKey, c.depth])).toEqual([
      ["t1_19rr2kd0yhzky", 0],
      ["t1_19rr3befuryar", 1],
      ["t1_19rr559apbbkx", 2],
    ]);
    const [grandparent, parent, focused] = comments;
    expect(grandparent.parentId).toBe(rid("comment", "t1_19rr1ri7afy3p"));
    expect(focused.loadMore).toMatchObject({
      cursor: expect.stringContaining("::1:d1:t1_19rr559apbbkx"),
      missingCount: 5,
      depth: 3,
    });
    expect(parent.loadMore).toMatchObject({ missingCount: 3, depth: 2 });
    expect(grandparent.loadMore).toMatchObject({ missingCount: 17, depth: 1 });
    expect(rest).toBeUndefined();
    expect(orphans).toEqual([]);
  });

  it("returns siblings whose parent wasn't asked for as orphans", () => {
    // numParents 0: only the focused comment, its replies' stub and its
    // siblings' stub, which hangs under a parent the response lacks.
    const f = forest("PostComments-big-focused-context2");
    const trees = f.trees.slice(2, 5);
    const { comments, rest, orphans } = mapGqlComments(trees, { postId });
    expect(comments.map((c) => [c.dedupKey, c.depth])).toEqual([
      ["t1_19rr559apbbkx", 0],
    ]);
    expect(rest).toBeUndefined();
    expect(orphans).toEqual([
      {
        kind: "reddit-gql",
        cursor: expect.stringContaining("::0:ex:,"),
        missingCount: 3,
        depth: 0,
        parentId: "t1_19rr3befuryar",
      },
    ]);
  });
});

describe("mapGqlComments on a small thread", () => {
  const { comments, rest } = mapFixture("PostComments-small-contest-crafted");

  it("maps the sticky mod comment, leaving author flair unset as JSON does", () => {
    expect(byName(comments, "t1_pgsdq8f")).toMatchObject({
      distinguished: "moderator",
      isOP: true,
      isStickied: true,
      loadMore: { missingCount: 1, depth: 1, sort: "NEW" },
    });
    expect(byName(comments, "t1_pgsdq8f").flair).toBeUndefined();
  });

  it("keeps a deleted account's comment, author [deleted]", () => {
    const c = byName(comments, "t1_ph6vk4j");
    expect(c.author.username).toBe("[deleted]");
    expect(c.body.markdown).toMatch(
      /^!\[img\]\(zqnz8pv4dwvh1\)\n\n {2}\nHalcyon/,
    );
    expect(c.body.text).toMatch(
      /^!\[img\]\(https:\/\/i\.redd\.it\/zqnz8pv4dwvh1\.jpeg\)\n\n {2}\nHalcyon/,
    );
  });

  it("maps an edit and has no rest when every root came", () => {
    expect(byName(comments, "t1_ph83xe6").editedAt).toEqual(expect.any(Number));
    expect(byName(comments, "t1_pgsqxdx").editedAt).toBeUndefined();
    expect(rest).toBeUndefined();
  });
});

describe("mapGqlComments edge cases", () => {
  const node = (id: string, extra: object = {}) => ({
    __typename: "Comment",
    id,
    authorInfo: { __typename: "Redditor", name: "someone" },
    content: { markdown: "hi", richtextMedia: [] },
    createdAt: "2026-10-28T05:46:24.861000+0000",
    permalink: `/r/pics/comments/abc/slug/${id.slice(3)}/`,
    score: 3,
    ...extra,
  });
  const entry = (
    depth: number,
    parentId: string | null,
    n: any,
    more: GqlCommentTree["more"] = null,
  ): GqlCommentTree => ({ depth, parentId, childCount: 0, node: n, more });

  it("maps nothing to nothing, and never throws on junk", () => {
    expect(mapGqlComments([], { postId })).toEqual({
      comments: [],
      orphans: [],
    });
    expect(
      mapGqlComments([null, { depth: "x" }, {}] as any, { postId }),
    ).toEqual({ comments: [], orphans: [] });
  });

  it("names a deleted comment whose replies didn't come t1_deleted_<i>", () => {
    const { comments } = mapGqlComments(
      [
        entry(0, null, node("t1_a1")),
        entry(0, null, {
          __typename: "DeletedComment",
          removedByCategory: "DELETED",
        }),
      ],
      { postId, postPermalink: "/r/pics/comments/abc/slug/" },
    );
    expect(comments[1]).toMatchObject({
      id: rid("comment", "t1_deleted_1"),
      body: { markdown: "[deleted]", text: "[deleted]" },
      // No real id to link to: the post itself.
      permalinkRoute: { params: { permalink: "/r/pics/comments/abc/slug/" } },
    });
  });

  it("builds a deleted comment's permalink under the post's", () => {
    const trees = [
      entry(0, null, { __typename: "DeletedComment" }),
      entry(1, "t1_gone1", node("t1_b1")),
    ];
    const link = (postPermalink: string) =>
      mapGqlComments(trees, { postId, postPermalink }).comments[0]
        .permalinkRoute.params.permalink;
    expect(link("/r/pics/comments/abc/slug/")).toBe(
      "/r/pics/comments/abc/slug/gone1/",
    );
    expect(link("https://www.reddit.com/r/pics/comments/abc/")).toBe(
      "/r/pics/comments/abc/_/gone1/",
    );
    expect(
      mapGqlComments(trees, { postId }).comments[0].permalinkRoute.params
        .permalink,
    ).toBe("");
  });

  it("says [deleted] for an author's removal and [removed] for anyone else's", () => {
    const gone = (removedByCategory: string | null) =>
      mapGqlComments(
        [
          entry(
            0,
            null,
            node("t1_c1", {
              isRemoved: true,
              content: null,
              authorInfo: null,
              removedByCategory,
            }),
          ),
        ],
        { postId },
      ).comments[0];
    expect(gone(null).body.text).toBe("[deleted]");
    expect(gone("DELETED").body.text).toBe("[deleted]");
    expect(gone("MODERATOR").body).toEqual({
      markdown: "[removed]",
      text: "[removed]",
    });
    expect(gone("ANTI_EVIL_OPS").body.text).toBe("[removed]");
    expect(gone("MODERATOR").author.username).toBe("[deleted]");
  });

  it("maps admins, votes and saves", () => {
    const [c] = mapGqlComments(
      [
        entry(
          0,
          null,
          node("t1_d1", {
            distinguishedAs: "ADMIN",
            voteState: "DOWN",
            isSaved: true,
          }),
        ),
      ],
      { postId },
    ).comments;
    expect(c).toMatchObject({
      distinguished: "admin",
      ext: { distinguished: "admin" },
      userVote: Vote.Down,
      saved: true,
    });
  });

  it("marks a too-deep stub and falls back to the last comment for a missing parent", () => {
    const { comments } = mapGqlComments(
      [
        entry(0, null, node("t1_e1")),
        entry(1, null, node("t1_e2")),
        entry(2, null, null, {
          count: 0,
          cursor: "commenttree:1,::2:d1:t1_e2",
          isTooDeepForCount: true,
        }),
      ],
      { postId, sort: "NEW" },
    );
    expect(comments[1].parentId).toBe(rid("comment", "t1_e1"));
    expect(comments[1].loadMore).toEqual({
      kind: "reddit-gql",
      cursor: "commenttree:1,::2:d1:t1_e2",
      missingCount: 0,
      depth: 2,
      sort: "NEW",
      topLevel: true,
      tooDeep: true,
    });
  });

  it("adds a second stub's count to the first", () => {
    const stub = (count: number, cursor: string) =>
      entry(1, "t1_f1", null, { count, cursor, isTooDeepForCount: false });
    const [c] = mapGqlComments(
      [entry(0, null, node("t1_f1")), stub(2, "first"), stub(3, "second")],
      { postId },
    ).comments;
    expect(c.loadMore).toMatchObject({ cursor: "first", missingCount: 5 });
    expect(c.childCount).toBe(5);
  });
});

describe("resolveCommentMedia", () => {
  const media = [
    { id: "abc123", url: "https://i.redd.it/abc123.png" },
    { id: "giphy|G1", url: "https://external-preview.redd.it/g1.gif?s=x" },
  ];

  it("swaps known media ids for their URLs", () => {
    expect(resolveCommentMedia("look ![img](abc123) here", media)).toBe(
      "look ![img](https://i.redd.it/abc123.png) here",
    );
    expect(resolveCommentMedia("![gif](giphy|G1|downsized)", media)).toBe(
      "![gif](https://external-preview.redd.it/g1.gif?s=x)",
    );
    expect(resolveCommentMedia('![img](abc123 "a caption")', media)).toBe(
      '![img](https://i.redd.it/abc123.png "a caption")',
    );
  });

  it("links a giphy id with no asset to Giphy, and leaves unknown ids", () => {
    expect(resolveCommentMedia("![gif](giphy|ZZ9)", [])).toBe(
      "![gif](https://giphy.com/gifs/ZZ9)",
    );
    expect(resolveCommentMedia("![img](nope)", media)).toBe("![img](nope)");
    expect(resolveCommentMedia("[a link](abc123)", media)).toBe(
      "[a link](abc123)",
    );
    expect(resolveCommentMedia("plain", null)).toBe("plain");
  });
});

describe("mapGqlStandaloneComment", () => {
  it("takes the post and community from the permalink", () => {
    const c = mapGqlStandaloneComment(liveNodes()[0], {
      postTitle: "Scientists of Reddit",
    });
    expect(c).toMatchObject({
      id: rid("comment", "t1_19rr19znbxl5v"),
      postId: rid("post", "t3_1xh2sk9"),
      parentId: undefined,
      depth: 0,
      childCount: 0,
      context: {
        community: { name: "AskReddit", handle: "r/AskReddit" },
        postTitle: "Scientists of Reddit",
      },
    });
    expect(c?.loadMore).toBeUndefined();
  });

  it("names a profile post's community u_<name>", () => {
    const node = {
      ...liveNodes()[0],
      permalink: "/user/spez/comments/zgkubx/a_post/abc1234/",
    };
    const c = mapGqlStandaloneComment(node);
    expect(c?.postId).toBe(rid("post", "t3_zgkubx"));
    expect(c?.context?.community).toMatchObject({
      name: "u_spez",
      handle: "r/u_spez",
    });
    expect(c?.context?.postTitle).toBeUndefined();
  });

  it("maps a removed comment, an AutoModerator sticky and a suspended author", () => {
    const [, removed, , suspended, , automod] = liveNodes();
    expect(mapGqlStandaloneComment(removed)).toMatchObject({
      author: { username: "[deleted]" },
      body: { markdown: "[removed]", text: "[removed]" },
    });
    expect(mapGqlStandaloneComment(suspended)?.author.username).toBe(
      "_MilkySparrow",
    );
    expect(mapGqlStandaloneComment(automod)).toMatchObject({
      distinguished: "moderator",
      isStickied: true,
      context: { community: { name: "pics" } },
    });
  });

  it("keeps a DeletedComment's own id when the post is known", () => {
    const deleted = liveNodes()[2];
    expect(deleted).toEqual({
      __typename: "DeletedComment",
      id: "t1_19rrnkpx62boh",
    });
    // No permalink, so no post to place it in.
    expect(mapGqlStandaloneComment(deleted)).toBeUndefined();
    const parentId = rid("comment", "t1_19rrn93i7m4ys");
    expect(
      mapGqlStandaloneComment(deleted, { postId, parentId }),
    ).toMatchObject({
      id: rid("comment", "t1_19rrnkpx62boh"),
      postId,
      parentId,
      author: { username: "[deleted]" },
      body: { markdown: "[deleted]", text: "[deleted]" },
    });
  });

  it("is undefined for an empty slot or something that isn't a comment", () => {
    expect(mapGqlStandaloneComment(null)).toBeUndefined();
    expect(
      mapGqlStandaloneComment({ __typename: "SubredditPost", id: "t3_x" }),
    ).toBeUndefined();
  });
});
