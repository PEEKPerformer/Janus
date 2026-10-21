import type { Post } from "../../core/model";
import {
  communityIdentity,
  excludedFavorites,
  loadPackCommunities,
  manualPicks,
  resolvePackCommunities,
  resolvePackScope,
} from "../packCommunities";
import {
  hideFromFavorites,
  pinCommunity,
  recordCommunityVisit,
  type FavoriteEntry,
  type VisitInput,
} from "../communityAffinity";
import {
  COMMUNITY_CAP,
  DEFAULT_PACK_PREFS,
  excludeFrequentCommunity,
  getPackPrefs,
  restoreFrequentCommunities,
  setPackPrefs,
  type PackCommunity,
  type PackPrefs,
} from "../packPrefs";
import { buildPackScope, estimatePackTotal, runPack } from "../packer";
import { updateSettings } from "../settingsStore";
import { planSmartPack } from "../packPlanner";
import { clearPack, listPackedItems } from "../offlinePack";

const mockSecure = new Map<string, string>();
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async (k: string) => mockSecure.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => {
    mockSecure.set(k, v);
  }),
  deleteItemAsync: jest.fn(async (k: string) => {
    mockSecure.delete(k);
  }),
}));
jest.mock("../communityPrefs", () => ({
  getCommunitySort: jest.fn(async () => undefined),
}));

const rid = (name: string) => `reddit:www.reddit.com:community:${name}`;
const manual = (name: string): PackCommunity => ({
  id: rid(name),
  handle: `r/${name}`,
  source: "reddit",
});
const fav = (
  name: string,
  over: Partial<FavoriteEntry> = {},
): FavoriteEntry => ({
  id: rid(name),
  source: "reddit",
  instance: "www.reddit.com",
  name,
  handle: `r/${name}`,
  count: 1,
  lastTs: 0,
  pinned: false,
  ...over,
});
const prefs = (over: Partial<PackPrefs> = {}): PackPrefs => ({
  ...DEFAULT_PACK_PREFS,
  ...over,
});
const ids = (list: { id: string }[]) => list.map((c) => c.id);

beforeEach(() => mockSecure.clear());
afterEach(() => clearPack());

