import type { FeedQuery } from "../../../../core/adapter";
import {
  ForbiddenError,
  GatedContentError,
  NetworkError,
  NotFoundError,
  ParseError,
} from "../../../../core/errors";
import { b64decode, parseCursor } from "../../cursor";
import { rid } from "../../mappers/shared";
import { isFinal, isPreflight, isRefused, isUpstream } from "../../routeMarks";
import { GqlSchemaError } from "../errors";
import { __resetGqlRegistryForTests } from "../operations";
import { feedOperation, gqlFeed } from "../reads/feeds";
import {
  fakeGqlCtx,
  type FakeResponse,
  type FakeRoute,
} from "../testing/fakeCtx";
import { loadGqlFixture } from "../testing/fixtures";
import { POSTS_BY_IDS_VARIABLES, SUBREDDIT_INFO_VARIABLES } from "../vars";

beforeEach(() => __resetGqlRegistryForTests());

const nodes: any[] = [
  ...JSON.parse(loadGqlFixture("PostsByIds-variety")).data.postsInfoByIds,
  ...JSON.parse(loadGqlFixture("PostsByIds-sequential")).data.postsInfoByIds,
].filter(Boolean);
const template = nodes.find((n) => n.id === "t3_1x65iks");

/**
 * PostsByIds for whatever ids a feed asks for: a fixture node where there
 * is one, else a copy of a self post under the id. `none` answers every
 * slot null (unavailable posts).
 */
const postsByIds =
  (none = false) =>
  (vars: { ids: string[] }): FakeResponse => ({
    body: {
      data: {
        postsInfoByIds: vars.ids.map((id) =>
          none
            ? null
            : (nodes.find((n) => n.id === id) ?? {
                ...template,
                id,
                permalink: `/r/pics/comments/${id.slice(3)}/x/`,
              }),
        ),
      },
    },
  });

const sub = (name: string, extra: Partial<FeedQuery> = {}): FeedQuery => ({
  communityId: rid("community", name),
  ...extra,
});
const keys = (items: { dedupKey: string }[]) => items.map((p) => p.dedupKey);

const PICS_1 = ["t3_1x65iks", "t3_1xhfx4e", "t3_1xhsecz", "t3_1xhkoze"];
const PICS_2 = [
  "t3_1xhkbm4",
  "t3_1xgurg8",
  "t3_1xhsu7s",
  "t3_1xgrn38",
  "t3_1xgzldy",
];

describe("feedOperation", () => {
  it("picks the app's feed and its variables for each kind of feed", () => {
    const cases: [FeedQuery, object | undefined][] = [
      [{}, { op: "PopularFeedSdui", vars: { sort: "HOT" }, root: "popularV3" }],
      [
        { listingType: "home" },
        { op: "HomeFeedSdui", vars: { sort: "HOT" }, root: "homeV3" },
      ],
      [
        { listingType: "home", sort: "best" },
        { op: "HomeFeedSdui", vars: { sort: "BEST" }, root: "homeV3" },
      ],
      [
        { listingType: "all", sort: "top", timeWindow: "day" },
        {
          op: "AllFeedSdui",
          vars: { sort: "TOP", time: "DAY" },
          root: "allV3",
        },
      ],
      // The time window goes only with the sorts that take one.
      [
        { listingType: "popular", sort: "new", timeWindow: "week" },
        { op: "PopularFeedSdui", vars: { sort: "NEW" }, root: "popularV3" },
      ],
      [
        sub("pics"),
        {
          op: "SubredditFeedSdui",
          vars: { subredditName: "pics", sort: "HOT" },
          root: "subredditV3",
          sub: "pics",
        },
      ],
      [
        sub("announcements", { sort: "controversial", timeWindow: "all" }),
        {
          op: "SubredditFeedSdui",
          vars: {
            subredditName: "announcements",
            sort: "CONTROVERSIAL",
            time: "ALL",
          },
          root: "subredditV3",
          sub: "announcements",
        },
      ],
      [
        sub("videos", { sort: "rising" }),
        {
          op: "SubredditFeedSdui",
          vars: { subredditName: "videos", sort: "RISING" },
          root: "subredditV3",
          sub: "videos",
        },
      ],
      // r/popular and r/all opened as communities are the listings.
      [
        sub("Popular"),
        { op: "PopularFeedSdui", vars: { sort: "HOT" }, root: "popularV3" },
      ],
      [
        sub("ALL", { sort: "top", timeWindow: "hour" }),
        {
          op: "AllFeedSdui",
          vars: { sort: "TOP", time: "HOUR" },
          root: "allV3",
        },
      ],
      [
        {
          multiId: rid("multireddit", "user/kjoneslol/m/sfwpornnetwork"),
          sort: "new",
        },
        {
          op: "CustomFeedSdui",
          vars: { path: "/user/kjoneslol/m/sfwpornnetwork", sort: "NEW" },
          root: "customFeedV3",
        },
      ],
      // Reddit's app has no combined feeds, nor listings it doesn't name.
      [sub("pics+aww"), undefined],
      [{ listingType: "mod" }, undefined],
    ];
    for (const [query, expected] of cases)
      expect([query, feedOperation(query)]).toEqual([query, expected]);
  });
});

