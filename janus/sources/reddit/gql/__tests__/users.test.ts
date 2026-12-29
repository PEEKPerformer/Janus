import {
  ForbiddenError,
  NetworkError,
  NotAuthenticatedError,
  NotFoundError,
  ParseError,
} from "../../../../core/errors";
import type { Comment, Post } from "../../../../core/model";
import { b64decode, b64encode, parseCursor } from "../../cursor";
import { rid } from "../../mappers/shared";
import { isFinal, isPreflight, isRefused, isUpstream } from "../../routeMarks";
import { __resetGqlRegistryForTests } from "../operations";
import {
  gqlOwnPosts,
  gqlUser,
  gqlUserContent,
  submittedCommentsVariables,
  submittedPostsVariables,
  upvotedVariables,
} from "../reads/users";
import {
  fakeGqlCtx,
  type FakeResponse,
  type FakeRoute,
} from "../testing/fakeCtx";
import { loadGqlFixture } from "../testing/fixtures";
import {
  COMMENT_FRAGMENT_VARIABLES,
  POST_FRAGMENT_VARIABLES,
  POSTS_BY_IDS_VARIABLES,
} from "../vars";

beforeEach(() => __resetGqlRegistryForTests());

const postNodes: any[] = JSON.parse(loadGqlFixture("PostsByIds-profile")).data
  .postsInfoByIds;
const commentNodes: any[] = JSON.parse(loadGqlFixture("LiveCommentsByIds-spez"))
  .data.commentsByIds;
const postTemplate = postNodes.find((n) => n.id === "t3_1uz79k3");
const commentTemplate = commentNodes.find((n) => n.id === "t1_p0rih9t");

/** A copy of a fixture post or comment under another id. */
const synthPost = (id: string) => ({
  ...postTemplate,
  id,
  permalink: `/r/aww/comments/${id.slice(3)}/x/`,
});
const synthComment = (id: string) => ({
  ...commentTemplate,
  id,
  permalink: `/r/aww/comments/abc/x/${id.slice(3)}/`,
});
const fixturePost = (id: string) => postNodes.find((n) => n.id === id) ?? null;
const fixtureComment = (id: string) =>
  commentNodes.find((n) => n.id === id) ?? null;

/**
 * PostsByIds and LiveCommentsByIds as Reddit answers them, one slot per id
 * in order. By default the fixture's node where there is one and null for
 * the rest (removed, or gone).
 */
const postsByIds =
  (node: (id: string) => unknown = fixturePost) =>
  (vars: { ids: string[] }): FakeResponse => ({
    body: { data: { postsInfoByIds: vars.ids.map(node) } },
  });
const commentsByIds =
  (node: (id: string) => unknown = fixtureComment) =>
  (vars: { ids: string[] }): FakeResponse => ({
    body: { data: { commentsByIds: vars.ids.map(node) } },
  });
const anyPost = (id: string) => fixturePost(id) ?? synthPost(id);
const anyComment = (id: string) => fixtureComment(id) ?? synthComment(id);

const keys = (items: { dedupKey: string }[]) => items.map((i) => i.dedupKey);
const day = (d: string) => `${d}T12:00:00.000000+0000`;

/** One synthetic row of a profile list. `unmarked`: a pin Reddit didn't flag. */
interface Item {
  id: string;
  at: string;
  pinned?: boolean;
  unmarked?: boolean;
}

const pageInfo = (endCursor = "") => ({
  endCursor,
  hasNextPage: !!endCursor,
});

/** An SDUI list's elements, as a profile's or saved posts' list sends them. */
function feedElements(items: Item[], endCursor?: string) {
  return {
    edges: items.map((i) => ({
      node: {
        __typename: "CellGroup",
        adPayload: null,
        groupId: i.id,
        id: b64encode(i.id),
        cells: [
          {
            __typename: "MetadataCell",
            authorName: "u/someone",
            createdAt: day(i.at),
            detailsString: "r/aww",
            statusIndicators: i.pinned && !i.unmarked ? ["PINNED"] : [],
          },
          { __typename: "TitleCell", title: `Post ${i.id}` },
        ],
      },
    })),
    pageInfo: pageInfo(endCursor),
  };
}

/** A comment list, as a profile's or saved comments' list sends it. */
function commentEdges(items: Item[], endCursor?: string) {
  return {
    edges: items.map((i) => ({
      node: {
        __typename: "Comment",
        id: i.id,
        createdAt: day(i.at),
        content: { preview: "", richtextMedia: [] },
        postInfo: {
          __typename: "SubredditPost",
          id: "t3_abc",
          title: `On ${i.id} &amp; more`,
        },
        score: 1,
        voteState: "NONE",
      },
    })),
    pageInfo: pageInfo(endCursor),
  };
}

/** A SubmittedPostsFeedSdui page, its cursor base64 of `endId` like Reddit's. */
const feedBody = (items: Item[], endId?: string): FakeResponse => ({
  body: {
    data: {
      profileFeed: {
        __typename: "SDProfileFeed",
        elements: feedElements(items, endId && b64encode(endId)),
      },
    },
  },
});

/** A SubmittedComments page. */
const commentsBody = (items: Item[], endId?: string): FakeResponse => ({
  body: {
    data: {
      redditorInfoByName: {
        __typename: "Redditor",
        comments: commentEdges(items, endId && b64encode(endId)),
      },
    },
  },
});

