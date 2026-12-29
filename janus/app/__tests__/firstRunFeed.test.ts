import type { SourceAdapter } from "../../core/adapter";
import {
  aiHeroEligible,
  connectivityEmptyCopy,
  feedPoolFor,
  pickPromo,
  reconcileStarterPicks,
  starterHomeFor,
  starterLemmyExtraFor,
  STARTER_GROUP_ID,
  type PromoInputs,
} from "../firstRunFeed";

const adapter = (source: "reddit" | "lemmy", instance: string, guest = true) =>
  ({ source, instance, account: { isGuest: guest } }) as SourceAdapter;

describe("feedPoolFor", () => {
  const lemmies = [adapter("lemmy", "hexbear.net")];
  it("leaves a signed-out Reddit out of All", () => {
    expect(feedPoolFor("all", adapter("reddit", "r"), lemmies)).toEqual(
      lemmies,
    );
  });
  it("keeps a signed-in Reddit in All", () => {
    const r = adapter("reddit", "r", false);
    expect(feedPoolFor("all", r, lemmies)).toEqual([r, ...lemmies]);
  });
  it("still tries Reddit when its scope is chosen explicitly", () => {
    const r = adapter("reddit", "r");
    expect(feedPoolFor("reddit", r, lemmies)).toEqual([r]);
    expect(feedPoolFor("lemmy", r, lemmies)).toEqual(lemmies);
  });
  it("never returns an empty pool", () => {
    const r = adapter("reddit", "r");
    expect(feedPoolFor("all", r, [])).toEqual([r]);
  });
});

function inputs(over: Partial<PromoInputs> = {}): PromoInputs {
  return {
    isCommunityRoute: false,
    scope: "all",
    approvalReady: false,
    galleryOfferVisible: false,
    redditIsGuest: false,
    addRedditSeen: false,
    finishSetupSeen: false,
    aiHeroSeen: false,
    pangramPhase: "none",
    longPressTipSeen: false,
    firstRun: {
      status: "done",
      launchesSinceDone: 0,
      choices: { sources: "both", picks: [], aiLens: "later" },
    },
    ...over,
  };
}

describe("pickPromo", () => {
  it("keeps approval and gallery first", () => {
    expect(
      pickPromo(
        inputs({
          approvalReady: true,
          galleryOfferVisible: true,
          redditIsGuest: true,
        }),
      ),
    ).toBe("approval");
    expect(
      pickPromo(inputs({ galleryOfferVisible: true, redditIsGuest: true })),
    ).toBe("gallery");
  });

  it("offers Add Reddit to a guest once, unless they chose Lemmy only", () => {
    expect(pickPromo(inputs({ redditIsGuest: true }))).toBe("addReddit");
    expect(
      pickPromo(inputs({ redditIsGuest: true, addRedditSeen: true })),
    ).toBe(null);
    expect(
      pickPromo(
        inputs({
          redditIsGuest: true,
          firstRun: {
            status: "done",
            launchesSinceDone: 0,
            choices: { sources: "lemmy", picks: [] },
          },
        }),
      ),
    ).toBeNull();
    expect(
      pickPromo(inputs({ redditIsGuest: true, scope: "lemmy" })),
    ).toBeNull();
    expect(
      pickPromo(inputs({ redditIsGuest: true, isCommunityRoute: true })),
    ).toBeNull();
    // One community (or a Hacker News list) opened in the root feed.
    expect(
      pickPromo(inputs({ redditIsGuest: true, oneCommunity: true })),
    ).toBeNull();
  });

  it("existing (legacy) guests see Add Reddit too", () => {
    expect(
      pickPromo(
        inputs({
          redditIsGuest: true,
          firstRun: {
            status: "legacy",
            launchesSinceDone: 5,
            choices: { sources: "both", picks: [] },
          },
        }),
      ),
    ).toBe("addReddit");
  });

  it("finish-setup only after the forced skip", () => {
    const forced = inputs({
      firstRun: {
        status: "skipped",
        forcedSkip: true,
        launchesSinceDone: 0,
        choices: { sources: "both", picks: [] },
      },
    });
    expect(pickPromo(forced)).toBe("finishSetup");
    expect(pickPromo({ ...forced, finishSetupSeen: true })).toBeNull();
    expect(
      pickPromo(
        inputs({
          firstRun: {
            status: "skipped",
            launchesSinceDone: 0,
            choices: { sources: "both", picks: [] },
          },
        }),
      ),
    ).toBeNull();
  });

  it("first onboarded session is clean: no hero, no tip", () => {
    expect(pickPromo(inputs())).toBeNull();
  });

  it("tip from the second launch; hero for 'later' from the third", () => {
    const at = (n: number, aiLens?: "setup" | "later" | "no") =>
      inputs({
        firstRun: {
          status: "done",
          launchesSinceDone: n,
          choices: { sources: "both", picks: [], aiLens },
        },
      });
    expect(pickPromo(at(1, "later"))).toBe("tip");
    expect(pickPromo(at(3, "later"))).toBe("aiHero");
    expect(pickPromo(at(3, "no"))).toBe("tip");
    expect(pickPromo(at(9, "setup"))).toBe("tip");
    expect(pickPromo({ ...at(3, "later"), pangramPhase: "downloading" })).toBe(
      "tip",
    );
  });

  it("legacy installs keep today's hero and tip", () => {
    const legacy = inputs({
      firstRun: {
        status: "legacy",
        launchesSinceDone: 0,
        choices: { sources: "both", picks: [] },
      },
    });
    expect(aiHeroEligible(legacy)).toBe(true);
    expect(pickPromo(legacy)).toBe("aiHero");
    expect(pickPromo({ ...legacy, aiHeroSeen: true })).toBe("tip");
  });
});