describe("resolvePackCommunities (pure)", () => {
  it("is manual picks, then pins, then Frequent — tagged by origin", () => {
    const out = resolvePackCommunities(
      prefs({ communities: [manual("m1"), manual("m2")] }),
      [fav("p1", { pinned: true }), fav("f1"), fav("f2")],
    );
    expect(out.map((c) => [c.handle, c.origin])).toEqual([
      ["r/m1", "manual"],
      ["r/m2", "manual"],
      ["r/p1", "pinned"],
      ["r/f1", "frequent"],
      ["r/f2", "frequent"],
    ]);
  });

  it("puts pins ahead of frequent even if handed out of order", () => {
    const out = resolvePackCommunities(prefs(), [
      fav("f1"),
      fav("p1", { pinned: true }),
    ]);
    expect(ids(out)).toEqual([rid("p1"), rid("f1")]);
  });

  it("is manual-only when Include my frequent communities is off", () => {
    const out = resolvePackCommunities(
      prefs({ communities: [manual("m1")], includeFrequent: false }),
      [fav("f1"), fav("p1", { pinned: true })],
    );
    expect(ids(out)).toEqual([rid("m1")]);
  });

  it("de-dupes a favorite that's already a manual pick (no auto slot used)", () => {
    const out = resolvePackCommunities(
      prefs({ communities: [manual("a")], frequentLimit: 3 }),
      [fav("a"), fav("b"), fav("c"), fav("d")],
    );
    expect(out.map((c) => [c.id, c.origin])).toEqual([
      [rid("a"), "manual"],
      [rid("b"), "frequent"],
      [rid("c"), "frequent"],
      [rid("d"), "frequent"],
    ]);
  });

  it("de-dupes cross-instance twins by federated address", () => {
    // linux@lemmy.ml read through lemmy.world vs. lemmy.ml: two ids, one community.
    const viaWorld: PackCommunity = {
      id: "lemmy:lemmy.world:community:55",
      handle: "linux@lemmy.ml",
      source: "lemmy",
    };
    const viaHome = fav("x", {
      id: "lemmy:lemmy.ml:community:9",
      source: "lemmy",
      instance: "lemmy.ml",
      handle: "linux",
    });
    expect(communityIdentity(viaWorld)).toBe(communityIdentity(viaHome));
    const out = resolvePackCommunities(prefs({ communities: [viaWorld] }), [
      viaHome,
    ]);
    expect(ids(out)).toEqual([viaWorld.id]);
  });

  it("skips excluded favorites and lets the next one take the slot", () => {
    const out = resolvePackCommunities(
      prefs({ frequentLimit: 3, excludedFrequent: [rid("b")] }),
      [fav("a"), fav("b"), fav("c"), fav("d")],
    );
    expect(ids(out)).toEqual([rid("a"), rid("c"), rid("d")]);
  });

  it("an exclusion covers the community's cross-instance twin", () => {
    const a = fav("a", {
      id: "lemmy:lemmy.ml:community:1",
      source: "lemmy",
      handle: "linux",
    });
    const twin = fav("b", {
      id: "lemmy:lemmy.world:community:2",
      source: "lemmy",
      handle: "linux@lemmy.ml",
    });
    const out = resolvePackCommunities(prefs({ excludedFrequent: [a.id] }), [
      a,
      twin,
      fav("c"),
    ]);
    expect(ids(out)).toEqual([rid("c")]);
  });

  it("an excluded community that's also a manual pick still packs", () => {
    const out = resolvePackCommunities(
      prefs({ communities: [manual("a")], excludedFrequent: [rid("a")] }),
      [fav("a")],
    );
    expect(out).toEqual([{ ...manual("a"), origin: "manual" }]);
  });

  it("frequentLimit bounds pins + frequent together (pins first)", () => {
    const out = resolvePackCommunities(prefs({ frequentLimit: 3 }), [
      fav("p1", { pinned: true }),
      fav("p2", { pinned: true }),
      fav("f1"),
      fav("f2"),
    ]);
    expect(ids(out)).toEqual([rid("p1"), rid("p2"), rid("f1")]);
  });

  it("respects COMMUNITY_CAP, cutting auto entries before manual ones", () => {
    const many = Array.from({ length: 11 }, (_, i) => manual(`m${i}`));
    const out = resolvePackCommunities(
      prefs({ communities: many, frequentLimit: 10 }),
      [fav("f1"), fav("f2"), fav("f3")],
    );
    expect(out).toHaveLength(COMMUNITY_CAP);
    expect(out.filter((c) => c.origin === "manual")).toHaveLength(11);
    expect(out[11].id).toBe(rid("f1"));
  });

  it("excludedFavorites / manualPicks helpers", () => {
    expect(
      ids(
        excludedFavorites(prefs({ excludedFrequent: [rid("b"), rid("zz")] }), [
          fav("a"),
          fav("b"),
        ]),
      ),
    ).toEqual([rid("b")]);
    expect(
      manualPicks([
        { ...manual("a"), origin: "manual" },
        { ...manual("b"), origin: "frequent" },
      ]),
    ).toEqual([manual("a")]);
  });
});

