import { __resetGqlRegistryForTests } from "../operations";
import { gqlPostFlairs, mapGqlFlairTemplates } from "../reads/flairs";
import { fakeGqlCtx, type FakeRoute } from "../testing/fakeCtx";
import { loadGqlFixture } from "../testing/fixtures";
import { SUBREDDIT_INFO_VARIABLES } from "../vars";

beforeEach(() => __resetGqlRegistryForTests());

/*
 * Both flair ops are public, so their fixtures are live captures: r/pics'
 * templates and r/pcmasterrace's flair settings. GetPostFlairs-pics carries
 * one edited template (marked `_synthetic`, not in r/pics): a mod-only
 * richtext flair, for the filter.
 */
const templates: any[] = JSON.parse(loadGqlFixture("GetPostFlairs-pics")).data
  .subredditInfoById.postFlairTemplates;
const picsInfo = JSON.parse(loadGqlFixture("SubredditInfoByName-pics")).data
  .subredditInfoByName;

/** SubredditInfoByName for r/pics, with these moderator permissions. */
const pics = (modPermissions: unknown = null): FakeRoute => ({
  body: { data: { subredditInfoByName: { ...picsInfo, modPermissions } } },
});
const settings = (postFlairSettings: unknown): FakeRoute => ({
  body: {
    data: {
      subredditInfoByName: { __typename: "Subreddit", postFlairSettings },
    },
  },
});

const PICS_CHOICES = [
  {
    id: "1fd2615c-c9b8-11e5-a106-0e47f9bd707d",
    text: "Backstory",
    backgroundColor: "#FF66AC",
    textColor: "#fff",
  },
  {
    id: "260873e0-c9b8-11e5-be06-0ecbb6f4dd8d",
    text: "Politics",
    backgroundColor: "#0079D3",
    textColor: "#fff",
  },
  {
    id: "9144ca30-b41a-11f0-a5e5-bab1ece82e7c",
    text: "OC",
    backgroundColor: "#2EE619",
    textColor: "#000",
  },
  {
    id: "66cf8d7a-8718-11e9-803a-0e44312dcdb8",
    text: "Misleading Title",
    backgroundColor: undefined,
    textColor: "#000",
  },
  {
    id: "1aaffde0-873d-11e1-a158-12313b08a511",
    text: "r3: gratuitous",
    backgroundColor: "#EA0027",
    textColor: "#fff",
  },
];

describe("mapGqlFlairTemplates", () => {
  it("maps r/pics' templates the way the JSON route maps link_flair_v2 (one synthetic)", () => {
    // The mod-only richtext template is dropped.
    expect(mapGqlFlairTemplates(templates)).toEqual(PICS_CHOICES);
  });

  it("drops templates with no text or id, and a transparent background", () => {
    const base = { id: "t", text: "T", isModOnly: false, textColor: "LIGHT" };
    expect(
      mapGqlFlairTemplates([
        { ...base, text: "" },
        { ...base, text: null },
        { ...base, id: null },
        null,
        { ...base, backgroundColor: "transparent", textColor: "PURPLE" },
      ]),
    ).toEqual([
      { id: "t", text: "T", backgroundColor: undefined, textColor: undefined },
    ]);
  });
});

describe("gqlPostFlairs", () => {
  it("asks the community and its flair settings, then its templates", async () => {
    // Settings from r/pcmasterrace's capture (on, self-assignable), the
    // rest from r/pics'.
    const ctx = fakeGqlCtx({
      responses: {
        SubredditInfoByName: "SubredditInfoByName-pics",
        GetPostFlairSettings: "GetPostFlairSettings-pcmasterrace",
        GetPostFlairs: "GetPostFlairs-pics",
      },
    });
    expect(await gqlPostFlairs(ctx, "pics")).toEqual(PICS_CHOICES);
    expect(ctx.calls).toEqual([
      {
        op: "SubredditInfoByName",
        vars: { ...SUBREDDIT_INFO_VARIABLES, subredditName: "pics" },
      },
      { op: "GetPostFlairSettings", vars: { subredditName: "pics" } },
      { op: "GetPostFlairs", vars: { subredditId: "t5_2qh0u" } },
    ]);
    // The community's status is kept for the session.
    await gqlPostFlairs(ctx, "Pics");
    expect(ctx.calls.map((c) => c.op)).toEqual([
      "SubredditInfoByName",
      "GetPostFlairSettings",
      "GetPostFlairs",
      "GetPostFlairSettings",
      "GetPostFlairs",
    ]);
  });

  it("offers none, with no error, when the community has flair off", async () => {
    for (const off of [
      { isEnabled: false, isSelfAssignable: true },
      null,
      undefined,
    ]) {
      const ctx = fakeGqlCtx({
        responses: {
          SubredditInfoByName: pics(),
          GetPostFlairSettings: settings(off),
        },
      });
      expect(await gqlPostFlairs(ctx, "pics")).toEqual([]);
      expect(ctx.calls.map((c) => c.op)).not.toContain("GetPostFlairs");
    }
    const unknown = fakeGqlCtx({
      responses: {
        SubredditInfoByName: pics(),
        GetPostFlairSettings: { body: { data: { subredditInfoByName: null } } },
      },
    });
    expect(await gqlPostFlairs(unknown, "pics")).toEqual([]);
  });

  it("offers moderator-assigned flair only to a moderator who may edit it", async () => {
    const modOnly = settings({ isEnabled: true, isSelfAssignable: false });
    const member = fakeGqlCtx({
      responses: { SubredditInfoByName: pics(), GetPostFlairSettings: modOnly },
    });
    expect(await gqlPostFlairs(member, "pics")).toEqual([]);

    for (const perms of [
      { isAllAllowed: true },
      { isFlairEditingAllowed: true },
    ]) {
      const mod = fakeGqlCtx({
        account: "me",
        responses: {
          SubredditInfoByName: pics(perms),
          GetPostFlairSettings: modOnly,
          GetPostFlairs: "GetPostFlairs-pics",
        },
      });
      // Mod-only templates still stay out, as on the JSON route.
      expect(await gqlPostFlairs(mod, "pics")).toEqual(PICS_CHOICES);
    }
  });

  it("offers none for a community that isn't there or can't be read", async () => {
    for (const info of [
      "SubredditInfoByName-nonexistent",
      "SubredditInfoByName-banned",
      "SubredditInfoByName-quarantined",
    ]) {
      const ctx = fakeGqlCtx({
        responses: {
          SubredditInfoByName: info,
          GetPostFlairSettings: "GetPostFlairSettings-pcmasterrace",
        },
      });
      expect(await gqlPostFlairs(ctx, "x")).toEqual([]);
      expect(ctx.calls.map((c) => c.op)).not.toContain("GetPostFlairs");
    }
  });

  it("offers none when the templates come back null", async () => {
    const ctx = fakeGqlCtx({
      responses: {
        SubredditInfoByName: pics(),
        GetPostFlairSettings: "GetPostFlairSettings-pcmasterrace",
        GetPostFlairs: { body: { data: { subredditInfoById: null } } },
      },
    });
    expect(await gqlPostFlairs(ctx, "pics")).toEqual([]);
  });
});
