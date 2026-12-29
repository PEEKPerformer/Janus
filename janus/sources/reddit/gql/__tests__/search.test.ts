import { NetworkError, ParseError } from "../../../../core/errors";
import { parseCursor } from "../../cursor";
import { isFinal, isPreflight, isUpstream } from "../../routeMarks";
import { GqlSchemaError } from "../errors";
import { __resetGqlRegistryForTests } from "../operations";
import {
  gqlSearchComments,
  gqlSearchPosts,
  gqlSearchUsers,
  searchPostsVariables,
} from "../reads/search";
import { fakeGqlCtx, type FakeResponse } from "../testing/fakeCtx";
import { loadGqlFixture } from "../testing/fixtures";
import { POST_FRAGMENT_VARIABLES } from "../vars";

beforeEach(() => __resetGqlRegistryForTests());

const json = (name: string) => JSON.parse(loadGqlFixture(name));
const keys = (items: { dedupKey: string }[]) => items.map((p) => p.dedupKey);

/** A SearchPosts answer with these nodes and page info. */
const postsPage = (
  nodes: unknown[],
  pageInfo: { endCursor?: string | null; hasNextPage?: boolean | null },
): FakeResponse => ({
  body: {
    data: {
      search: {
        general: {
          posts: { edges: nodes.map((node) => ({ node })), pageInfo },
        },
      },
    },
  },
});

const searchNodes = (name: string): any[] =>
  json(name).data.search.general.posts.edges.map((e: any) => e.node);

describe("searchPostsVariables", () => {
  const base = {
    ...POST_FRAGMENT_VARIABLES,
    query: "cats",
    productSurface: "android",
    pageSize: 25,
  };

  it("sends the post fragment's flags, the sort, and only the filters that apply", () => {
    const cases: [Parameters<typeof searchPostsVariables>[1], object][] = [
      [{}, { ...base, sort: "RELEVANCE" }],
      // An unknown sort is Reddit's default.
      [{ sort: "rising" }, { ...base, sort: "RELEVANCE" }],
      [
        { sort: "top", timeWindow: "week" },
        {
          ...base,
          sort: "TOP",
          filters: [{ key: "time_range", value: "week" }],
        },
      ],
      [
        { sort: "relevance", timeWindow: "YEAR" },
        {
          ...base,
          sort: "RELEVANCE",
          filters: [{ key: "time_range", value: "year" }],
        },
      ],
      // HOT and NEW take no window; "all" is the default anyway.
      [
        { sort: "new", timeWindow: "week" },
        { ...base, sort: "NEW" },
      ],
      [
        { sort: "hot", timeWindow: "day" },
        { ...base, sort: "HOT" },
      ],
      [
        { sort: "top", timeWindow: "all" },
        { ...base, sort: "TOP" },
      ],
      [
        { sort: "comments", timeWindow: "month", communityName: "cats" },
        {
          ...base,
          sort: "COMMENTS",
          filters: [
            { key: "time_range", value: "month" },
            { key: "subreddit_names", value: "cats" },
          ],
        },
      ],
      // Reddit takes r/all and r/popular literally and finds nothing there.
      [{ communityName: "all" }, { ...base, sort: "RELEVANCE" }],
      [{ communityName: "Popular" }, { ...base, sort: "RELEVANCE" }],
      [
        { sort: "new", after: "MjQ=", limit: 10 },
        { ...base, sort: "NEW", pageSize: 10, afterCursor: "MjQ=" },
      ],
    ];
    for (const [o, expected] of cases)
      expect([o, searchPostsVariables("cats", o)]).toEqual([o, expected]);
  });
});