/**
 * A list over `items` (newest first) served `size` at a time and resumed by
 * `after` the way Reddit resumes it. Pins come first on page 1 only.
 */
function paged(
  body: (items: Item[], endId?: string) => FakeResponse,
  items: Item[],
  size = 3,
): FakeRoute {
  const pins = items.filter((i) => i.pinned);
  const rest = items.filter((i) => !i.pinned);
  return (vars: { after?: string }) => {
    const after = vars.after ? b64decode(vars.after) : undefined;
    const start = after ? rest.findIndex((i) => i.id === after) + 1 : 0;
    const page = rest.slice(start, start + size);
    const more = start + size < rest.length;
    return body(
      [...(after ? [] : pins), ...page],
      more ? page[page.length - 1].id : undefined,
    );
  };
}

/** Every page of a profile tab, following its cursors to the end. */
async function walk(
  ctx: ReturnType<typeof fakeGqlCtx>,
  kind: "overview" | "posts" | "comments" | "saved",
  name = "someone",
): Promise<{ pages: (Post | Comment)[][]; cursors: string[] }> {
  const pages: (Post | Comment)[][] = [];
  const cursors: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await gqlUserContent(ctx, name, kind, {
      cursor: parseCursor(cursor),
    });
    pages.push(page.items);
    cursor = page.nextCursor as string | undefined;
    if (cursor) cursors.push(cursor);
  } while (cursor && pages.length < 20);
  return { pages, cursors };
}

describe("variables", () => {
  it("sends the posts list's window as time", () => {
    expect(submittedPostsVariables("spez")).toEqual({
      username: "spez",
      sort: "NEW",
    });
    // The request behind SubmittedPostsFeedSdui-gallowboob-top-year.
    expect(
      submittedPostsVariables("GallowBoob", { sort: "top", time: "year" }),
    ).toEqual({ username: "GallowBoob", sort: "TOP", time: "YEAR" });
    // Only the sorts that take a window send one.
    expect(
      submittedPostsVariables("GallowBoob", {
        sort: "new",
        time: "year",
        after: "dDNfemdrdWJ4",
      }),
    ).toEqual({ username: "GallowBoob", sort: "NEW", after: "dDNfemdrdWJ4" });
  });

  it("sends the comments list's window as range, never time", () => {
    expect(submittedCommentsVariables("spez")).toEqual({
      name: "spez",
      sort: "NEW",
      pageSize: 25,
    });
    // The request behind SubmittedComments-spez-top-all-after, page size
    // aside.
    const top = submittedCommentsVariables("spez", {
      sort: "top",
      time: "all",
      limit: 10,
      after: "dDFfb3BtYjN2aw==",
    });
    expect(top).toEqual({
      name: "spez",
      sort: "TOP",
      range: "ALL",
      pageSize: 25,
      after: "dDFfb3BtYjN2aw==",
    });
    expect(top).not.toHaveProperty("time");
    expect(submittedCommentsVariables("spez", { limit: 80 }).pageSize).toBe(50);
    expect(submittedCommentsVariables("spez", { limit: 40 }).pageSize).toBe(40);
  });

  it("sends upvoted the post flags and 25 a page", () => {
    expect(upvotedVariables()).toEqual({
      ...POST_FRAGMENT_VARIABLES,
      pageSize: 25,
    });
    expect(upvotedVariables("abc")).toEqual({
      ...POST_FRAGMENT_VARIABLES,
      pageSize: 25,
      after: "abc",
    });
  });
});

