import { buildPackDeps } from "../backgroundPack";
import { DEFAULT_SETTINGS } from "../../app/settingsStore";
import { getPackPrefs } from "../../app/packPrefs";
import type { RequestPriority } from "../../core/requestBudget";

/** Plane Mode packs spend the request budget at the right tier. */
function fakeAdapter(name: string) {
  const tiers: RequestPriority[] = [];
  const adapter = {
    name,
    account: { id: name },
    withPriority(p: RequestPriority) {
      tiers.push(p);
      return { ...adapter, tier: p };
    },
  };
  return { adapter, tiers };
}

describe("buildPackDeps request tier", () => {
  const reddit = fakeAdapter("reddit");
  const lemmy = fakeAdapter("lemmy");
  const ctx = {
    adapters: { reddit: reddit.adapter, lemmy: lemmy.adapter },
    adapterForEntity: () => lemmy.adapter,
    settings: DEFAULT_SETTINGS,
    signedIn: [reddit.adapter],
  } as never;
  const tierOf = (a: unknown) => (a as { tier?: RequestPriority }).tier;

  it("the automatic refresher packs at background priority", () => {
    const deps = buildPackDeps(ctx, getPackPrefs(), {}, "background");
    expect(tierOf(deps.reddit)).toBe("background");
    expect(tierOf(deps.lemmy)).toBe("background");
    expect(
      tierOf(deps.adapterForEntity({ source: "lemmy", instance: "x" })),
    ).toBe("background");
    expect(tierOf(deps.savedSources?.[0])).toBe("background");
  });

  it("the Pack button (the user is watching) packs at visible priority", () => {
    const deps = buildPackDeps(ctx, getPackPrefs());
    expect(tierOf(deps.reddit)).toBe("visible");
    expect(
      tierOf(deps.adapterForEntity({ source: "lemmy", instance: "x" })),
    ).toBe("visible");
  });
});

describe("buildPackDeps filters", () => {
  const community = "reddit:www.reddit.com:community:politics";
  const post = (over: object = {}) =>
    ({
      title: "Post",
      body: {},
      isNSFW: false,
      community: { id: community, handle: "r/politics" },
      author: { id: "reddit:www.reddit.com:user:bob", handle: "u/bob" },
      ...over,
    }) as never;
  const excludeWith = (over: object) => {
    const any = fakeAdapter("any").adapter;
    return buildPackDeps(
      {
        adapters: { reddit: any, lemmy: any },
        adapterForEntity: () => any,
        settings: { ...DEFAULT_SETTINGS, ...over },
      } as never,
      getPackPrefs(),
    ).exclude!;
  };

  it("leaves out what the feed would hide", () => {
    const nsfw = excludeWith({ hideNsfw: true });
    expect(nsfw(post({ isNSFW: true }), { pickedCommunity: false })).toBe(true);
    expect(nsfw(post(), { pickedCommunity: false })).toBe(false);
  });

  it("a community you muted and also picked for the pack keeps its posts", () => {
    const muted = excludeWith({
      filters: {
        keywords: ["spoiler"],
        mutedCommunities: [community],
        mutedUsers: [],
      },
    });
    expect(muted(post(), { pickedCommunity: false })).toBe(true);
    expect(muted(post(), { pickedCommunity: true })).toBe(false);
    expect(
      muted(post({ title: "Spoiler ahead" }), { pickedCommunity: true }),
    ).toBe(true);
  });
});
