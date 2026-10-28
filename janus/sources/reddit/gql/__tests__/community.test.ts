import {
  ForbiddenError,
  GatedContentError,
  NotFoundError,
  ParseError,
} from "../../../../core/errors";
import { RequestDeferredError } from "../../../../core/requestBudget";
import { parseCursor } from "../../cursor";
import { isFinal, isPreflight } from "../../routeMarks";
import { GqlForbiddenError, GqlHashError } from "../errors";
import { __resetGqlRegistryForTests } from "../operations";
import {
  gqlCommunity,
  gqlCommunityIcons,
  gqlRules,
  gqlSearchCommunities,
  gqlTrending,
} from "../reads/community";
import { fakeGqlCtx, type FakeResponse } from "../testing/fakeCtx";
import { loadGqlFixture } from "../testing/fixtures";
import { SUBREDDIT_INFO_VARIABLES } from "../vars";

beforeEach(() => __resetGqlRegistryForTests());

const json = (name: string) => JSON.parse(loadGqlFixture(name));
const infoVars = (subredditName: string) => ({
  ...SUBREDDIT_INFO_VARIABLES,
  subredditName,
});
const names = (items: { name: string }[]) => items.map((c) => c.name);

/** The "persisted query not found" answer a retired hash gets. */
const RETIRED = "GetSubredditRules-err-unknown-hash";

describe("gqlCommunity", () => {
  it("reads a community's info and keeps it for the session", async () => {
    const ctx = fakeGqlCtx({
      responses: { SubredditInfoByName: "SubredditInfoByName-pics" },
    });
    const community = await gqlCommunity(ctx, "pics");
    expect(community).toMatchObject({
      name: "pics",
      handle: "r/pics",
      dedupKey: "t5_2qh0u",
      subscriberCount: 33573398,
    });
    await gqlCommunity(ctx, "Pics");
    expect(ctx.calls).toEqual([
      { op: "SubredditInfoByName", vars: infoVars("pics") },
    ]);
  });

  it("explains a community Reddit doesn't show, as the JSON route does", async () => {
    const read = (fixture: string, name: string) =>
      gqlCommunity(
        fakeGqlCtx({
          responses: { SubredditInfoByName: `SubredditInfoByName-${fixture}` },
        }),
        name,
      ).catch((e) => e);

    const missing = await read("nonexistent", "zzqqxxnotasub987");
    expect(missing).toBeInstanceOf(NotFoundError);
    expect(missing.message).toBe("Community not found.");
    const banned = await read("banned", "fatpeoplehate");
    expect(banned).toBeInstanceOf(NotFoundError);
    expect(banned.message).toBe("This community is banned.");
    const quarantined = await read("quarantined", "TheRedPill");
    expect(quarantined).toBeInstanceOf(GatedContentError);
    expect(quarantined).toMatchObject({
      communityName: "TheRedPill",
      optInKind: "quarantine",
    });
    const lounge = await read("lounge", "lounge");
    expect(lounge).toBeInstanceOf(ForbiddenError);
    expect(isFinal(lounge)).toBe(true);
  });

  it("asks Amqx's document with the same variables when the hash is retired", async () => {
    const ctx = fakeGqlCtx({
      responses: { SubredditInfoByNameAmqx: "SubredditInfoByName-restricted" },
      usable: { SubredditInfoByName: false },
    });
    const community = await gqlCommunity(ctx, "redditisfun");
    expect(community.postingRestrictedToMods).toBe(true);
    expect(ctx.calls).toEqual([
      { op: "SubredditInfoByNameAmqx", vars: infoVars("redditisfun") },
    ]);
    expect(ctx.events).toEqual([
      {
        kind: "op",
        op: "SubredditInfoByName",
        outcome: "backup_used",
        code: "SubredditInfoByNameAmqx",
      },
    ]);
  });
});

