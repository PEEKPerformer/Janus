import { rid } from "../../mappers/shared";
import { htmlToText, mapGqlCommunity, mapGqlRules } from "../mappers/community";
import { mapGqlSearchUser } from "../mappers/searchUser";
import { loadGqlFixture } from "../testing/fixtures";

const json = (name: string) => JSON.parse(loadGqlFixture(name));
const info = (name: string) =>
  json(`SubredditInfoByName-${name}`).data.subredditInfoByName;
const communities = (name: string): any[] =>
  json(name).data.search.general.communities.edges.map((e: any) => e.node);
const people = (name: string): any[] =>
  json(name).data.search.general.authors.edges.map((e: any) => e.node);

describe("mapGqlCommunity", () => {
  it("maps each SubredditInfoByName community like the JSON route", () => {
    const route = (name: string) => ({
      source: "reddit",
      instance: "www.reddit.com",
      kind: "community",
      params: { name },
    });
    const cases: [string, object][] = [
      [
        "pics",
        {
          id: rid("community", "pics"),
          dedupKey: "t5_2qh0u",
          source: "reddit",
          instance: "www.reddit.com",
          name: "pics",
          handle: "r/pics",
          title: "Reddit Pics",
          icon: "https://b.thumbs.redditmedia.com/VZX_KQLnI1DPhlEZ07bIcLzwR1Win808RIt7zm49VIQ.png",
          // The signing query goes, as on the JSON route.
          banner:
            "https://styles.redditmedia.com/t5_2qh0u/styles/bannerBackgroundImage_if1cbgj4mc7b1.jpg",
          // 33573398.0 on the wire.
          subscriberCount: 33573398,
          subscription: "none",
          isNSFW: false,
          isModerator: false,
          // isPostingRestricted is true for a guest everywhere.
          postingRestrictedToMods: false,
          permalinkRoute: route("pics"),
          ext: { source: "reddit" },
        },
      ],
      [
        "nsfw",
        {
          name: "nsfw",
          dedupKey: "t5_vf2",
          title: "Not Safe for Work",
          // A guest still gets an NSFW community's info, minus its styles.
          icon: undefined,
          banner: undefined,
          subscriberCount: 4663845,
          isNSFW: true,
          postingRestrictedToMods: false,
          description: {
            markdown:
              "This is a porn share subreddit. Please don't post off-topic content.",
            text: "This is a porn share subreddit. Please don't post off-topic content.",
          },
        },
      ],
      [
        "restricted",
        {
          name: "redditisfun",
          dedupKey: "t5_2rfi7",
          title: "rif is fun for Reddit",
          icon: "https://styles.redditmedia.com/t5_2rfi7/styles/communityIcon_m2fxxxzrhmk01.png",
          banner: undefined,
          subscriberCount: 51353,
          isNSFW: false,
          postingRestrictedToMods: true,
          permalinkRoute: route("redditisfun"),
        },
      ],
      [
        "restricted-modclub",
        {
          name: "modclub",
          dedupKey: "t5_2t610",
          banner:
            "https://styles.redditmedia.com/t5_2t610/styles/bannerBackgroundImage_2ie3ldlr1fe61.png",
          subscriberCount: 6829,
          // Public, though nobody but its members may post.
          postingRestrictedToMods: false,
          // No sidebar: the short blurb stands in, as on the JSON route.
          description: {
            markdown:
              "This subreddit is exclusively dedicated to the mods of reddit. They can post and talk about anything they like.",
            text: "This subreddit is exclusively dedicated to the mods of reddit. They can post and talk about anything they like.",
          },
        },
      ],
    ];
    for (const [fixture, expected] of cases)
      expect([fixture, mapGqlCommunity(info(fixture))]).toEqual([
        fixture,
        expect.objectContaining(expected),
      ]);
  });

  it("keeps the sidebar's markdown, which has no HTML on gql", () => {
    const { description } = mapGqlCommunity(info("pics"));
    expect(description?.markdown).toMatch(
      /^\[Please read our rules in their entirety before participating\.\]\(\/r\/pics\/wiki\/index\)/,
    );
    expect(description?.text).toBe(description?.markdown);
    expect(description?.html).toBeUndefined();
  });

  it("maps community search results, with or without a title", () => {
    const [banned, , wtf] = communities("SearchCommunities-amqx-nsfw");
    expect(mapGqlCommunity(banned)).toMatchObject({
      name: "BannedSubs",
      title: "Banned Subreddits",
      dedupKey: "t5_32df4",
      subscriberCount: 52641,
      subscription: "none",
    });
    expect(mapGqlCommunity(wtf).subscriberCount).toBe(7099735);

    // Hydra's picker has neither a title nor the subscription state.
    const [cats] = communities("CommunityPickerSearchPaginated-cats");
    const picked = mapGqlCommunity(cats);
    expect(picked).toMatchObject({
      name: "cats",
      dedupKey: "t5_2qhta",
      subscriberCount: 9528211,
      subscription: "none",
      isNSFW: false,
      description: {
        markdown:
          "Pictures, videos, questions, and articles featuring/about cats.",
      },
    });
    expect(picked.title).toBeUndefined();
    expect(picked.icon).toMatch(
      /^https:\/\/styles\.redditmedia\.com\/t5_2qhta\/styles\/communityIcon_[^?]+$/,
    );
  });

  it("maps an Explore recommendation, which has no NSFW flag or type", () => {
    const explore = json("ExploreFeedSdui-communities");
    const rec =
      explore.data.exploreFeedV1.elements.edges[1].node
        .communityRecommendations[0].subreddit;
    expect(mapGqlCommunity(rec)).toMatchObject({
      name: "AskReddit",
      title: "Ask Reddit...",
      dedupKey: "t5_2qh1i",
      subscriberCount: 60001965,
      isNSFW: false,
      postingRestrictedToMods: false,
      icon: "https://styles.redditmedia.com/t5_2qh1i/styles/communityIcon_p6kb2m6b185b1.png",
    });
  });

  it("marks a subscription, and moderators only by a granted permission", () => {
    const base = info("pics");
    expect(mapGqlCommunity({ ...base, isSubscribed: true }).subscription).toBe(
      "subscribed",
    );
    const mod = (modPermissions: unknown) =>
      mapGqlCommunity({ ...base, modPermissions }).isModerator;
    expect(mod(null)).toBe(false);
    expect(mod({ isAllAllowed: true })).toBe(true);
    expect(mod({ isAllAllowed: false, isFlairEditingAllowed: true })).toBe(
      true,
    );
    // A permissions object that allows nothing isn't a moderator's.
    expect(mod({ isAllAllowed: false, isFlairEditingAllowed: false })).toBe(
      false,
    );
  });
});