describe("pack prefs: frequent fields", () => {
  const raw = () =>
    (
      globalThis as unknown as {
        __mmkvById: Map<string, Map<string, string>>;
      }
    ).__mmkvById.get("janus.packPrefs.v1")!;

  it("defaults: on, 6, nothing excluded", () => {
    expect(getPackPrefs()).toMatchObject({
      includeFrequent: true,
      frequentLimit: 6,
      excludedFrequent: [],
    });
  });

  it("coerces prefs stored before the feature to includeFrequent ON", () => {
    setPackPrefs({}); // materialise the store
    raw().set(
      "prefs",
      JSON.stringify({ readLater: false, communities: [manual("m")] }),
    );
    const p = getPackPrefs();
    expect(p.includeFrequent).toBe(true);
    expect(p.frequentLimit).toBe(6);
    expect(p.excludedFrequent).toEqual([]);
    expect(p.readLater).toBe(false); // the rest of the old prefs survive
    expect(p.communities).toEqual([manual("m")]);
  });

  it("keeps an explicit off, and repairs garbage values", () => {
    setPackPrefs({});
    raw().set(
      "prefs",
      JSON.stringify({
        includeFrequent: false,
        frequentLimit: 7,
        excludedFrequent: ["a", 3, null, "b"],
      }),
    );
    const p = getPackPrefs();
    expect(p.includeFrequent).toBe(false);
    expect(p.frequentLimit).toBe(6);
    expect(p.excludedFrequent).toEqual(["a", "b"]);
    raw().set("prefs", JSON.stringify({ includeFrequent: "yes" }));
    expect(getPackPrefs().includeFrequent).toBe(true);
  });

  it("excludes and restores (one, or all)", () => {
    excludeFrequentCommunity("a");
    excludeFrequentCommunity("b");
    excludeFrequentCommunity("a"); // no duplicate; moves to the front
    expect(getPackPrefs().excludedFrequent).toEqual(["a", "b"]);
    restoreFrequentCommunities("a");
    expect(getPackPrefs().excludedFrequent).toEqual(["b"]);
    excludeFrequentCommunity("c");
    restoreFrequentCommunities();
    expect(getPackPrefs().excludedFrequent).toEqual([]);
  });
});