describe("gqlSearchPosts", () => {
  it("returns full posts with their community's icon and NSFW flag, and a g: cursor", async () => {
    const ctx = fakeGqlCtx({
      responses: { SearchPosts: "SearchPosts-killshot2-relevance" },
    });
    const page = await gqlSearchPosts(ctx, " killshot 2 ", {
      sort: "relevance",
    });
    expect(ctx.calls).toEqual([
      {
        op: "SearchPosts",
        vars: searchPostsVariables("killshot 2", { sort: "relevance" }),
      },
    ]);
    expect(keys(page.items)).toEqual([
      "t3_1ii5fan",
      "t3_1u9x8ln",
      "t3_7wmgvl",
      "t3_1h697u4",
      "t3_zofb4c",
    ]);
    expect(page.nextCursor).toBe("g:MjQ=");
    expect(keys(ctx.remembered)).toEqual(keys(page.items));
    const [post] = page.items;
    expect(post.title).toBe("Are Nike Killshot 2 still good?");
    expect(post.community).toEqual({
      id: expect.any(String),
      name: "malefashionadvice",
      handle: "r/malefashionadvice",
      icon: "https://styles.redditmedia.com/t5_2r65t/styles/communityIcon_l590lwtu9to31.jpg",
      nsfw: false,
    });
    expect(post.ext).not.toHaveProperty("partial");
  });

  it("carries an NSFW community's flag onto its posts", async () => {
    const [node] = searchNodes("SearchPosts-cats-top-week");
    const ctx = fakeGqlCtx({
      responses: {
        SearchPosts: postsPage(
          [{ ...node, subreddit: { ...node.subreddit, isNsfw: true } }],
          { endCursor: "MA==", hasNextPage: true },
        ),
      },
    });
    const { items } = await gqlSearchPosts(ctx, "cats", {});
    expect(items[0].community.nsfw).toBe(true);
  });

  it("continues from a g: cursor with its offset", async () => {
    const ctx = fakeGqlCtx({
      responses: { SearchPosts: "SearchPosts-cats-new-page2" },
    });
    const page = await gqlSearchPosts(ctx, "cats", {
      sort: "new",
      limit: 10,
      cursor: parseCursor("g:MjQ="),
    });
    expect(ctx.calls[0].vars).toMatchObject({
      sort: "NEW",
      pageSize: 10,
      afterCursor: "MjQ=",
    });
    expect(ctx.calls[0].vars).not.toHaveProperty("filters");
    expect(keys(page.items)).toEqual([
      "t3_1xhu0f9",
      "t3_1xhtzno",
      "t3_1xhtzcs",
    ]);
    expect(page.nextCursor).toBe("g:MzQ=");
  });

  it("sends a time window with TOP, and none with HOT", async () => {
    const top = fakeGqlCtx({
      responses: { SearchPosts: "SearchPosts-cats-top-week" },
    });
    const week = await gqlSearchPosts(top, "cats", {
      sort: "top",
      timeWindow: "week",
    });
    expect(top.calls[0].vars).toMatchObject({
      sort: "TOP",
      filters: [{ key: "time_range", value: "week" }],
    });
    expect(week.items).toHaveLength(5);
    // The same post fragment as PostsByIds: media and crossposts come along.
    expect(
      week.items.some((p) => p.media.some((m) => m.kind === "video")),
    ).toBe(true);
    expect(
      week.items.find((p) => p.dedupKey === "t3_1xdxkm4")?.ext,
    ).toMatchObject({ crossPost: { dedupKey: "t3_1xbafvi" } });

    const hot = fakeGqlCtx({
      responses: { SearchPosts: "SearchPosts-killshot2-hot" },
    });
    const page = await gqlSearchPosts(hot, "killshot 2", {
      sort: "hot",
      timeWindow: "week",
      limit: 8,
    });
    expect(hot.calls[0].vars).toMatchObject({ sort: "HOT", pageSize: 8 });
    expect(hot.calls[0].vars).not.toHaveProperty("filters");
    expect(keys(page.items)).toEqual([
      "t3_1xa0ujv",
      "t3_1xa0ynp",
      "t3_1xa11oc",
    ]);
    expect(page.nextCursor).toBe("g:Nw==");
  });

  it("searches one community", async () => {
    const ctx = fakeGqlCtx({
      responses: { SearchPosts: "SearchPosts-vet-in-cats-comments-month" },
    });
    const page = await gqlSearchPosts(ctx, "vet", {
      sort: "comments",
      timeWindow: "month",
      communityName: "cats",
    });
    expect(ctx.calls[0].vars.filters).toEqual([
      { key: "time_range", value: "month" },
      { key: "subreddit_names", value: "cats" },
    ]);
    expect(page.items.map((p) => p.community.name)).toEqual([
      "cats",
      "cats",
      "cats",
    ]);
    expect(page.nextCursor).toBe("g:OQ==");
  });

  it("reads Amqx's document, whose posts have a title instead of postTitle", async () => {
    const ctx = fakeGqlCtx({
      responses: { SearchPostsAmqx: "SearchPosts-amqx-cats" },
      usable: { SearchPosts: false },
    });
    const page = await gqlSearchPosts(ctx, "cats", {});
    expect(ctx.calls).toEqual([
      { op: "SearchPostsAmqx", vars: searchPostsVariables("cats", {}) },
    ]);
    expect(ctx.events).toEqual([
      {
        kind: "op",
        op: "SearchPosts",
        outcome: "backup_used",
        code: "SearchPostsAmqx",
      },
    ]);
    expect(page.items.map((p) => p.title)).toEqual([
      "Some would say I have too many cats. I disagree.",
      "Cat's Mucus",
      "My girlfriend wanted cats so I said okay. Now the 2 cats are obsessed with me and I'm not even a cat person. Wth is going on?",
      "Clingy cats 💕",
    ]);
    expect(page.items[1].isSpoiler).toBe(true);
    expect(page.items[1].author.username).toBe("[deleted]");
    expect(page.items[3].author.username).toBe("InsaneMocktail");
  });

  it("reads past pages whose posts were all dropped", async () => {
    const [post] = searchNodes("SearchPosts-cats-top-week");
    const ad = { ...post, __typename: "ProfilePost", callToAction: "Shop Now" };
    const removed = { __typename: "UnavailablePost", id: "t3_gone" };
    const ctx = fakeGqlCtx({
      responses: {
        SearchPosts: (_vars, n) =>
          n < 2
            ? postsPage([ad, removed], {
                endCursor: n ? "NDk=" : "MjQ=",
                hasNextPage: true,
              })
            : postsPage([post], { endCursor: "NzQ=", hasNextPage: true }),
      },
    });
    const page = await gqlSearchPosts(ctx, "cats", {});
    expect(ctx.calls.map((c) => c.vars.afterCursor)).toEqual([
      undefined,
      "MjQ=",
      "NDk=",
    ]);
    expect(keys(page.items)).toEqual([post.id]);
    expect(page.nextCursor).toBe("g:NzQ=");
  });

  it("reads past at most 5 empty pages, and stops where Reddit says the list ends", async () => {
    const endless = fakeGqlCtx({
      responses: {
        SearchPosts: (_vars, n) =>
          postsPage([], { endCursor: `cursor${n}`, hasNextPage: true }),
      },
    });
    expect(await gqlSearchPosts(endless, "cats", {})).toEqual({ items: [] });
    expect(endless.calls).toHaveLength(5);

    for (const pageInfo of [
      { endCursor: "MjQ=", hasNextPage: false },
      { endCursor: "MjQ=", hasNextPage: null },
      { endCursor: null, hasNextPage: true },
    ]) {
      const ended = fakeGqlCtx({
        responses: { SearchPosts: postsPage([], pageInfo) },
      });
      expect(await gqlSearchPosts(ended, "cats", {})).toEqual({ items: [] });
      expect(ended.calls).toHaveLength(1);
    }
  });

  it("hands out no cursor on the last page", async () => {
    const [post] = searchNodes("SearchPosts-cats-top-week");
    const ctx = fakeGqlCtx({
      responses: {
        SearchPosts: postsPage([post], {
          endCursor: "MA==",
          hasNextPage: false,
        }),
      },
    });
    const page = await gqlSearchPosts(ctx, "cats", {});
    expect(page.items).toHaveLength(1);
    expect(page.nextCursor).toBeUndefined();
  });

  it("can't continue another route's cursor", async () => {
    const ctx = fakeGqlCtx({ responses: {} });
    for (const raw of ["t3_1xhu0f9", "j:t3_1xhu0f9", "p:abc", "w:2"]) {
      const e = await gqlSearchPosts(ctx, "cats", {
        cursor: parseCursor(raw),
      }).catch((x) => x);
      expect(e).toBeInstanceOf(ParseError);
      expect(isPreflight(e)).toBe(true);
    }
    expect(ctx.calls).toEqual([]);
  });

  it("asks nothing for an empty query", async () => {
    const ctx = fakeGqlCtx({ responses: {} });
    expect(await gqlSearchPosts(ctx, "   ", {})).toEqual({ items: [] });
    expect(ctx.calls).toEqual([]);
  });

  it("tells a missing list from a backend failure under it", async () => {
    const failed = fakeGqlCtx({
      responses: {
        SearchPosts: {
          body: {
            data: { search: { general: { posts: null } } },
            errors: [
              {
                message: "internal error",
                path: ["search", "general", "posts"],
                extensions: { code: 0 },
              },
            ],
          },
        },
      },
    });
    const upstream = await gqlSearchPosts(failed, "cats", {}).catch((x) => x);
    expect(upstream).toBeInstanceOf(NetworkError);
    expect(isUpstream(upstream)).toBe(true);

    const empty = fakeGqlCtx({
      responses: { SearchPosts: { body: { data: { search: null } } } },
    });
    const e = await gqlSearchPosts(empty, "cats", {}).catch((x) => x);
    expect(e).toBeInstanceOf(GqlSchemaError);
    expect(e.reason).toBe("no_data");
  });
});