describe("mapGqlRules", () => {
  it("takes GetRules' markdown and keeps its HTML as sent", () => {
    const rules = mapGqlRules(
      json("GetRules-pics").data.subredditInfoById.rules,
      "GetRules",
    );
    expect(rules.map((r) => r.name)).toEqual([
      "No screenshots, AI images, or pictures in which the focus is a screen.",
      "No digital elements or text.",
      "No pornography or gore.",
      "No doxxing or witch-hunts.",
    ]);
    expect(rules[0].description).toEqual({
      markdown:
        "**No [screenshots](https://i.imgur.com/AtDiqpR.jpg). No pictures wherein the only focus is a screen.**\n\nImages with [unnecessary margins](https://i.imgur.com/mhmXSRq.jpg) of any color will be assumed to be screenshots. \n\nPictures that include screens can be permitted, but said screens must not be the sole or primary focus of the photographs.\n\nWe do not allow AI-generated images of any kind.",
      text: "**No [screenshots](https://i.imgur.com/AtDiqpR.jpg). No pictures wherein the only focus is a screen.**\n\nImages with [unnecessary margins](https://i.imgur.com/mhmXSRq.jpg) of any color will be assumed to be screenshots. \n\nPictures that include screens can be permitted, but said screens must not be the sole or primary focus of the photographs.\n\nWe do not allow AI-generated images of any kind.",
      html: '<p><strong>No <a href="https://i.imgur.com/AtDiqpR.jpg" target="_blank">screenshots</a>. No pictures wherein the only focus is a screen.</strong></p>\n\n<p>Images with <a href="https://i.imgur.com/mhmXSRq.jpg" target="_blank">unnecessary margins</a> of any color will be assumed to be screenshots.</p>\n\n<p>Pictures that include screens can be permitted, but said screens must not be the sole or primary focus of the photographs.</p>\n\n<p>We do not allow AI-generated images of any kind.</p>\n',
    });
    // Real HTML: its entities stay entities.
    expect(rules[1].description?.html).toContain("&ldquo;MS Paint&rdquo;");
  });

  it("rebuilds GetSubredditRules' text from its HTML alone", () => {
    const rules = mapGqlRules(
      json("GetSubredditRules-redditisfun").data.subredditInfoByName.rules,
      "GetSubredditRules",
    );
    expect(rules.map((r) => r.name)).toEqual([
      "#1. Read the FAQ before posting!",
      "#2. No off-topic, unrelated, or political posts",
      "#3. Don't be a dick",
    ]);
    const [faq, , civil] = rules.map((r) => r.description!);
    expect(faq.markdown).toBeUndefined();
    expect(faq.html).toMatch(/^<hr>\n\n<p><strong><a href="\/r\/redditisfun/);
    expect(faq.text).toBe(
      "---\n\n**[Read the FAQ](/r/redditisfun/wiki/faq) before posting about an issue or asking a question**. Most of the most common questions are already answered in-depth in the FAQ, as well as common troubleshooting instructions and **what information to include when posting about a problem**.\n\n---\n\nModerators may remove posts asking questions clearly answered in the FAQ if the user obviously has made no effort to find an answer to their question, first.",
    );
    expect(civil.text).toContain("Don’t troll.");
    expect(civil.html).toContain("Don&rsquo;t troll.");
  });

  it("gives the about screen something to show on both paths", () => {
    const shown = (
      rules: { description?: { markdown?: string; text?: string } }[],
    ) => rules.map((r) => r.description?.markdown ?? r.description?.text);
    const primary = mapGqlRules(
      json("GetRules-pics").data.subredditInfoById.rules,
      "GetRules",
    );
    const fallback = mapGqlRules(
      json("GetSubredditRules-pics").data.subredditInfoByName.rules,
      "GetSubredditRules",
    );
    for (const text of [...shown(primary), ...shown(fallback)])
      expect(text?.trim()).toBeTruthy();
    expect(fallback.map((r) => r.name)).toEqual(primary.map((r) => r.name));
  });

  it("names a rule without one, and leaves an empty rule without detail", () => {
    expect(
      mapGqlRules(
        [
          { name: "", violationReason: "Spam", content: null },
          { content: { markdown: "", html: "" } },
          null,
        ],
        "GetRules",
      ),
    ).toEqual([
      { name: "Spam", description: {} },
      { name: "Rule", description: {} },
    ]);
    expect(mapGqlRules(null as any, "GetSubredditRules")).toEqual([]);
  });

  it("never reads markdown from GetSubredditRules", () => {
    const [rule] = mapGqlRules(
      [{ name: "x", content: { markdown: "ignored", html: "<p>shown</p>" } }],
      "GetSubredditRules",
    );
    expect(rule.description).toEqual({ html: "<p>shown</p>", text: "shown" });
  });
});

describe("htmlToText", () => {
  it("keeps links, emphasis and escaped text as Markdown", () => {
    expect(
      htmlToText(
        '<p>Use <a href="/r/x/wiki">the wiki</a>, <em>not</em> &lt;DMs&gt;.</p>\n<ul><li>one</li><li>two</li></ul>',
      ),
    ).toBe("Use [the wiki](/r/x/wiki), *not* <DMs>.\n\n- one\n- two");
  });
});

describe("mapGqlSearchUser", () => {
  it("maps a SearchPeople user with the karma total as its score", () => {
    const [spez, negative] = people("SearchPeople-spez");
    expect(mapGqlSearchUser(spez)).toEqual({
      id: rid("user", "spez"),
      dedupKey: "t2_1w72",
      source: "reddit",
      instance: "www.reddit.com",
      username: "spez",
      handle: "u/spez",
      avatar:
        "https://styles.redditmedia.com/t5_3k30p/styles/profileIcon_uj015iwx9s7g1.png",
      createdAt: Date.parse("2005-06-06T04:00:00.000Z"),
      isBot: false,
      isAdmin: false,
      postScore: 941124,
      commentScore: undefined,
      ext: { source: "reddit" },
    });
    // Search has no split: SearchScreen labels the total plain "karma".
    expect(mapGqlSearchUser(spez)).toHaveProperty("commentScore", undefined);
    expect(mapGqlSearchUser(negative).postScore).toBe(-1);
  });

  it("prefers the Amqx document's full snoovatar", () => {
    const [, snoo] = people("SearchPeople-amqx-spez");
    expect(mapGqlSearchUser(snoo).avatar).toBe(
      "https://i.redd.it/snoovatar/avatars/dd4f5ee8-3016-4ba8-b38b-cc9f09c5ff44.png",
    );
    // Hydra's document only has the headshot.
    const [, headshot] = people("SearchPeople-spez");
    expect(mapGqlSearchUser(headshot).avatar).toBe(
      "https://i.redd.it/snoovatar/avatars/dd4f5ee8-3016-4ba8-b38b-cc9f09c5ff44-headshot.png",
    );
  });

  it("leaves out what search doesn't say", () => {
    const user = mapGqlSearchUser({ __typename: "Redditor", name: "x" });
    expect(user).toMatchObject({
      dedupKey: "x",
      createdAt: 0,
      postScore: undefined,
      avatar: undefined,
    });
    expect(user.displayName).toBeUndefined();
    expect(user.bio).toBeUndefined();
  });
});