describe("gqlUser", () => {
  it("maps the profile and keeps it for the tabs", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        UserProfile: "UserProfile-spez",
        SubmittedPostsFeedSdui: feedBody([]),
      },
    });
    const user = await gqlUser(ctx, "spez");
    expect(user).toMatchObject({ username: "spez", dedupKey: "t2_1w72" });
    // The empty tab's explanation reads the same profile, not a second one.
    await expect(
      gqlUserContent(ctx, "spez", "posts", {}),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(ctx.calls.map((c) => c.op)).toEqual([
      "UserProfile",
      "SubmittedPostsFeedSdui",
    ]);
  });

  it("stubs a suspended user, and doesn't find a deleted or missing one", async () => {
    const user = (file: string, name: string) =>
      gqlUser(fakeGqlCtx({ responses: { UserProfile: file } }), name);
    expect(await user("UserProfile-suspended", "deepfakes")).toMatchObject({
      username: "deepfakes",
      createdAt: 0,
    });
    await expect(user("UserProfile-deleted", "violentacrez")).rejects.toThrow(
      "User not found.",
    );
    await expect(
      user("UserProfile-nonexistent", "zq9x7k_no_such_user_janus"),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("posts tab", () => {
  const ctxFor = (feed: FakeRoute, extra = {}) =>
    fakeGqlCtx({
      responses: {
        SubmittedPostsFeedSdui: feed,
        PostsByIds: postsByIds(),
        ...extra,
      },
    });

  it("lists then hydrates, skipping ids PostsByIds doesn't return", async () => {
    const ctx = ctxFor("SubmittedPostsFeedSdui-gallowboob-new");
    const page = await gqlUserContent(ctx, "GallowBoob", "posts", {});
    expect(ctx.calls).toEqual([
      {
        op: "SubmittedPostsFeedSdui",
        vars: { username: "GallowBoob", sort: "NEW" },
      },
      {
        op: "PostsByIds",
        vars: {
          ...POSTS_BY_IDS_VARIABLES,
          ids: [
            "t3_fgghrs",
            "t3_1uz79k3",
            "t3_1rzd8im",
            "t3_1eigbzg",
            "t3_16saieb",
            "t3_zgkubx",
          ],
        },
      },
    ]);
    // The trim's other ids have no PostsByIds node: dropped, not fetched again.
    expect(keys(page.items)).toEqual(["t3_fgghrs", "t3_1uz79k3", "t3_1eigbzg"]);
    // The endCursor decoded: a plain fullname JSON can continue.
    expect(page.nextCursor).toBe("t3_zgkubx");
    // The pin leads, as Reddit lists it. PostsByIds calls it stickied, which
    // JSON (pinned, not stickied) may not.
    expect((page.items[0] as Post).isStickied).toBe(true);
    expect(ctx.remembered.map((p) => p.dedupKey)).toEqual(keys(page.items));
  });

  it("resumes from a fullname, either route's", async () => {
    const ctx = ctxFor("SubmittedPostsFeedSdui-gallowboob-new-page2");
    const page = await gqlUserContent(ctx, "GallowBoob", "posts", {
      cursor: parseCursor("t3_zgkubx"),
    });
    expect(ctx.calls[0].vars).toEqual({
      username: "GallowBoob",
      sort: "NEW",
      after: "dDNfemdrdWJ4",
    });
    expect(keys(page.items)).toEqual(["t3_qknx7b"]);
    expect(page.nextCursor).toBe("t3_ne2s62");
  });

  it("ends where Reddit's list ends, profile posts in u_<name>", async () => {
    const ctx = ctxFor("SubmittedPostsFeedSdui-spez-new");
    const page = await gqlUserContent(ctx, "spez", "posts", {});
    expect(keys(page.items)).toEqual([
      "t3_1vgbkge",
      "t3_1tvsa59",
      "t3_1t4nr7v",
    ]);
    expect(page.nextCursor).toBeUndefined();
    expect((page.items[0] as Post).community).toMatchObject({
      name: "u_spez",
      handle: "r/u_spez",
    });
  });

  it("keeps the pin first even outside a top list's window", async () => {
    const ctx = ctxFor("SubmittedPostsFeedSdui-gallowboob-top-year");
    const page = await gqlUserContent(ctx, "GallowBoob", "posts", {});
    // A 2020 pin on a top-of-the-year list; the two 2025 posts have no
    // PostsByIds node in the fixture.
    expect(keys(page.items)).toEqual(["t3_fgghrs", "t3_1uz79k3"]);
    expect(page.nextCursor).toBeUndefined();
  });

  it("resumes a g: cursor as is, and refuses other kinds before sending", async () => {
    const ctx = ctxFor(feedBody([]));
    await gqlUserContent(ctx, "x", "posts", { cursor: parseCursor("g:abc") });
    expect(ctx.calls[0].vars.after).toBe("abc");
    for (const c of ["t1_opmb3vk", "w:/user/x/submitted/", "gqo:{}", "p:x"]) {
      const e = await gqlUserContent(ctx, "x", "posts", {
        cursor: parseCursor(c),
      }).catch((err) => err);
      expect([c, e instanceof ParseError, isPreflight(e)]).toEqual([
        c,
        true,
        true,
      ]);
    }
    expect(ctx.calls).toHaveLength(1);
  });

  it("reads past a page of unavailable posts, up to 5 pages", async () => {
    const items: Item[] = Array.from({ length: 12 }, (_, i) => ({
      id: `t3_p${i}`,
      at: `2026-01-${String(20 - i).padStart(2, "0")}`,
    }));
    const ctx = fakeGqlCtx({
      responses: {
        SubmittedPostsFeedSdui: paged(feedBody, items, 2),
        // Only the fifth page's posts are still up.
        PostsByIds: postsByIds((id) =>
          id === "t3_p8" || id === "t3_p9" ? synthPost(id) : null,
        ),
      },
    });
    const page = await gqlUserContent(ctx, "someone", "posts", {});
    expect(keys(page.items)).toEqual(["t3_p8", "t3_p9"]);
    expect(page.nextCursor).toBe("t3_p9");
    expect(ctx.calls.filter((c) => c.op === "PostsByIds")).toHaveLength(5);

    // Nothing in 5 pages: the list is called ended, not handed back empty
    // with a cursor.
    const none = fakeGqlCtx({
      responses: {
        SubmittedPostsFeedSdui: paged(feedBody, items, 2),
        PostsByIds: postsByIds(),
      },
    });
    expect(await gqlUserContent(none, "someone", "posts", {})).toEqual({
      items: [],
    });
    expect(none.calls.map((c) => c.op)).toEqual(
      Array(5).fill(["SubmittedPostsFeedSdui", "PostsByIds"]).flat(),
    );
  });

  it("says a hidden history is hidden, a final answer", async () => {
    const ctx = ctxFor(feedBody([]), { UserProfile: "UserProfile-spez" });
    const e = await gqlUserContent(ctx, "spez", "posts", {}).catch((x) => x);
    expect(e).toBeInstanceOf(ForbiddenError);
    expect(e.message).toBe("This profile hides its history.");
    expect(isFinal(e)).toBe(true);
    expect(ctx.calls.map((c) => c.op)).toEqual([
      "SubmittedPostsFeedSdui",
      "UserProfile",
    ]);
  });

  it("leaves an empty history alone when the profile doesn't hide it", async () => {
    const ctx = ctxFor(feedBody([]), { UserProfile: "UserProfile-noprofile" });
    expect(await gqlUserContent(ctx, "Unidan", "posts", {})).toEqual({
      items: [],
    });
    // A later page that comes back empty is just the end.
    const later = ctxFor(feedBody([]));
    expect(
      await gqlUserContent(later, "spez", "posts", {
        cursor: parseCursor("t3_zgkubx"),
      }),
    ).toEqual({ items: [] });
    expect(later.calls.map((c) => c.op)).toEqual(["SubmittedPostsFeedSdui"]);
  });

  it("doesn't find a user who doesn't exist", async () => {
    const ctx = ctxFor("SubmittedPostsFeedSdui-nonexistent");
    const e = await gqlUserContent(
      ctx,
      "zq9x7k_no_such_user_janus",
      "posts",
      {},
    ).catch((x) => x);
    expect(e).toBeInstanceOf(NotFoundError);
    expect(e.message).toBe("User not found.");
    expect(isFinal(e)).toBe(false);
  });

  it("builds partial posts from the cells when PostsByIds is retired", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        SubmittedPostsFeedSdui: "SubmittedPostsFeedSdui-gallowboob-new",
      },
      usable: { PostsByIds: false },
    });
    const page = await gqlUserContent(ctx, "GallowBoob", "posts", {});
    expect(page.items).toHaveLength(6);
    expect(page.items[0]).toMatchObject({
      dedupKey: "t3_fgghrs",
      isStickied: true,
      community: { name: "u_GallowBoob" },
      author: { username: "GallowBoob" },
      ext: { partial: true },
    });
    expect((page.items[1] as Post).community.name).toBe("aww");
    expect(page.nextCursor).toBe("t3_zgkubx");
    expect(ctx.events).toContainEqual({
      kind: "op",
      op: "PostsByIds",
      outcome: "partial_data",
      code: "cells",
    });
    expect(ctx.remembered).toHaveLength(6);
  });
});