describe("gqlCommunityIcons", () => {
  /** SubredditInfoByName by the name asked: a fixture where there's one, else r/pics' answer. */
  const byName =
    (files: Record<string, string>) => (vars: { subredditName: string }) =>
      files[vars.subredditName] ?? "SubredditInfoByName-pics";

  it("keys icons by lowercased name, null for none, and leaves out the unavailable", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        SubredditInfoByName: byName({
          nsfw: "SubredditInfoByName-nsfw",
          redditisfun: "SubredditInfoByName-restricted",
          fatpeoplehate: "SubredditInfoByName-banned",
          lounge: "SubredditInfoByName-lounge",
          zzqqxxnotasub987: "SubredditInfoByName-nonexistent",
        }),
      },
    });
    const icons = await gqlCommunityIcons(ctx, [
      "Pics",
      "nsfw",
      "RedditIsFun",
      "fatpeoplehate",
      "lounge",
      "zzqqxxnotasub987",
      "pics",
    ]);
    expect(icons).toEqual({
      pics: "https://b.thumbs.redditmedia.com/VZX_KQLnI1DPhlEZ07bIcLzwR1Win808RIt7zm49VIQ.png",
      nsfw: null,
      redditisfun:
        "https://styles.redditmedia.com/t5_2rfi7/styles/communityIcon_m2fxxxzrhmk01.png",
    });
    // One lookup per name, however it's spelled.
    expect(ctx.calls.map((c) => c.vars.subredditName)).toEqual([
      "pics",
      "nsfw",
      "redditisfun",
      "fatpeoplehate",
      "lounge",
      "zzqqxxnotasub987",
    ]);
  });

  it("looks up at most 10 names a call, one at a time", async () => {
    let inFlight = 0;
    let most = 0;
    const ctx = fakeGqlCtx({
      responses: { SubredditInfoByName: "SubredditInfoByName-pics" },
    });
    const run = ctx.run.bind(ctx);
    ctx.run = (async (...args: Parameters<typeof run>) => {
      most = Math.max(most, ++inFlight);
      try {
        return await run(...args);
      } finally {
        inFlight--;
      }
    }) as typeof ctx.run;
    const asked = Array.from({ length: 12 }, (_, i) => `Sub${i}`);
    const icons = await gqlCommunityIcons(ctx, asked);
    expect(ctx.calls).toHaveLength(10);
    expect(Object.keys(icons)).toEqual(
      asked.slice(0, 10).map((n) => n.toLowerCase()),
    );
    expect(most).toBe(1);
  });

  it("asks nothing while the window is low", async () => {
    const ctx = fakeGqlCtx({
      responses: { SubredditInfoByName: "SubredditInfoByName-pics" },
      budgetLow: true,
    });
    const e = await gqlCommunityIcons(ctx, ["pics"]).catch((x) => x);
    expect(e).toBeInstanceOf(RequestDeferredError);
    expect(isPreflight(e)).toBe(true);
    expect(ctx.calls).toEqual([]);
  });

  it("still answers from the session's lookups while the window is low", async () => {
    const ctx = fakeGqlCtx({
      responses: { SubredditInfoByName: "SubredditInfoByName-pics" },
      budgetLow: true,
    });
    await gqlCommunity(ctx, "pics");
    expect(await gqlCommunityIcons(ctx, ["pics", "aww"])).toEqual({
      pics: "https://b.thumbs.redditmedia.com/VZX_KQLnI1DPhlEZ07bIcLzwR1Win808RIt7zm49VIQ.png",
    });
    expect(ctx.calls).toHaveLength(1);
  });

  it("fails when the first lookup does, and keeps what came before a later failure", async () => {
    const blocked: FakeResponse = { status: 403, body: "<html>blocked</html>" };
    const first = fakeGqlCtx({ responses: { SubredditInfoByName: blocked } });
    await expect(
      gqlCommunityIcons(first, ["pics", "aww"]),
    ).rejects.toBeInstanceOf(GqlForbiddenError);
    expect(first.calls).toHaveLength(1);

    const later = fakeGqlCtx({
      responses: {
        SubredditInfoByName: (_vars, n) =>
          n === 0 ? "SubredditInfoByName-pics" : blocked,
      },
    });
    expect(await gqlCommunityIcons(later, ["pics", "aww", "cats"])).toEqual({
      pics: "https://b.thumbs.redditmedia.com/VZX_KQLnI1DPhlEZ07bIcLzwR1Win808RIt7zm49VIQ.png",
    });
    expect(later.calls).toHaveLength(2);
  });

  it("asks nothing for no names", async () => {
    const ctx = fakeGqlCtx({ responses: {}, budgetLow: true });
    expect(await gqlCommunityIcons(ctx, ["", ""])).toEqual({});
  });
});