describe("gqlFeed", () => {
  it("takes a short first page's next page along, with one PostsByIds", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        SubredditFeedSdui: (_vars, n) =>
          n === 0
            ? "SubredditFeedSdui-pics-hot"
            : "SubredditFeedSdui-pics-hot-page2",
        PostsByIds: postsByIds(),
      },
    });
    const page = await gqlFeed(ctx, sub("pics"), {});
    expect(ctx.calls).toEqual([
      {
        op: "SubredditFeedSdui",
        vars: { subredditName: "pics", sort: "HOT" },
      },
      {
        op: "SubredditFeedSdui",
        // Page 1's endCursor: base64 of its last post.
        vars: { subredditName: "pics", sort: "HOT", after: "dDNfMXhoa296ZQ==" },
      },
      {
        op: "PostsByIds",
        vars: { ...POSTS_BY_IDS_VARIABLES, ids: [...PICS_1, ...PICS_2] },
      },
    ]);
    expect(keys(page.items)).toEqual([...PICS_1, ...PICS_2]);
    expect(page.nextCursor).toBe("t3_1xgzldy");
    expect(keys(ctx.remembered)).toEqual([...PICS_1, ...PICS_2]);
    expect(page.items[0].ext).not.toHaveProperty("partial");
  });

  it("skips the top-up when the app API's window is low", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        SubredditFeedSdui: "SubredditFeedSdui-pics-hot",
        PostsByIds: postsByIds(),
      },
      budgetLow: true,
    });
    const page = await gqlFeed(ctx, sub("pics"), {});
    expect(ctx.calls.map((c) => c.op)).toEqual([
      "SubredditFeedSdui",
      "PostsByIds",
    ]);
    expect(keys(page.items)).toEqual(PICS_1);
    expect(page.nextCursor).toBe("t3_1xhkoze");
  });

  it("serves page 1 alone when the top-up fails", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        SubredditFeedSdui: (_vars, n) =>
          n === 0
            ? "SubredditFeedSdui-pics-hot"
            : "SubredditFeedSdui-err-raw-cursor-internal",
        PostsByIds: postsByIds(),
      },
    });
    const page = await gqlFeed(ctx, sub("pics"), {});
    expect(keys(page.items)).toEqual(PICS_1);
    expect(page.nextCursor).toBe("t3_1xhkoze");
  });

  it("continues a neutral cursor, sent as base64", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        SubredditFeedSdui: "SubredditFeedSdui-pics-hot-page2",
        PostsByIds: postsByIds(),
      },
    });
    const page = await gqlFeed(ctx, sub("pics"), {
      cursor: parseCursor("t3_1xhkoze"),
    });
    // Not a first page, so no top-up however short.
    expect(ctx.calls.map((c) => [c.op, c.vars.after])).toEqual([
      ["SubredditFeedSdui", "dDNfMXhoa296ZQ=="],
      ["PostsByIds", undefined],
    ]);
    expect(keys(page.items)).toEqual(PICS_2);
    expect(page.nextCursor).toBe("t3_1xgzldy");

    // Unpadded when the length allows, as Reddit sends it; a g: cursor
    // goes back as it came.
    for (const [cursor, after] of [
      ["t3_28hjga", "dDNfMjhoamdh"],
      ["g:opaque", "opaque"],
    ]) {
      const next = fakeGqlCtx({
        responses: {
          SubredditFeedSdui: "SubredditFeedSdui-pics-hot-page2",
          PostsByIds: postsByIds(),
        },
      });
      await gqlFeed(next, sub("announcements"), {
        cursor: parseCursor(cursor),
      });
      expect(next.calls[0].vars.after).toBe(after);
    }
  });

  it("can't continue another route's cursor or a combined feed", async () => {
    for (const [query, cursor] of [
      [sub("pics"), "p:dDNfMXhoa296ZQ=="],
      [sub("pics"), "w:/svc/shreddit/community-more-posts/hot/?after=x"],
      [sub("pics"), "j:t3_abc"],
      [sub("pics+aww"), undefined],
    ] as [FeedQuery, string | undefined][]) {
      const ctx = fakeGqlCtx({ responses: {} });
      const e = await gqlFeed(ctx, query, {
        cursor: parseCursor(cursor),
      }).catch((err) => err);
      expect(e).toBeInstanceOf(ParseError);
      expect(isPreflight(e)).toBe(true);
      expect(ctx.calls).toEqual([]);
    }
  });

  it("hands out each feed's last post as the cursor (its endCursor, decoded)", async () => {
    const cases: [string, FeedQuery, string[]][] = [
      ["SubredditFeedSdui-pics-hot", sub("pics"), PICS_1],
      ["SubredditFeedSdui-pics-hot-page2", sub("pics"), PICS_2],
      [
        "SubredditFeedSdui-polls-new",
        sub("polls", { sort: "new" }),
        ["t3_1xhtl0t", "t3_1xhtdhz", "t3_1xhqqbj"],
      ],
      [
        "SubredditFeedSdui-gifs-top-week",
        sub("gifs", { sort: "top", timeWindow: "week" }),
        ["t3_1xhcmnl", "t3_1xcxepe", "t3_1xeqnqy"],
      ],
      // A sort bar and a community carousel among the posts.
      [
        "SubredditFeedSdui-videos-rising",
        sub("videos", { sort: "rising" }),
        ["t3_1xhrbli", "t3_1xhk2pt"],
      ],
      [
        "SubredditFeedSdui-announcements-controversial-all",
        sub("announcements", { sort: "controversial", timeWindow: "all" }),
        ["t3_3dautm", "t3_pbmy5y", "t3_28hjga"],
      ],
      [
        "SubredditFeedSdui-AskReddit-best",
        sub("AskReddit", { sort: "best" }),
        ["t3_1xa1fgb", "t3_1xhbf0p"],
      ],
      [
        "PopularFeedSdui-hot",
        {},
        ["t3_1xhr4jr", "t3_1xhgckg", "t3_1xhjjva", "t3_1xhdaee"],
      ],
      // An ad among the posts (t3_1xh1xls).
      [
        "AllFeedSdui-top-day",
        { listingType: "all", sort: "top", timeWindow: "day" },
        ["t3_1xh5b19", "t3_1xhcsn9", "t3_1xh3qch"],
      ],
      [
        "HomeFeedSdui-best-guest",
        { listingType: "home", sort: "best" },
        ["t3_1xgxl5y", "t3_1xhfzof", "t3_1xhdwz4", "t3_1xhsbof", "t3_1xffiao"],
      ],
      [
        "CustomFeedSdui-new",
        {
          multiId: rid("multireddit", "user/kjoneslol/m/sfwpornnetwork"),
          sort: "new",
        },
        ["t3_1xhtzyf", "t3_1xhtwx8", "t3_1xhtkiy"],
      ],
    ];
    for (const [file, query, ids] of cases) {
      const op = file.split("-")[0] as "SubredditFeedSdui";
      const ctx = fakeGqlCtx({
        responses: { [op]: file, PostsByIds: postsByIds() },
        budgetLow: true,
      });
      const page = await gqlFeed(ctx, query, {});
      const root = feedOperation(query)!.root;
      const endCursor = JSON.parse(loadGqlFixture(file)).data[root].elements
        .pageInfo.endCursor;
      expect([file, ctx.calls[1].vars.ids]).toEqual([file, ids]);
      expect([file, page.nextCursor]).toEqual([file, ids[ids.length - 1]]);
      // The popular fixture is trimmed to 4 of the page's 7 posts, and the
      // last of the 7 is the one its endCursor names.
      if (file !== "PopularFeedSdui-hot")
        expect([file, b64decode(endCursor)]).toEqual([file, page.nextCursor]);
    }
  });

  describe("an empty first page", () => {
    const empty = (feed: string, info: string) =>
      fakeGqlCtx({
        responses: {
          SubredditFeedSdui: feed,
          SubredditInfoByName: info,
        },
      });

    it("says a banned subreddit is banned", async () => {
      // Its page has only the sort bar, and endCursor "sortcell".
      const ctx = empty(
        "SubredditFeedSdui-banned",
        "SubredditInfoByName-banned",
      );
      const e = await gqlFeed(ctx, sub("fatpeoplehate"), {}).catch(
        (err) => err,
      );
      expect(e).toBeInstanceOf(NotFoundError);
      expect(e.message).toBe("This community is banned.");
      expect(ctx.calls).toEqual([
        {
          op: "SubredditFeedSdui",
          vars: { subredditName: "fatpeoplehate", sort: "HOT" },
        },
        {
          op: "SubredditInfoByName",
          vars: { ...SUBREDDIT_INFO_VARIABLES, subredditName: "fatpeoplehate" },
        },
      ]);
    });

    it("offers a quarantined subreddit's opt-in", async () => {
      const ctx = empty(
        "SubredditFeedSdui-quarantined",
        "SubredditInfoByName-quarantined",
      );
      const e = await gqlFeed(ctx, sub("TheRedPill"), {}).catch((err) => err);
      expect(e).toBeInstanceOf(GatedContentError);
      expect(e).toMatchObject({
        communityName: "TheRedPill",
        optInKind: "quarantine",
      });
    });

    it("calls a private subreddit private, a final answer", async () => {
      const ctx = empty(
        "SubredditFeedSdui-quarantined",
        "SubredditInfoByName-lounge",
      );
      const e = await gqlFeed(ctx, sub("lounge"), {}).catch((err) => err);
      expect(e).toBeInstanceOf(ForbiddenError);
      expect(isFinal(e)).toBe(true);
    });

    it("explains an NSFW subreddit the account's own settings hide", async () => {
      const info = JSON.parse(loadGqlFixture("SubredditInfoByName-pics"));
      info.data.subredditInfoByName.isNsfw = true;
      const hidden = (shown: boolean) =>
        fakeGqlCtx({
          account: "me",
          responses: {
            SubredditFeedSdui: "SubredditFeedSdui-quarantined",
            SubredditInfoByName: { body: info },
            GetAccountPreferences: {
              body: {
                data: {
                  identity: { preferences: { isNsfwContentShown: shown } },
                },
              },
            },
          },
        });
      const e = await gqlFeed(hidden(false), sub("pics"), {}).catch((x) => x);
      expect(e).toBeInstanceOf(ForbiddenError);
      expect(isFinal(e)).toBe(true);
      expect(e.advice.title).toBe("Hidden by your Reddit settings");
      // With NSFW on, it's just empty.
      expect(await gqlFeed(hidden(true), sub("pics"), {})).toEqual({
        items: [],
      });
    });

    it("is the end of a normal subreddit's feed, checked once a session", async () => {
      const ctx = empty(
        "SubredditFeedSdui-quarantined",
        "SubredditInfoByName-pics",
      );
      expect(await gqlFeed(ctx, sub("pics"), {})).toEqual({ items: [] });
      expect(await gqlFeed(ctx, sub("pics"), {})).toEqual({ items: [] });
      expect(ctx.calls.map((c) => c.op)).toEqual([
        "SubredditFeedSdui",
        "SubredditInfoByName",
        "SubredditFeedSdui",
      ]);
    });

    it("needs no check past page 1, or on a listing", async () => {
      const later = fakeGqlCtx({
        responses: { SubredditFeedSdui: "SubredditFeedSdui-banned" },
      });
      expect(
        await gqlFeed(later, sub("pics"), { cursor: parseCursor("t3_abc") }),
      ).toEqual({ items: [] });
      const listing = fakeGqlCtx({
        responses: {
          PopularFeedSdui: {
            body: { data: { popularV3: { elements: { edges: [] } } } },
          },
        },
      });
      expect(await gqlFeed(listing, {}, {})).toEqual({ items: [] });
      expect([...later.calls, ...listing.calls].map((c) => c.op)).toEqual([
        "SubredditFeedSdui",
        "PopularFeedSdui",
      ]);
    });
  });

  it("says a subreddit that doesn't exist isn't there", async () => {
    const ctx = fakeGqlCtx({
      responses: { SubredditFeedSdui: "SubredditFeedSdui-nonexistent" },
    });
    const e = await gqlFeed(ctx, sub("zzqqxxnotasub987"), {}).catch(
      (err) => err,
    );
    expect(e).toBeInstanceOf(NotFoundError);
    expect(e.message).toBe("Community not found.");
    expect(ctx.calls).toHaveLength(1);
  });

  it("leaves a backend failure to the next route, never an empty feed", async () => {
    for (const file of [
      "SubredditFeedSdui-err-raw-cursor-internal",
      "SubredditFeedSdui-err-raw-cursor-timeout",
    ]) {
      const ctx = fakeGqlCtx({ responses: { SubredditFeedSdui: file } });
      const e = await gqlFeed(ctx, sub("pics"), {
        cursor: parseCursor("t3_1xhkoze"),
      }).catch((err) => err);
      expect([file, e instanceof NetworkError, isUpstream(e)]).toEqual([
        file,
        true,
        true,
      ]);
    }
  });

  it("passes on a variable Reddit refuses", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        SubredditFeedSdui: {
          file: "SubredditFeedSdui-err-invalid-sort",
          status: 400,
        },
      },
    });
    const e = await gqlFeed(ctx, sub("pics", { sort: "nope" }), {}).catch(
      (err) => err,
    );
    expect(e).toBeInstanceOf(GqlSchemaError);
    expect(e.reason).toBe("bad_variables");
    expect(isRefused(e)).toBe(true);
  });

  it("reads past a page whose posts are all unavailable", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        SubredditFeedSdui: (_vars, n) =>
          n === 0
            ? "SubredditFeedSdui-pics-hot-page2"
            : "SubredditFeedSdui-pics-hot",
        PostsByIds: (vars, n) => postsByIds(n === 0)(vars),
      },
    });
    const page = await gqlFeed(ctx, sub("pics"), {
      cursor: parseCursor("t3_1xhkoze"),
    });
    expect(ctx.calls.map((c) => [c.op, c.vars.after])).toEqual([
      ["SubredditFeedSdui", "dDNfMXhoa296ZQ=="],
      ["PostsByIds", undefined],
      // base64 of page 2's last post.
      ["SubredditFeedSdui", "dDNfMXhnemxkeQ=="],
      ["PostsByIds", undefined],
    ]);
    expect(keys(page.items)).toEqual(PICS_1);
    expect(page.nextCursor).toBe("t3_1xhkoze");
  });

  describe("when Reddit says the feed ended (no endCursor)", () => {
    /** A captured feed page with its endCursor set to `end`. */
    const ended = (file: string, end: null | "" = null): FakeResponse => {
      const body = JSON.parse(loadGqlFixture(file));
      body.data.subredditV3.elements.pageInfo.endCursor = end;
      return { body };
    };

    it("hands out no cursor after its last page", async () => {
      for (const end of [null, ""] as const) {
        const ctx = fakeGqlCtx({
          responses: {
            SubredditFeedSdui: ended("SubredditFeedSdui-pics-hot-page2", end),
            PostsByIds: postsByIds(),
          },
        });
        const page = await gqlFeed(ctx, sub("pics"), {
          cursor: parseCursor("t3_1xhkoze"),
        });
        expect(keys(page.items)).toEqual(PICS_2);
        expect(page.nextCursor).toBeUndefined();
      }
    });

    it("a short first page that is the whole feed: no top-up, no cursor", async () => {
      const ctx = fakeGqlCtx({
        responses: {
          SubredditFeedSdui: ended("SubredditFeedSdui-pics-hot"),
          PostsByIds: postsByIds(),
        },
      });
      const page = await gqlFeed(ctx, sub("pics"), {});
      expect(ctx.calls.map((c) => c.op)).toEqual([
        "SubredditFeedSdui",
        "PostsByIds",
      ]);
      expect(keys(page.items)).toEqual(PICS_1);
      expect(page.nextCursor).toBeUndefined();
    });

    it("a top-up that reaches the end: the end is the top-up's", async () => {
      const ctx = fakeGqlCtx({
        responses: {
          SubredditFeedSdui: (_vars, n) =>
            n === 0
              ? "SubredditFeedSdui-pics-hot"
              : ended("SubredditFeedSdui-pics-hot-page2"),
          PostsByIds: postsByIds(),
        },
      });
      const page = await gqlFeed(ctx, sub("pics"), {});
      expect(keys(page.items)).toEqual([...PICS_1, ...PICS_2]);
      expect(page.nextCursor).toBeUndefined();
    });

    it("doesn't read past a last page of unavailable posts", async () => {
      const ctx = fakeGqlCtx({
        responses: {
          SubredditFeedSdui: ended("SubredditFeedSdui-pics-hot-page2"),
          PostsByIds: postsByIds(true),
        },
      });
      const page = await gqlFeed(ctx, sub("pics"), {
        cursor: parseCursor("t3_1xhkoze"),
      });
      expect(page).toEqual({ items: [] });
      expect(ctx.calls.map((c) => c.op)).toEqual([
        "SubredditFeedSdui",
        "PostsByIds",
      ]);
    });
  });

  it("ends the feed after five pages with nothing to show", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        SubredditFeedSdui: "SubredditFeedSdui-pics-hot-page2",
        PostsByIds: postsByIds(true),
      },
    });
    const page = await gqlFeed(ctx, sub("pics"), {
      cursor: parseCursor("t3_1xhkoze"),
    });
    expect(page).toEqual({ items: [] });
    expect(ctx.calls.filter((c) => c.op === "SubredditFeedSdui")).toHaveLength(
      5,
    );
    expect(ctx.calls.filter((c) => c.op === "PostsByIds")).toHaveLength(5);
  });

  describe("when PostsByIds is broken", () => {
    const feed = (posts: FakeRoute, usable = true) =>
      fakeGqlCtx({
        responses: {
          SubredditFeedSdui: (_vars, n) =>
            n === 0
              ? "SubredditFeedSdui-pics-hot"
              : "SubredditFeedSdui-pics-hot-page2",
          PostsByIds: posts,
        },
        usable: { PostsByIds: usable },
      });

    it("builds partial posts from the feed's cells while its hash is dead", async () => {
      const ctx = feed(postsByIds(), false);
      const page = await gqlFeed(ctx, sub("pics"), {});
      // PostsByIds was never sent.
      expect(ctx.calls.map((c) => c.op)).toEqual([
        "SubredditFeedSdui",
        "SubredditFeedSdui",
      ]);
      expect(keys(page.items)).toEqual([...PICS_1, ...PICS_2]);
      for (const post of page.items) {
        expect(post.ext).toMatchObject({ partial: true });
        expect(post.community.name).toBe("pics");
      }
      expect(page.nextCursor).toBe("t3_1xgzldy");
      expect(keys(ctx.remembered)).toEqual([...PICS_1, ...PICS_2]);
      expect(ctx.events).toContainEqual({
        kind: "op",
        op: "PostsByIds",
        outcome: "partial_data",
        code: "cells",
      });
    });

    it("does the same when Reddit refuses its variables", async () => {
      const ctx = feed({
        file: "PostsByIds-amqxhash-missing-var",
        status: 400,
      });
      const page = await gqlFeed(ctx, sub("pics"), {});
      expect(keys(page.items)).toEqual([...PICS_1, ...PICS_2]);
      expect(
        page.items.every((p) => p.ext.source === "reddit" && p.ext.partial),
      ).toBe(true);
    });

    it("leaves a backend failure to the next route", async () => {
      const ctx = feed({
        body: {
          data: null,
          errors: [{ message: "internal error", extensions: { code: 0 } }],
        },
      });
      const e = await gqlFeed(ctx, sub("pics"), {}).catch((err) => err);
      expect(isUpstream(e)).toBe(true);
      expect(ctx.remembered).toEqual([]);
    });
  });
});