describe("gqlSearchUsers", () => {
  it("maps people with the karma total as their score", async () => {
    const ctx = fakeGqlCtx({
      responses: { SearchPeople: "SearchPeople-spez" },
    });
    const page = await gqlSearchUsers(ctx, "spez", {});
    expect(ctx.calls).toEqual([
      {
        op: "SearchPeople",
        vars: { query: "spez", productSurface: "android", pageSize: 25 },
      },
    ]);
    expect(
      page.items.map((u) => [u.username, u.dedupKey, u.postScore]),
    ).toEqual([
      ["spez", "t2_1w72", 941124],
      ["Spezigeniesser", "t2_w1jdgw3z4", -1],
      ["spezialzt", "t2_4gm3yvpn", 11283],
    ]);
    for (const user of page.items) expect(user.commentScore).toBeUndefined();
    // hasNextPage: false, all 13 results seen.
    expect(page.nextCursor).toBeUndefined();
  });

  it("pages with a g: cursor", async () => {
    const body = json("SearchPeople-spez");
    body.data.search.general.authors.pageInfo = {
      endCursor: "MjQ=",
      hasNextPage: true,
    };
    const ctx = fakeGqlCtx({ responses: { SearchPeople: { body } } });
    const page = await gqlSearchUsers(ctx, "spez", {
      cursor: parseCursor("g:Mg=="),
      limit: 3,
    });
    expect(ctx.calls[0].vars).toEqual({
      query: "spez",
      productSurface: "android",
      pageSize: 3,
      afterCursor: "Mg==",
    });
    expect(page.nextCursor).toBe("g:MjQ=");
  });

  it("asks Amqx's document with the same variables when the hash is retired", async () => {
    const ctx = fakeGqlCtx({
      responses: { SearchPeopleAmqx: "SearchPeople-amqx-spez" },
      usable: { SearchPeople: false },
    });
    const page = await gqlSearchUsers(ctx, "spez", {});
    expect(ctx.calls).toEqual([
      {
        op: "SearchPeopleAmqx",
        vars: { query: "spez", productSurface: "android", pageSize: 25 },
      },
    ]);
    expect(page.items[1].avatar).toBe(
      "https://i.redd.it/snoovatar/avatars/dd4f5ee8-3016-4ba8-b38b-cc9f09c5ff44.png",
    );
  });

  it("keeps only named Redditors", async () => {
    const body = json("SearchPeople-spez");
    body.data.search.general.authors.edges.push(
      { node: { __typename: "UnavailableRedditor", id: "t2_x", name: "gone" } },
      { node: { __typename: "Redditor", id: "t2_y" } },
      { node: null },
    );
    const ctx = fakeGqlCtx({ responses: { SearchPeople: { body } } });
    const page = await gqlSearchUsers(ctx, "spez", {});
    expect(page.items.map((u) => u.username)).toEqual([
      "spez",
      "Spezigeniesser",
      "spezialzt",
    ]);
  });

  it("asks nothing for an empty query or another route's cursor", async () => {
    const ctx = fakeGqlCtx({ responses: {} });
    expect(await gqlSearchUsers(ctx, "", {})).toEqual({ items: [] });
    await expect(
      gqlSearchUsers(ctx, "spez", { cursor: parseCursor("t2_1w72") }),
    ).rejects.toBeInstanceOf(ParseError);
    expect(ctx.calls).toEqual([]);
  });
});