describe("gqlRules", () => {
  /** What the about screen shows for a rule. */
  const shown = (
    rules: { description?: { markdown?: string; text?: string } }[],
  ) => rules.map((r) => r.description?.markdown ?? r.description?.text);

  it("reads GetRules by the community's t5 id", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        SubredditInfoByName: "SubredditInfoByName-pics",
        GetRules: "GetRules-pics",
      },
    });
    const rules = await gqlRules(ctx, "pics");
    expect(ctx.calls).toEqual([
      { op: "SubredditInfoByName", vars: infoVars("pics") },
      { op: "GetRules", vars: { subredditId: "t5_2qh0u" } },
    ]);
    expect(rules).toHaveLength(4);
    expect(rules[0].description?.markdown).toMatch(/^\*\*No \[screenshots\]/);
    for (const text of shown(rules)) expect(text).toBeTruthy();
  });

  it("reuses the about page's lookup", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        SubredditInfoByName: "SubredditInfoByName-pics",
        GetRules: "GetRules-pics",
      },
    });
    await gqlCommunity(ctx, "pics");
    await gqlRules(ctx, "pics");
    expect(ctx.calls.map((c) => c.op)).toEqual([
      "SubredditInfoByName",
      "GetRules",
    ]);
  });

  it("falls back to GetSubredditRules by name when GetRules is retired", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        SubredditInfoByName: "SubredditInfoByName-restricted",
        GetSubredditRules: "GetSubredditRules-redditisfun",
      },
      usable: { GetRules: false },
    });
    const rules = await gqlRules(ctx, "redditisfun");
    expect(ctx.calls).toEqual([
      { op: "SubredditInfoByName", vars: infoVars("redditisfun") },
      { op: "GetSubredditRules", vars: { name: "redditisfun" } },
    ]);
    expect(ctx.events).toEqual([
      {
        kind: "op",
        op: "GetRules",
        outcome: "backup_used",
        code: "GetSubredditRules",
      },
    ]);
    expect(rules.map((r) => r.name)).toEqual([
      "#1. Read the FAQ before posting!",
      "#2. No off-topic, unrelated, or political posts",
      "#3. Don't be a dick",
    ]);
    // HTML only, so the about screen shows the text rebuilt from it.
    expect(rules[0].description?.markdown).toBeUndefined();
    for (const text of shown(rules)) expect(text).toBeTruthy();
  });

  it("falls back when Reddit answers that GetRules' hash is gone", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        SubredditInfoByName: "SubredditInfoByName-pics",
        GetRules: RETIRED,
        GetSubredditRules: "GetSubredditRules-pics",
      },
    });
    const rules = await gqlRules(ctx, "pics");
    expect(ctx.calls.map((c) => c.op)).toEqual([
      "SubredditInfoByName",
      "GetRules",
      "GetSubredditRules",
    ]);
    expect(ctx.events).toEqual([
      { kind: "op", op: "GetRules", outcome: "hash_dead", code: "49021964" },
      {
        kind: "op",
        op: "GetRules",
        outcome: "backup_used",
        code: "GetSubredditRules",
      },
    ]);
    expect(rules).toHaveLength(4);
  });

  it("asks by name when the community lookup itself is retired", async () => {
    const ctx = fakeGqlCtx({
      responses: { GetSubredditRules: "GetSubredditRules-pics" },
      usable: { SubredditInfoByName: false, SubredditInfoByNameAmqx: false },
    });
    expect(await gqlRules(ctx, "pics")).toHaveLength(4);
    expect(ctx.calls).toEqual([
      { op: "GetSubredditRules", vars: { name: "pics" } },
    ]);
  });

  it("throws the community's access errors without asking for rules", async () => {
    const ctx = fakeGqlCtx({
      responses: { SubredditInfoByName: "SubredditInfoByName-quarantined" },
    });
    await expect(gqlRules(ctx, "TheRedPill")).rejects.toBeInstanceOf(
      GatedContentError,
    );
    const banned = fakeGqlCtx({
      responses: { SubredditInfoByName: "SubredditInfoByName-banned" },
    });
    await expect(gqlRules(banned, "fatpeoplehate")).rejects.toThrow(
      "This community is banned.",
    );
    expect([...ctx.calls, ...banned.calls].map((c) => c.op)).toEqual([
      "SubredditInfoByName",
      "SubredditInfoByName",
    ]);
  });

  it("says a missing community isn't there on either path", async () => {
    const primary = fakeGqlCtx({
      responses: { SubredditInfoByName: "SubredditInfoByName-nonexistent" },
    });
    await expect(gqlRules(primary, "zzqqxxnotasub987")).rejects.toThrow(
      new NotFoundError("Community not found."),
    );
    const fallback = fakeGqlCtx({
      responses: { GetSubredditRules: "GetSubredditRules-nonexistent" },
      usable: { SubredditInfoByName: false, SubredditInfoByNameAmqx: false },
    });
    const e = await gqlRules(fallback, "zzqqxxnotasub987").catch((x) => x);
    expect(e).toBeInstanceOf(NotFoundError);
    expect(e.message).toBe("Community not found.");
  });

  it("gives up without a request when both documents are retired", async () => {
    const ctx = fakeGqlCtx({
      responses: { SubredditInfoByName: "SubredditInfoByName-pics" },
      usable: { GetRules: false, GetSubredditRules: false },
    });
    const e = await gqlRules(ctx, "pics").catch((x) => x);
    expect(e).toBeInstanceOf(GqlHashError);
    expect(isPreflight(e)).toBe(true);
    expect(ctx.calls.map((c) => c.op)).toEqual(["SubredditInfoByName"]);
  });
});