describe("comments tab", () => {
  const ctxFor = (list: FakeRoute, extra = {}) =>
    fakeGqlCtx({
      responses: {
        SubmittedComments: list,
        LiveCommentsByIds: commentsByIds(),
        ...extra,
      },
    });

  it("hydrates the previews, keeping the list's post titles", async () => {
    const ctx = ctxFor("SubmittedComments-spez-new");
    const page = await gqlUserContent(ctx, "spez", "comments", {});
    const ids = [
      "t1_p1wosm9",
      "t1_p0rih9t",
      "t1_orucdtm",
      "t1_opq3e1a",
      "t1_opmb3vk",
    ];
    expect(ctx.calls).toEqual([
      {
        op: "SubmittedComments",
        vars: { name: "spez", sort: "NEW", pageSize: 25 },
      },
      {
        op: "LiveCommentsByIds",
        vars: { ...COMMENT_FRAGMENT_VARIABLES, ids },
      },
    ]);
    // The last edge has no LiveCommentsByIds node: skipped.
    expect(keys(page.items)).toEqual(ids.slice(0, 4));
    expect(page.nextCursor).toBe("t1_opmb3vk");
    const [onProfile, inSub] = page.items as Comment[];
    // The community comes from the permalink: a profile post's is u_<name>.
    expect(onProfile).toMatchObject({
      postId: rid("post", "t3_1vgbkge"),
      author: { username: "spez" },
      distinguished: "admin",
      context: {
        community: { name: "u_spez", handle: "r/u_spez" },
        postTitle: "Modernizing Reddit’s infrastructure with you",
      },
      permalinkRoute: {
        params: {
          permalink:
            "/user/spez/comments/1vgbkge/modernizing_reddits_infrastructure_with_you/p1wosm9/",
        },
      },
    });
    expect(inSub.context).toMatchObject({
      community: { name: "RDDT" },
      postTitle: "Reddit Announces Q2’26 Earnings (plus AMA!)",
    });
  });

  it("resumes from a fullname with the page size it's asked for", async () => {
    const ctx = ctxFor("SubmittedComments-spez-top-all-after");
    const page = await gqlUserContent(ctx, "spez", "comments", {
      cursor: parseCursor("t1_opmb3vk"),
      limit: 40,
    });
    expect(ctx.calls[0].vars).toEqual({
      name: "spez",
      sort: "NEW",
      pageSize: 40,
      after: "dDFfb3BtYjN2aw==",
    });
    expect(keys(page.items)).toEqual([
      "t1_o3t5yi2",
      "t1_d2hjg9c",
      "t1_c0b1qss",
      "t1_dyg5nt5",
    ]);
    // A comment on a deleted post keeps the post's title from the list.
    expect((page.items[3] as Comment).context?.postTitle).toBe(
      "Can't get rid of frozen account's comment in modqueue. No response from admins for 2 weeks. What the heck",
    );
    expect(page.nextCursor).toBe("t1_nmxppi3");
  });

  it("decodes the post title as JSON's link_title is", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        SubmittedComments: commentsBody([{ id: "t1_c1", at: "2026-01-01" }]),
        LiveCommentsByIds: commentsByIds(anyComment),
      },
    });
    const page = await gqlUserContent(ctx, "someone", "comments", {});
    expect((page.items[0] as Comment).context?.postTitle).toBe(
      "On t1_c1 & more",
    );
  });

  it("doesn't find a missing, suspended or deleted user", async () => {
    for (const list of [
      "SubmittedComments-nonexistent",
      {
        body: {
          data: { redditorInfoByName: { __typename: "UnavailableRedditor" } },
        },
      },
      {
        body: {
          data: { redditorInfoByName: { __typename: "DeletedRedditor" } },
        },
      },
    ] as FakeRoute[]) {
      const e = await gqlUserContent(ctxFor(list), "x", "comments", {}).catch(
        (x) => x,
      );
      expect(e).toBeInstanceOf(NotFoundError);
      expect(e.message).toBe("User not found.");
    }
  });

  it("refuses a post cursor, and says a hidden history is hidden", async () => {
    const ctx = ctxFor(commentsBody([]), { UserProfile: "UserProfile-spez" });
    const wrong = await gqlUserContent(ctx, "spez", "comments", {
      cursor: parseCursor("t3_zgkubx"),
    }).catch((x) => x);
    expect(isPreflight(wrong)).toBe(true);
    const hidden = await gqlUserContent(ctx, "spez", "comments", {}).catch(
      (x) => x,
    );
    expect(hidden).toBeInstanceOf(ForbiddenError);
    expect(isFinal(hidden)).toBe(true);
  });
});