describe("gqlSearchComments", () => {
  const found = (
    ids: string[],
    pageInfo: { endCursor?: string; hasNextPage?: boolean } = {},
  ): FakeResponse => ({
    body: {
      data: {
        search: {
          general: {
            comments: { edges: ids.map((id) => ({ node: { id } })), pageInfo },
          },
        },
      },
    },
  });
  /** PostsByIds' answer for the ids asked, null where the fixture has none. */
  const postsFor = (vars: { ids: string[] }): FakeResponse => {
    const nodes: any[] = json("PostsByIds-profile").data.postsInfoByIds;
    return {
      body: {
        data: {
          postsInfoByIds: vars.ids.map(
            (id) => nodes.find((n) => n?.id === id) ?? null,
          ),
        },
      },
    };
  };
  const commentsFor = (vars: { ids: string[] }): FakeResponse => {
    const nodes: any[] = json("LiveCommentsByIds-spez").data.commentsByIds;
    return {
      body: {
        data: {
          commentsByIds: vars.ids.map(
            (id) => nodes.find((n) => n?.id === id) ?? null,
          ),
        },
      },
    };
  };

  it("finds comments across Reddit, in the order found, and says which thread", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        SearchComments: found(["t1_p0rih9t", "t1_gone", "t1_p1wosm9"], {
          endCursor: "MjQ=",
          hasNextPage: true,
        }),
        LiveCommentsByIds: commentsFor,
        PostsByIds: postsFor,
      },
    });
    const page = await gqlSearchComments(ctx, " infrastructure ", {});
    expect(ctx.calls[0]).toEqual({
      op: "SearchComments",
      vars: {
        query: "infrastructure",
        productSurface: "android",
        pageSize: 25,
        filters: [{ key: "nsfw", value: "1" }],
      },
    });
    expect(keys(page.items)).toEqual(["t1_p0rih9t", "t1_p1wosm9"]);
    expect(page.nextCursor).toBe("g:MjQ=");
    // The thread Reddit wouldn't show keeps what its permalink says.
    expect(page.items[0].context?.community.name).toBe("RDDT");
    expect(page.items[0].context?.postTitle).toBeUndefined();
    expect(page.items[1].context?.postTitle).toBeTruthy();
    expect(page.items[1].postId).toMatch(/t3_1vgbkge$/);
    expect(page.items[1].context?.postNSFW).toBe(false);
  });

  it("says when the thread is NSFW, which a comment doesn't", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        SearchComments: found(["t1_p1wosm9"]),
        LiveCommentsByIds: commentsFor,
        PostsByIds: (vars) => {
          const res = postsFor(vars) as any;
          for (const n of res.body.data.postsInfoByIds) n.isNsfw = true;
          return res;
        },
      },
    });
    const { items } = await gqlSearchComments(ctx, "infrastructure", {});
    expect(items[0].context).toMatchObject({ postNSFW: true });
    expect(items[0].context?.community.nsfw).toBeFalsy();
  });

  it("does without the threads' titles when the window is low or they fail", async () => {
    const low = fakeGqlCtx({
      responses: {
        SearchComments: found(["t1_p1wosm9"]),
        LiveCommentsByIds: commentsFor,
      },
      budgetLow: true,
    });
    const page = await gqlSearchComments(low, "infrastructure", {
      cursor: parseCursor("g:MjQ="),
      limit: 10,
    });
    expect(low.calls[0].vars).toMatchObject({
      pageSize: 10,
      afterCursor: "MjQ=",
    });
    // Nobody could tell an NSFW thread from another, so none is asked for.
    expect(low.calls[0].vars).not.toHaveProperty("filters");
    expect(page.items[0].context?.postNSFW).toBeUndefined();
    expect(keys(page.items)).toEqual(["t1_p1wosm9"]);
    expect(page.nextCursor).toBeUndefined();

    const failing = fakeGqlCtx({
      responses: {
        SearchComments: found(["t1_p1wosm9"]),
        LiveCommentsByIds: commentsFor,
        PostsByIds: { status: 503, body: "" },
      },
    });
    const same = await gqlSearchComments(failing, "infrastructure", {});
    expect(keys(same.items)).toEqual(["t1_p1wosm9"]);
    // NSFW threads were asked for, and this may be one: Hide NSFW must hold.
    expect(same.items[0].context?.postNSFW).toBe(true);
  });

  it("a document Reddit refuses is final, so post search keeps the route", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        SearchComments: {
          status: 400,
          body: {
            errors: [{ message: "no", extensions: { code: "BAD_REQUEST" } }],
          },
        },
      },
    });
    const e = await gqlSearchComments(ctx, "cats", {}).catch((x) => x);
    expect(e).toMatchObject({ name: "GqlSchemaError", op: "SearchComments" });
    expect(isFinal(e)).toBe(true);
  });

  it("so is every other way Reddit can say no", async () => {
    const nothing = { search: { general: { comments: null } } };
    const says = (code: string, path?: string[]) => ({
      message: "no",
      ...(path && { path }),
      extensions: { code },
    });
    const list = ["search", "general", "comments"];
    const cases: [Record<string, FakeResponse>, string][] = [
      // A 200 without the list, whether or not it says why.
      [
        {
          SearchComments: {
            body: { data: nothing, errors: [says("BAD_REQUEST", list)] },
          },
        },
        "GqlSchemaError",
      ],
      [{ SearchComments: { body: { data: nothing } } }, "GqlSchemaError"],
      [
        {
          SearchComments: {
            body: { data: nothing, errors: [says("NOT_AUTHENTICATED", list)] },
          },
        },
        "GqlAuthError",
      ],
      [
        {
          SearchComments: {
            body: {
              data: { search: null },
              errors: [says("FORBIDDEN", ["search"])],
            },
          },
        },
        "GqlForbiddenError",
      ],
      // The search answered, but the comments themselves are refused.
      [
        {
          SearchComments: found(["t1_p1wosm9"]),
          LiveCommentsByIds: {
            body: {
              data: { commentsByIds: null },
              errors: [says("FORBIDDEN", ["commentsByIds"])],
            },
          },
        },
        "GqlForbiddenError",
      ],
    ];
    for (const [responses, name] of cases) {
      const ctx = fakeGqlCtx({ responses });
      const e = await gqlSearchComments(ctx, "cats", {}).catch((x) => x);
      expect(e.constructor.name).toBe(name);
      expect(isFinal(e)).toBe(true);
    }
  });

  it("Reddit's backend failing isn't an answer", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        SearchComments: {
          body: {
            data: { search: { general: { comments: null } } },
            errors: [
              {
                message: "internal error",
                path: ["search", "general", "comments"],
                extensions: { code: 0 },
              },
            ],
          },
        },
      },
    });
    const e = await gqlSearchComments(ctx, "cats", {}).catch((x) => x);
    expect(isUpstream(e)).toBe(true);
    expect(isFinal(e)).toBe(false);
  });

  it("asks nothing for an empty query", async () => {
    const ctx = fakeGqlCtx({ responses: {} });
    expect(await gqlSearchComments(ctx, " ", {})).toEqual({ items: [] });
    expect(ctx.calls).toEqual([]);
  });
});