describe("loadPackCommunities / resolvePackScope (fresh from favorites)", () => {
  const input = (name: string): VisitInput => ({
    id: rid(name),
    source: "reddit",
    instance: "www.reddit.com",
    name,
    handle: `r/${name}`,
  });
  const NOW = 10_000_000;
  const visit = async (name: string, times: number) => {
    for (let i = 0; i < times; i++)
      await recordCommunityVisit(input(name), NOW);
  };

  it("follows your habits: re-ranks on every call", async () => {
    await visit("a", 3);
    await visit("b", 1);
    const p = prefs({ frequentLimit: 3 });
    expect(ids(await loadPackCommunities(p, NOW))).toEqual([
      rid("a"),
      rid("b"),
    ]);
    await visit("c", 5);
    expect(ids(await loadPackCommunities(p, NOW))).toEqual([
      rid("c"),
      rid("a"),
      rid("b"),
    ]);
  });

  it("honours Hide from Frequent, and includes pins as auto entries", async () => {
    await visit("a", 3);
    await visit("b", 2);
    await hideFromFavorites(rid("a"));
    await pinCommunity(input("p"), NOW);
    const out = await loadPackCommunities(prefs(), NOW);
    expect(out.map((c) => [c.id, c.origin])).toEqual([
      [rid("p"), "pinned"],
      [rid("b"), "frequent"],
    ]);
  });

  it("follows Hide NSFW from Frequent: NSFW frequents don't auto-pack, picks and pins do", async () => {
    for (let i = 0; i < 4; i++)
      await recordCommunityVisit({ ...input("lewd"), nsfw: true }, NOW);
    await recordCommunityVisit({ ...input("lewder"), nsfw: true }, NOW);
    await visit("tame", 1);
    await pinCommunity({ ...input("pinnedlewd"), nsfw: true }, NOW);
    const p = prefs({ communities: [manual("lewder")] });
    // Default (setting on): only the SFW frequent auto-packs; the manual
    // pick and the explicit pin stay even though they're NSFW.
    expect(
      (await loadPackCommunities(p, NOW)).map((c) => [c.id, c.origin]),
    ).toEqual([
      [rid("lewder"), "manual"],
      [rid("pinnedlewd"), "pinned"],
      [rid("tame"), "frequent"],
    ]);
    // Setting off: the NSFW frequent is back, ranked first.
    await updateSettings({ hideNsfwFromFrequent: false });
    expect(ids(await loadPackCommunities(p, NOW))).toEqual([
      rid("lewder"),
      rid("pinnedlewd"),
      rid("lewd"),
      rid("tame"),
    ]);
    // Global Hide NSFW posts wins over the per-list setting.
    await updateSettings({ hideNsfw: true });
    expect(ids(await loadPackCommunities(p, NOW))).not.toContain(rid("lewd"));
  });

  it("loads enough favorites that exclusions can't starve the limit", async () => {
    for (let i = 0; i < 12; i++) await visit(`c${i}`, 20 - i);
    const excluded = Array.from({ length: 8 }, (_, i) => rid(`c${i}`));
    const out = await loadPackCommunities(
      prefs({ frequentLimit: 3, excludedFrequent: excluded }),
      NOW,
    );
    expect(ids(out)).toEqual([rid("c8"), rid("c9"), rid("c10")]);
  });

  it("the pack scope carries the resolved list, so estimates count it", async () => {
    await visit("f", 2);
    const p = prefs({
      communities: [manual("m")],
      readLater: false,
      series: false,
      feedSnapshot: false,
      communityLimit: 10,
    });
    const scope = await resolvePackScope(p, false, NOW);
    expect(ids(scope.communities!)).toEqual([rid("m"), rid("f")]);
    expect(estimatePackTotal(scope)).toBe(20);
    // Without the resolved list, only manual picks would be counted.
    expect(estimatePackTotal(buildPackScope(p, false))).toBe(10);
  });

  it("the smart plan folds in the resolved favorites, but persists manual picks only", async () => {
    await visit("f", 2);
    const resolved = await loadPackCommunities(
      prefs({ communities: [manual("m")] }),
      NOW,
    );
    const plan = planSmartPack({
      budgetMB: 1000,
      favorites: resolved.filter((c) => c.origin !== "manual"),
      current: resolved.filter((c) => c.origin === "manual"),
      readLaterCount: 0,
      seriesCount: 0,
      savedSources: 0,
      perThread: { text: 45_000, images: 300_000, learned: false },
    });
    expect(ids(plan.communities)).toEqual([rid("m"), rid("f")]);
    expect(manualPicks(plan.communities)).toEqual([manual("m")]);
  });

  it("packs manual picks before auto ones, so the budget drops favorites first", async () => {
    await visit("f", 2);
    const post = (n: string, community: string): Post =>
      ({
        id: `reddit:www.reddit.com:post:${n}`,
        dedupKey: `reddit:${n}`,
        source: "reddit",
        instance: "www.reddit.com",
        title: n,
        community: { id: rid(community), handle: `r/${community}` },
        commentCount: 1,
        createdAt: 1,
        media: [],
      }) as unknown as Post;
    const reddit = {
      source: "reddit",
      instance: "www.reddit.com",
      capabilities: {
        sorts: { feed: [{ id: "hot" }], comment: [{ id: "top" }] },
      },
      getComments: jest.fn(async () => ({ items: [] })),
      getFeed: jest.fn(async (q: { communityId: string }) => ({
        items: [post(q.communityId.endsWith(":m") ? "pm" : "pf", "x")],
      })),
    } as any;
    const scope = await resolvePackScope(
      prefs({
        communities: [manual("m")],
        readLater: false,
        series: false,
        feedSnapshot: false,
        budgetMB: 0,
        packSort: "hot", // one listing per community
      }),
      false,
      NOW,
    );
    const summary = await runPack({ ...scope, budgetBytes: 1 }, {
      reddit,
      lemmy: reddit,
      adapterForEntity: () => reddit,
      resolveSort: async () => "top",
      prefetchImage: async () => true,
      sleep: async () => {},
      now: () => 1_000,
      paceMs: 0,
    } as any);
    expect(
      reddit.getFeed.mock.calls.map((c: any[]) => c[0].communityId),
    ).toEqual([rid("m"), rid("f")]);
    expect(summary.budgetReached).toBe(true);
    expect(listPackedItems().map((i) => i.id)).toEqual([
      "reddit:www.reddit.com:post:pm",
    ]);
  });
});