describe("overview", () => {
  const overviewCtx = (posts: FakeRoute, comments: FakeRoute) =>
    fakeGqlCtx({
      responses: {
        SubmittedPostsFeedSdui: posts,
        SubmittedComments: comments,
        PostsByIds: postsByIds(anyPost),
        LiveCommentsByIds: commentsByIds(anyComment),
      },
    });

  it("merges a page of each list by date, pins first", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        SubmittedPostsFeedSdui: "SubmittedPostsFeedSdui-gallowboob-new",
        SubmittedComments: "SubmittedComments-spez-new",
        PostsByIds: postsByIds(),
        LiveCommentsByIds: commentsByIds(),
      },
    });
    const page = await gqlUserContent(ctx, "someone", "overview", {});
    // The comments list's oldest row (June 4) is the frontier: only posts
    // from after it are shown, the rest wait for the next page.
    expect(keys(page.items)).toEqual([
      "t3_fgghrs",
      "t1_p1wosm9",
      "t1_p0rih9t",
      "t3_1uz79k3",
      "t1_orucdtm",
      "t1_opq3e1a",
    ]);
    expect(page.nextCursor).toBe('gqo:{"p":"t3_1uz79k3","c":"t1_opmb3vk"}');
    // One page of each list, then one hydration of each, for the rows shown.
    expect(ctx.calls.map((c) => [c.op, c.vars.ids])).toEqual([
      ["SubmittedPostsFeedSdui", undefined],
      ["SubmittedComments", undefined],
      ["PostsByIds", ["t3_fgghrs", "t3_1uz79k3"]],
      [
        "LiveCommentsByIds",
        ["t1_p1wosm9", "t1_p0rih9t", "t1_orucdtm", "t1_opq3e1a", "t1_opmb3vk"],
      ],
    ]);
  });

  it("pages through both lists in date order, each row once", async () => {
    const posts: Item[] = [
      { id: "t3_pin", at: "2020-03-10", pinned: true },
      { id: "t3_p1", at: "2026-08-10" },
      { id: "t3_p2", at: "2026-08-01" },
      { id: "t3_p3", at: "2026-07-01" },
      { id: "t3_p4", at: "2026-01-01" },
      { id: "t3_p5", at: "2025-06-01" },
      { id: "t3_p6", at: "2024-01-01" },
    ];
    const comments: Item[] = [
      { id: "t1_c1", at: "2026-08-09" },
      { id: "t1_c2", at: "2026-08-08" },
      { id: "t1_c3", at: "2026-08-07" },
      { id: "t1_c4", at: "2026-07-20" },
      { id: "t1_c5", at: "2026-06-01" },
      { id: "t1_c6", at: "2025-12-01" },
      { id: "t1_c7", at: "2025-01-01" },
      { id: "t1_c8", at: "2023-01-01" },
    ];
    const ctx = overviewCtx(
      paged(feedBody, posts),
      paged(commentsBody, comments),
    );
    const { pages, cursors } = await walk(ctx, "overview");
    expect(pages.map(keys)).toEqual([
      ["t3_pin", "t3_p1", "t1_c1", "t1_c2", "t1_c3"],
      ["t3_p2", "t1_c4", "t3_p3", "t1_c5", "t3_p4"],
      ["t1_c6", "t3_p5", "t1_c7", "t3_p6", "t1_c8"],
    ]);
    expect(cursors).toEqual([
      'gqo:{"p":"t3_p1","c":"t1_c3"}',
      'gqo:{"p":"t3_p4","c":"t1_c5"}',
    ]);
    // Each list resumes after the last row it showed.
    const afters = (op: string) =>
      ctx.calls
        .filter((c) => c.op === op)
        .map((c) => (c.vars.after ? b64decode(c.vars.after) : undefined));
    expect(afters("SubmittedPostsFeedSdui")).toEqual([
      undefined,
      "t3_p1",
      "t3_p4",
    ]);
    expect(afters("SubmittedComments")).toEqual([undefined, "t1_c3", "t1_c5"]);
  });

  it("leaves pins out of the frontier, flagged or not", async () => {
    for (const unmarked of [false, true]) {
      const ctx = overviewCtx(
        paged(feedBody, [
          { id: "t3_pin", at: "2020-03-10", pinned: true, unmarked },
          { id: "t3_p1", at: "2026-08-10" },
          { id: "t3_p2", at: "2026-08-01" },
          { id: "t3_p3", at: "2026-07-01" },
          { id: "t3_p4", at: "2026-01-01" },
        ]),
        paged(commentsBody, [
          { id: "t1_c1", at: "2026-08-09" },
          { id: "t1_c2", at: "2022-01-01" },
        ]),
      );
      // Were the 2020 pin the posts list's oldest, the 2022 comment would
      // show before the 2026 post on the next page.
      const { pages } = await walk(ctx, "overview");
      expect(pages.map(keys)).toEqual([
        ["t3_pin", "t3_p1", "t1_c1", "t3_p2", "t3_p3"],
        ["t3_p4", "t1_c2"],
      ]);
    }
  });

  it("shows the pins once when a later page reads the posts' first page again", async () => {
    const ctx = overviewCtx(
      paged(feedBody, [
        { id: "t3_pin", at: "2020-03-10", pinned: true },
        { id: "t3_p1", at: "2024-01-01" },
        { id: "t3_p2", at: "2023-01-01" },
        { id: "t3_p3", at: "2022-01-01" },
        { id: "t3_p4", at: "2021-01-01" },
      ]),
      paged(
        commentsBody,
        ["c1", "c2", "c3", "c4", "c5", "c6"].map((c, i) => ({
          id: `t1_${c}`,
          at: `2026-0${9 - i}-01`,
        })),
      ),
    );
    const { pages, cursors } = await walk(ctx, "overview");
    expect(pages.map(keys)).toEqual([
      ["t3_pin", "t1_c1", "t1_c2", "t1_c3"],
      ["t1_c4", "t1_c5", "t1_c6", "t3_p1", "t3_p2", "t3_p3"],
      ["t3_p4"],
    ]);
    // No post was shown on page 1, so the posts list starts over.
    expect(cursors[0]).toBe('gqo:{"p":"","c":"t1_c3"}');
  });

  it("fills a comment's community icon from a post on the page", async () => {
    const ctx = overviewCtx(
      feedBody([{ id: "t3_p1", at: "2026-08-10" }]),
      commentsBody([{ id: "t1_c1", at: "2026-08-09" }]),
    );
    const page = await gqlUserContent(ctx, "someone", "overview", {});
    const [post, comment] = page.items as [Post, Comment];
    expect(post.community.icon).toBeTruthy();
    expect(comment.context?.community.icon).toBe(post.community.icon);
    expect(page.nextCursor).toBeUndefined();
  });

  it("reads past rows that are all gone", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        SubmittedPostsFeedSdui: paged(
          feedBody,
          [
            { id: "t3_p1", at: "2026-08-10" },
            { id: "t3_p2", at: "2026-08-01" },
          ],
          1,
        ),
        SubmittedComments: commentsBody([]),
        // The newest post is gone.
        PostsByIds: postsByIds((id) => (id === "t3_p1" ? null : anyPost(id))),
        LiveCommentsByIds: commentsByIds(anyComment),
      },
    });
    const page = await gqlUserContent(ctx, "someone", "overview", {});
    expect(keys(page.items)).toEqual(["t3_p2"]);
    expect(page.nextCursor).toBeUndefined();
  });

  it("refuses any cursor but its own, or a broken one", async () => {
    const ctx = overviewCtx(feedBody([]), commentsBody([]));
    for (const c of [
      "t3_zgkubx",
      "g:abc",
      "gqs:c:",
      "gqo:not json",
      'gqo:{"p":"t1_x","c":""}',
    ]) {
      const e = await gqlUserContent(ctx, "x", "overview", {
        cursor: parseCursor(c),
      }).catch((x) => x);
      expect([c, isPreflight(e)]).toEqual([c, true]);
    }
    expect(ctx.calls).toHaveLength(0);
  });

  it("doesn't find a user who doesn't exist, and explains an empty first page", async () => {
    const missing = overviewCtx(
      "SubmittedPostsFeedSdui-nonexistent",
      "SubmittedComments-nonexistent",
    );
    await expect(
      gqlUserContent(missing, "zq9x7k_no_such_user_janus", "overview", {}),
    ).rejects.toThrow("User not found.");
    const hidden = fakeGqlCtx({
      responses: {
        SubmittedPostsFeedSdui: feedBody([]),
        SubmittedComments: commentsBody([]),
        UserProfile: "UserProfile-spez",
      },
    });
    await expect(
      gqlUserContent(hidden, "spez", "overview", {}),
    ).rejects.toThrow("This profile hides its history.");
  });
});