describe("gqlTrending", () => {
  it("puts the country's most popular first, then the other groups round-robin", async () => {
    const ctx = fakeGqlCtx({
      responses: { ExploreFeedSdui: "ExploreFeedSdui-communities" },
    });
    const trending = await gqlTrending(ctx);
    expect(ctx.calls).toEqual([
      { op: "ExploreFeedSdui", vars: { includeCarouselRecommendations: true } },
    ]);
    expect(names(trending)).toEqual([
      // "Most popular in the US", in its order.
      "AskReddit",
      "TopCharacterTropes",
      "GirlDinnerDiaries",
      "mildlyinfuriating",
      // Recommended (AskReddit again, skipped), Sciences, Curated picks …
      "AskEngineers",
      "DesirePath",
      "wallstreetbets",
      "MechanicalEngineering",
      "SneakyBackgroundFeet",
      "worldnews",
      "UKWeather",
      "HostileArchitecture",
      "gaming",
      "civilengineering",
      "hydrokitties",
    ]);
    expect(trending[0]).toMatchObject({
      title: "Ask Reddit...",
      isNSFW: false,
      subscription: "none",
    });
  });

  it("stops at 25, without repeats", async () => {
    const group = (source: string, subs: string[]) => ({
      node: {
        __typename: "CarouselCommunityRecommendationsFeedUnit",
        communityRecommendations: subs.map((name) => ({
          recommendationSource: source,
          subreddit: { id: `t5_${name}`, name, isSubscribed: name === "B3" },
        })),
      },
    });
    const range = (p: string, n: number) =>
      Array.from({ length: n }, (_, i) => `${p}${i}`);
    const ctx = fakeGqlCtx({
      responses: {
        ExploreFeedSdui: {
          body: {
            data: {
              exploreFeedV1: {
                elements: {
                  pageInfo: { endCursor: "" },
                  edges: [
                    { node: { __typename: "TopicGroupFeedElement" } },
                    group("taxonomy_topic", ["a0", ...range("A", 10)]),
                    group("hidden_gems", range("B", 10)),
                    group("popular_in_geo", ["A0", ...range("P", 9)]),
                    group("next_subreddits_v0", range("C", 10)),
                  ],
                },
              },
            },
          },
        },
      },
    });
    const trending = await gqlTrending(ctx);
    expect(names(trending)).toEqual([
      // The popular group first, though Reddit sent it third.
      "A0",
      ...range("P", 9),
      // Then one from each other group per round. a0 and A0 are already in.
      "B0",
      "C0",
      "B1",
      "C1",
      "A1",
      "B2",
      "C2",
      "A2",
      "B3",
      "C3",
      "A3",
      "B4",
      "C4",
      "A4",
      "B5",
    ]);
    expect(trending).toHaveLength(25);
    expect(trending.find((c) => c.name === "B3")?.subscription).toBe(
      "subscribed",
    );
  });

  it("is a schema error when the Explore feed comes back without elements", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        ExploreFeedSdui: {
          body: { data: { exploreFeedV1: { elements: null } } },
        },
      },
    });
    await expect(gqlTrending(ctx)).rejects.toBeInstanceOf(ParseError);
  });
});