describe("starterHomeFor", () => {
  const picks = [
    { source: "lemmy" as const, instance: "lemmy.ml", name: "memes" },
  ];
  const base = {
    mode: "subscribed",
    signedInAnywhere: false,
    picks,
    groups: [],
    groupsLoaded: false,
  };
  it("seeds from the MMKV picks before groups load", () => {
    expect(starterHomeFor(base)).toMatchObject({
      id: STARTER_GROUP_ID,
      name: "Your communities",
      members: picks,
    });
  });
  it("prefers the saved (editable) group once loaded", () => {
    const saved = { id: STARTER_GROUP_ID, name: "Mine", members: picks };
    expect(
      starterHomeFor({ ...base, groups: [saved], groupsLoaded: true }),
    ).toBe(saved);
  });
  it("no starter home once the group was deleted, when signed in, or in All", () => {
    expect(starterHomeFor({ ...base, groupsLoaded: true })).toBeNull();
    expect(starterHomeFor({ ...base, signedInAnywhere: true })).toBeNull();
    expect(starterHomeFor({ ...base, mode: "all" })).toBeNull();
    expect(starterHomeFor({ ...base, picks: [] })).toBeNull();
  });
});

describe("connectivityEmptyCopy", () => {
  it("names the unreachable home and offers another instance", () => {
    expect(
      connectivityEmptyCopy({
        isConnectivityError: true,
        offline: false,
        homeInstance: "hexbear.net",
      }),
    ).toMatchObject({
      icon: "cloud-offline-outline",
      title: "Can't reach hexbear.net right now",
      switchLabel: "Try another instance",
    });
  });
  it("defers to the existing UI for other errors and when offline", () => {
    expect(
      connectivityEmptyCopy({ isConnectivityError: false, offline: false }),
    ).toBeNull();
    expect(
      connectivityEmptyCopy({ isConnectivityError: true, offline: true }),
    ).toBeNull();
  });
});

describe("reconcileStarterPicks (review: stale starter picks)", () => {
  const a = { source: "lemmy" as const, instance: "lemmy.ml", name: "memes" };
  const b = { source: "lemmy" as const, instance: "hexbear.net", name: "news" };
  const starter = (members: (typeof a)[]) => ({
    id: STARTER_GROUP_ID,
    name: "Your communities",
    members,
  });
  it("mirrors an edited or emptied starter into the picks", () => {
    expect(
      reconcileStarterPicks({ picks: [a, b], groups: [starter([b])] }),
    ).toEqual([b]);
    expect(
      reconcileStarterPicks({ picks: [a], groups: [starter([])] }),
    ).toEqual([]);
  });
  it("clears the picks once groups load without a starter", () => {
    expect(reconcileStarterPicks({ picks: [a], groups: [] })).toEqual([]);
  });
  it("null when already in step", () => {
    expect(
      reconcileStarterPicks({
        picks: [{ ...a, name: "MEMES" }],
        groups: [starter([a])],
      }),
    ).toBeNull();
    expect(reconcileStarterPicks({ picks: [], groups: [] })).toBeNull();
  });
});

describe("starterLemmyExtraFor (review: Lemmy guest picks hidden with Reddit signed in)", () => {
  const lemmy = {
    source: "lemmy" as const,
    instance: "lemmy.ml",
    name: "memes",
  };
  const reddit = { source: "reddit" as const, name: "pics" };
  const base = {
    mode: "subscribed",
    scope: "all" as const,
    redditSignedIn: true,
    lemmySignedIn: false,
    picks: [lemmy, reddit],
    groups: [],
    groupsLoaded: false,
  };
  it("merges the starter's Lemmy picks into Reddit's Subscribed feed", () => {
    expect(starterLemmyExtraFor(base)).toMatchObject({
      id: STARTER_GROUP_ID,
      members: [lemmy],
    });
  });
  it("doesn't apply with a Lemmy account, signed out of Reddit, or outside All/Subscribed", () => {
    expect(starterLemmyExtraFor({ ...base, lemmySignedIn: true })).toBeNull();
    expect(starterLemmyExtraFor({ ...base, redditSignedIn: false })).toBeNull();
    expect(starterLemmyExtraFor({ ...base, scope: "reddit" })).toBeNull();
    expect(starterLemmyExtraFor({ ...base, mode: "all" })).toBeNull();
    expect(
      starterLemmyExtraFor({ ...base, groupsLoaded: true }), // deleted
    ).toBeNull();
  });
});

describe("connectivityEmptyCopy — specific targets", () => {
  it("names a community's own host, without the instance switch", () => {
    const c = connectivityEmptyCopy({
      isConnectivityError: true,
      offline: false,
      communityHost: "lemmy.world",
    });
    expect(c?.title).toBe("Can't reach lemmy.world right now");
    expect(c?.switchLabel).toBeUndefined();
  });
  it("a multi-instance Lemmy pool doesn't blame only the home", () => {
    const c = connectivityEmptyCopy({
      isConnectivityError: true,
      offline: false,
      homeInstance: "hexbear.net",
      lemmyPoolSize: 2,
    });
    expect(c?.title).toBe("Can't reach your Lemmy instances right now");
    expect(c?.switchLabel).toBe("Try another instance");
  });
});