describe("saved", () => {
  const rows = (ids: string[]) => ids.map((id) => ({ id, at: "2026-01-01" }));
  /** A saved list page; its cursor is opaque (the format is unverified). */
  const savedFeed = (ids: string[], endCursor?: string): FakeResponse => ({
    body: {
      data: { savedV3: { elements: feedElements(rows(ids), endCursor) } },
    },
  });
  const savedComments = (ids: string[], endCursor?: string): FakeResponse => ({
    body: {
      data: {
        identity: { savedComments: commentEdges(rows(ids), endCursor) },
      },
    },
  });

  it("runs saved posts, then saved comments", async () => {
    const ctx = fakeGqlCtx({
      account: "me",
      responses: {
        SavedPostsFeedSdui: (_vars, n) =>
          n === 0
            ? savedFeed(["t3_fgghrs", "t3_1uz79k3"], b64encode("t3_1uz79k3"))
            : savedFeed(["t3_qknx7b"]),
        SavedComments: (_vars, n) =>
          n === 0
            ? savedComments(["t1_p1wosm9"], "opaque:1")
            : savedComments(["t1_c0b1qss"]),
        PostsByIds: postsByIds(),
        LiveCommentsByIds: commentsByIds(),
      },
    });
    const { pages, cursors } = await walk(ctx, "saved", "ME");
    expect(pages.map(keys)).toEqual([
      ["t3_fgghrs", "t3_1uz79k3"],
      ["t3_qknx7b"],
      ["t1_p1wosm9"],
      ["t1_c0b1qss"],
    ]);
    expect(cursors).toEqual([
      `gqs:p:${b64encode("t3_1uz79k3")}`,
      "gqs:c:",
      "gqs:c:opaque:1",
    ]);
    expect(
      ctx.calls
        .filter(
          (c) => c.op === "SavedPostsFeedSdui" || c.op === "SavedComments",
        )
        .map((c) => [c.op, c.vars]),
    ).toEqual([
      ["SavedPostsFeedSdui", {}],
      ["SavedPostsFeedSdui", { after: b64encode("t3_1uz79k3") }],
      ["SavedComments", {}],
      ["SavedComments", { after: "opaque:1" }],
    ]);
  });

  it("goes straight to the comments when there are no saved posts", async () => {
    const ctx = fakeGqlCtx({
      account: "me",
      responses: {
        SavedPostsFeedSdui: savedFeed([]),
        SavedComments: savedComments(["t1_p1wosm9"]),
        PostsByIds: postsByIds(),
        LiveCommentsByIds: commentsByIds(),
      },
    });
    const page = await gqlUserContent(ctx, "me", "saved", {});
    expect(keys(page.items)).toEqual(["t1_p1wosm9"]);
    expect(page.nextCursor).toBeUndefined();
  });

  it("needs a signed-in account, and sends nothing without one", async () => {
    const ctx = fakeGqlCtx({
      responses: { SavedPostsFeedSdui: savedFeed(["t3_fgghrs"]) },
    });
    const e = await gqlUserContent(ctx, "Guest", "saved", {}).catch((x) => x);
    expect(e).toBeInstanceOf(NotAuthenticatedError);
    expect(isPreflight(e)).toBe(true);
    expect(ctx.calls).toHaveLength(0);
  });

  it("is only ever the account's own", async () => {
    const ctx = fakeGqlCtx({
      account: "me",
      responses: { SavedPostsFeedSdui: savedFeed(["t3_fgghrs"]) },
    });
    const e = await gqlUserContent(ctx, "spez", "saved", {}).catch((x) => x);
    expect(e).toBeInstanceOf(ForbiddenError);
    expect(isFinal(e)).toBe(true);
    expect(ctx.calls).toHaveLength(0);
  });

  it("takes Reddit's 'no identity' for a session that's gone", async () => {
    const ctx = fakeGqlCtx({
      account: "me",
      responses: { SavedComments: "SavedComments-guest" },
    });
    const e = await gqlUserContent(ctx, "me", "saved", {
      cursor: parseCursor("gqs:c:"),
    }).catch((x) => x);
    expect(e).toBeInstanceOf(NotAuthenticatedError);
    expect(isRefused(e)).toBe(true);
  });

  it("falls back to the backup document, whose guest answer is a backend failure", async () => {
    const ctx = fakeGqlCtx({
      account: "me",
      responses: {
        SavedPostsFeedSduiAmqx: "SavedPostsFeedSdui-guest-amqxhash",
      },
      usable: { SavedPostsFeedSdui: false },
    });
    const e = await gqlUserContent(ctx, "me", "saved", {}).catch((x) => x);
    expect(e).toBeInstanceOf(NetworkError);
    expect(isUpstream(e)).toBe(true);
    expect(ctx.events).toContainEqual({
      kind: "op",
      op: "SavedPostsFeedSdui",
      outcome: "backup_used",
      code: "SavedPostsFeedSduiAmqx",
    });
  });

  it("refuses another list's cursor", async () => {
    const ctx = fakeGqlCtx({ account: "me", responses: {} });
    for (const c of ["t3_x", "gqo:{}", "gqs:x:y", "g:abc"]) {
      const e = await gqlUserContent(ctx, "me", "saved", {
        cursor: parseCursor(c),
      }).catch((x) => x);
      expect([c, isPreflight(e)]).toEqual([c, true]);
    }
  });
});