describe("gqlSearchCommunities", () => {
  const vars = (query: string, size: number, after?: string) => ({
    query,
    productSurface: "android",
    pageSize: size,
    first: size,
    ...(after && { afterCursor: after, after }),
  });

  it("sends both documents' paging names and pages with g: cursors", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        SearchCommunities: (v) =>
          v.afterCursor
            ? "SearchCommunities-amqx-cats-page2"
            : "SearchCommunities-amqx-nsfw",
      },
    });
    const first = await gqlSearchCommunities(ctx, "  r/nsfw ", {});
    expect(names(first.items)).toEqual([
      "BannedSubs",
      "NoRules",
      "WTF",
      "help",
      "circlejerk",
    ]);
    expect(first.nextCursor).toBe("g:MjQ=");

    const second = await gqlSearchCommunities(ctx, "/r/cats", {
      cursor: parseCursor("g:MjQ="),
      limit: 5,
    });
    expect(names(second.items)).toEqual([
      "catsinboxes",
      "CatSlaps",
      "SeniorCats",
      "TuxedoCats",
      "Catsmirin",
    ]);
    expect(second.nextCursor).toBe("g:Mjk=");
    expect(ctx.calls).toEqual([
      { op: "SearchCommunities", vars: vars("nsfw", 25) },
      { op: "SearchCommunities", vars: vars("cats", 5, "MjQ=") },
    ]);
  });

  it("asks Hydra's community picker with the same variables when the hash is retired", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        SearchCommunities: RETIRED,
        CommunityPickerSearchPaginated:
          "CommunityPickerSearchPaginated-cats-page2",
      },
    });
    const page = await gqlSearchCommunities(ctx, "cats", {
      cursor: parseCursor("g:MjQ="),
    });
    expect(ctx.calls).toEqual([
      { op: "SearchCommunities", vars: vars("cats", 25, "MjQ=") },
      { op: "CommunityPickerSearchPaginated", vars: vars("cats", 25, "MjQ=") },
    ]);
    expect(ctx.events.map((e) => e.outcome)).toEqual([
      "hash_dead",
      "backup_used",
    ]);
    expect(names(page.items)).toEqual([
      "blackcats",
      "CatsAreAssholes",
      "WhatsWrongWithYourCat",
    ]);
    // The picker has no titles.
    expect(page.items[0].title).toBeUndefined();
    expect(page.nextCursor).toBe("g:NDk=");
  });

  it("can't continue another route's cursor", async () => {
    const ctx = fakeGqlCtx({ responses: {} });
    for (const raw of ["t5_2qhta", "j:t5_2qhta", "p:abc"]) {
      const e = await gqlSearchCommunities(ctx, "cats", {
        cursor: parseCursor(raw),
      }).catch((x) => x);
      expect(e).toBeInstanceOf(ParseError);
      expect(isPreflight(e)).toBe(true);
    }
    expect(ctx.calls).toEqual([]);
  });

  it("asks nothing for an empty query", async () => {
    const ctx = fakeGqlCtx({ responses: {} });
    expect(await gqlSearchCommunities(ctx, " r/ ", {})).toEqual({ items: [] });
    expect(ctx.calls).toEqual([]);
  });

  it("ends the list where Reddit does, and drops nodes that aren't communities", async () => {
    const body = json("SearchCommunities-amqx-cats-page2");
    const list = body.data.search.general.communities;
    list.pageInfo.hasNextPage = false;
    list.edges.unshift(
      { node: { __typename: "UnavailableSubreddit", id: "t5_x" } },
      { node: null },
    );
    const ctx = fakeGqlCtx({ responses: { SearchCommunities: { body } } });
    const page = await gqlSearchCommunities(ctx, "cats", {});
    expect(page.items).toHaveLength(5);
    expect(page.nextCursor).toBeUndefined();
  });
});