describe("gqlOwnPosts", () => {
  const upvoted = (nodes: unknown[], end?: string): FakeResponse => ({
    body: {
      data: {
        identity: {
          upvotedPosts: {
            edges: nodes.map((node) => ({ node })),
            pageInfo: { endCursor: end ?? "", hasNextPage: !!end },
          },
        },
      },
    },
  });
  const node = (id: string) => postNodes.find((n) => n.id === id);

  it("reads whole posts with a g: cursor, never a JSON one", async () => {
    const ad = { ...node("t3_1t4nr7v"), callToAction: "Shop Now" };
    const ctx = fakeGqlCtx({
      account: "me",
      responses: {
        UpvotedPosts: (_vars, n) =>
          n === 0
            ? upvoted([node("t3_1uz79k3"), ad, null], "dDNfcWtueDdi")
            : upvoted([node("t3_qknx7b")]),
      },
    });
    const first = await gqlOwnPosts(ctx, "upvoted", {});
    expect(keys(first.items)).toEqual(["t3_1uz79k3"]);
    // It decodes to a fullname, but the list's cursor format is unverified.
    expect(first.nextCursor).toBe("g:dDNfcWtueDdi");
    const second = await gqlOwnPosts(ctx, "upvoted", {
      cursor: parseCursor(first.nextCursor),
    });
    expect(keys(second.items)).toEqual(["t3_qknx7b"]);
    expect(second.nextCursor).toBeUndefined();
    expect(ctx.calls.map((c) => c.vars)).toEqual([
      { ...POST_FRAGMENT_VARIABLES, pageSize: 25 },
      { ...POST_FRAGMENT_VARIABLES, pageSize: 25, after: "dDNfcWtueDdi" },
    ]);
    expect(keys(ctx.remembered)).toEqual(["t3_1uz79k3", "t3_qknx7b"]);
    await expect(
      gqlOwnPosts(ctx, "upvoted", { cursor: parseCursor("t3_qknx7b") }),
    ).rejects.toBeInstanceOf(ParseError);
  });

  it.each([
    ["downvoted", "DownvotedPosts", "downvotedPosts"],
    ["hidden", "HiddenPosts", "hiddenPosts"],
  ] as const)("reads %s with %s", async (which, op, field) => {
    const list = (edges: unknown[], end?: string): FakeResponse => ({
      body: {
        data: {
          identity: {
            [field]: {
              edges,
              pageInfo: { endCursor: end ?? "", hasNextPage: !!end },
            },
          },
        },
      },
    });
    const ctx = fakeGqlCtx({
      account: "me",
      responses: { [op]: list([{ node: node("t3_qknx7b") }], "c1") },
    });
    const page = await gqlOwnPosts(ctx, which, {});
    expect(keys(page.items)).toEqual(["t3_qknx7b"]);
    expect(page.nextCursor).toBe("g:c1");
    expect(ctx.calls).toEqual([
      { op, vars: { ...POST_FRAGMENT_VARIABLES, pageSize: 25 } },
    ]);
    // Another list's answer isn't this one's: never an empty list.
    const wrong = fakeGqlCtx({
      account: "me",
      responses: { [op]: { body: { data: { identity: {} } } } },
    });
    const e = await gqlOwnPosts(wrong, which, {}).catch((x) => x);
    expect(e).toMatchObject({ name: "GqlSchemaError", op });
  });

  it("reads past a page of unavailable posts", async () => {
    const ctx = fakeGqlCtx({
      account: "me",
      responses: {
        UpvotedPosts: (_vars, n) =>
          n === 0 ? upvoted([null], "c1") : upvoted([node("t3_qknx7b")], "c2"),
      },
    });
    const page = await gqlOwnPosts(ctx, "upvoted", {});
    expect(keys(page.items)).toEqual(["t3_qknx7b"]);
    expect(page.nextCursor).toBe("g:c2");
  });

  it("is signed-in only: preflight for a guest, refused on a null identity", async () => {
    const guest = fakeGqlCtx({
      responses: { UpvotedPosts: "UpvotedPosts-guest" },
    });
    const pre = await gqlOwnPosts(guest, "upvoted", {}).catch((x) => x);
    expect(pre).toBeInstanceOf(NotAuthenticatedError);
    expect(isPreflight(pre)).toBe(true);
    expect(guest.calls).toHaveLength(0);

    const stale = fakeGqlCtx({
      account: "me",
      responses: { UpvotedPosts: "UpvotedPosts-guest" },
    });
    const e = await gqlOwnPosts(stale, "upvoted", {}).catch((x) => x);
    expect(e).toBeInstanceOf(NotAuthenticatedError);
    expect(isRefused(e)).toBe(true);
  });

  it("uses the backup document with the same variables", async () => {
    const ctx = fakeGqlCtx({
      account: "me",
      responses: { UpvotedPostsAmqx: "UpvotedPosts-guest-amqxhash" },
      usable: { UpvotedPosts: false },
    });
    await expect(gqlOwnPosts(ctx, "upvoted", {})).rejects.toBeInstanceOf(
      NotAuthenticatedError,
    );
    expect(ctx.calls).toEqual([
      {
        op: "UpvotedPostsAmqx",
        vars: { ...POST_FRAGMENT_VARIABLES, pageSize: 25 },
      },
    ]);
    expect(ctx.events).toContainEqual({
      kind: "op",
      op: "UpvotedPosts",
      outcome: "backup_used",
      code: "UpvotedPostsAmqx",
    });
  });
});
