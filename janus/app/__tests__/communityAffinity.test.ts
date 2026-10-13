import {
  rankVisits,
  recordCommunityVisit,
  loadFavorites,
  pinCommunity,
  unpinCommunity,
  removeFavorite,
  hideFromFavorites,
  isPinned,
  unhideFavorite,
  loadPinnedAndFrequent,
  backfillCommunityNsfw,
  frequentHidesNsfw,
  type CommunityVisit,
  type VisitInput,
} from "../communityAffinity";
import { updateSettings } from "../settingsStore";
import { createMMKV } from "react-native-mmkv";
import * as SecureStore from "expo-secure-store";

const mockStore = new Map<string, string>();
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async (k: string) => mockStore.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => {
    mockStore.set(k, v);
  }),
  deleteItemAsync: jest.fn(async (k: string) => {
    mockStore.delete(k);
  }),
}));

const WEEK = 1000 * 60 * 60 * 24 * 7;

function visit(id: string, count: number, lastTs: number): CommunityVisit {
  return {
    id,
    source: "lemmy",
    instance: "lemmy.ml",
    name: id,
    handle: id,
    count,
    lastTs,
  };
}

beforeEach(() => mockStore.clear());

describe("rankVisits", () => {
  it("ranks by frequency when recency is equal", () => {
    const now = 1_000_000;
    const ranked = rankVisits(
      [visit("a", 2, now), visit("b", 5, now), visit("c", 1, now)],
      now,
    );
    expect(ranked.map((v) => v.id)).toEqual(["b", "a", "c"]);
  });

  it("decays stale communities below fresher ones", () => {
    const now = 10 * WEEK;
    // 'old' has more visits but is 3 half-lives stale; 'fresh' is recent.
    const old = visit("old", 6, now - 3 * WEEK); // 6 * 0.125 = 0.75
    const fresh = visit("fresh", 1, now); // 1 * 1 = 1
    const ranked = rankVisits([old, fresh], now);
    expect(ranked[0].id).toBe("fresh");
  });

  it("limits to the top N", () => {
    const now = 0;
    const many = Array.from({ length: 20 }, (_, i) => visit(`c${i}`, i, now));
    expect(rankVisits(many, now, 5)).toHaveLength(5);
  });
});

describe("recordCommunityVisit + loadFavorites", () => {
  it("accumulates counts across visits and surfaces the most-used", async () => {
    const t0 = 1_000_000;
    await recordCommunityVisit(
      {
        id: "x",
        source: "reddit",
        instance: "www.reddit.com",
        name: "privacy",
        handle: "r/privacy",
      },
      t0,
    );
    await recordCommunityVisit(
      {
        id: "x",
        source: "reddit",
        instance: "www.reddit.com",
        name: "privacy",
        handle: "r/privacy",
      },
      t0 + 1000,
    );
    await recordCommunityVisit(
      {
        id: "y",
        source: "lemmy",
        instance: "hexbear.net",
        name: "technology",
        handle: "technology",
      },
      t0 + 2000,
    );

    const favs = await loadFavorites(t0 + 3000);
    expect(favs[0].id).toBe("x"); // 2 visits beats 1
    expect(favs[0].count).toBe(2);
    expect(favs.map((f) => f.id).sort()).toEqual(["x", "y"]);
  });

  it("updates the snapshot (icon/name) on re-visit", async () => {
    await recordCommunityVisit(
      {
        id: "z",
        source: "lemmy",
        instance: "lemmy.ml",
        name: "old",
        handle: "old",
      },
      1,
    );
    await recordCommunityVisit(
      {
        id: "z",
        source: "lemmy",
        instance: "lemmy.ml",
        name: "new",
        handle: "new",
        icon: "http://i/x.png",
      },
      2,
    );
    const favs = await loadFavorites(3);
    expect(favs[0].name).toBe("new");
    expect(favs[0].icon).toBe("http://i/x.png");
    expect(favs[0].count).toBe(2);
  });
});

function input(id: string, source: "reddit" | "lemmy" = "lemmy"): VisitInput {
  return {
    id,
    source,
    instance: source === "reddit" ? "www.reddit.com" : "lemmy.ml",
    name: id,
    handle: id,
  };
}

describe("manual favorites (pin / remove)", () => {
  it("pins a community to the top, ahead of more-used auto picks", async () => {
    const now = 1_000_000;
    // 'busy' has real usage; 'pinned' has none but is manually pinned.
    await recordCommunityVisit(input("busy"), now);
    await recordCommunityVisit(input("busy"), now + 1);
    await pinCommunity(input("pinned", "reddit"), now + 2);

    const favs = await loadFavorites(now + 3);
    expect(favs[0].id).toBe("pinned");
    expect(favs[0].pinned).toBe(true);
    expect(favs.find((f) => f.id === "busy")?.pinned).toBe(false);
    expect(await isPinned("pinned")).toBe(true);
  });

  it("a pinned community appears even with zero visits", async () => {
    await pinCommunity(input("fresh"), 5);
    const favs = await loadFavorites(10);
    expect(favs.map((f) => f.id)).toContain("fresh");
  });

  it("does not duplicate a community that is both visited and pinned", async () => {
    const now = 2_000;
    await recordCommunityVisit(input("dup"), now);
    await pinCommunity(input("dup"), now + 1);
    const favs = await loadFavorites(now + 2);
    expect(favs.filter((f) => f.id === "dup")).toHaveLength(1);
    expect(favs.find((f) => f.id === "dup")?.pinned).toBe(true);
  });

  it("unpin drops the pin but keeps the auto entry if still used", async () => {
    const now = 3_000;
    await recordCommunityVisit(input("keep"), now);
    await pinCommunity(input("keep"), now + 1);
    await unpinCommunity("keep");
    const favs = await loadFavorites(now + 2);
    const entry = favs.find((f) => f.id === "keep");
    expect(entry).toBeDefined();
    expect(entry?.pinned).toBe(false);
    expect(await isPinned("keep")).toBe(false);
  });

  it("removeFavorite hides an auto pick from the list", async () => {
    const now = 4_000;
    await recordCommunityVisit(input("gone"), now);
    expect((await loadFavorites(now + 1)).map((f) => f.id)).toContain("gone");
    await removeFavorite("gone");
    expect((await loadFavorites(now + 2)).map((f) => f.id)).not.toContain(
      "gone",
    );
  });

  it("removeFavorite removes a pinned community too", async () => {
    await pinCommunity(input("byebye"), 1);
    await removeFavorite("byebye");
    const favs = await loadFavorites(2);
    expect(favs.map((f) => f.id)).not.toContain("byebye");
    expect(await isPinned("byebye")).toBe(false);
  });

  it("re-pinning a removed community brings it back (un-hides)", async () => {
    const now = 5_000;
    await recordCommunityVisit(input("back"), now);
    await hideFromFavorites("back");
    expect((await loadFavorites(now + 1)).map((f) => f.id)).not.toContain(
      "back",
    );
    await pinCommunity(input("back"), now + 2);
    const favs = await loadFavorites(now + 3);
    expect(favs.map((f) => f.id)).toContain("back");
    expect(favs.find((f) => f.id === "back")?.pinned).toBe(true);
  });
});

describe("storage migration (Keychain → MMKV, D31)", () => {
  it("moves legacy SecureStore lists into MMKV once and deletes the Keychain copy", async () => {
    const legacyVisit = visit("legacy", 3, 1_000);
    mockStore.set("janus.communityVisits.v1", JSON.stringify([legacyVisit]));
    mockStore.set(
      "janus.pinnedCommunities.v1",
      JSON.stringify([visit("pinnedOld", 0, 1)]),
    );
    mockStore.set("janus.hiddenFavorites.v1", JSON.stringify(["gone"]));

    const favs = await loadFavorites(2_000);
    expect(favs.map((f) => f.id)).toEqual(["pinnedOld", "legacy"]);
    expect(mockStore.size).toBe(0); // Keychain copies removed

    // Later writes land in MMKV and never touch the Keychain again.
    await recordCommunityVisit(input("fresh"), 3_000);
    expect(mockStore.size).toBe(0);
    expect((await loadFavorites(3_001)).map((f) => f.id)).toContain("fresh");
  });

  it("a Keychain read error doesn't mark the migration done (next call retries)", async () => {
    mockStore.set(
      "janus.pinnedCommunities.v1",
      JSON.stringify([visit("pinnedOld", 0, 1)]),
    );
    const get = SecureStore.getItemAsync as jest.Mock;
    const real = get.getMockImplementation()!;
    let failed = false;
    get.mockImplementation(async (k: string) => {
      if (k === "janus.pinnedCommunities.v1" && !failed) {
        failed = true;
        throw new Error("keychain locked");
      }
      return real(k);
    });
    // This session misses the list it couldn't read…
    expect((await loadFavorites(2_000)).map((f) => f.id)).not.toContain(
      "pinnedOld",
    );
    expect(mockStore.has("janus.pinnedCommunities.v1")).toBe(true);
    // …but the next call retries, and the pins come over.
    const favs = await loadFavorites(2_001);
    expect(favs.map((f) => f.id)).toContain("pinnedOld");
    expect(mockStore.size).toBe(0);
    get.mockImplementation(real);
  });

  it("unhideFavorite undoes a hide", async () => {
    await recordCommunityVisit(input("back2"), 10);
    await hideFromFavorites("back2");
    expect((await loadFavorites(11)).map((f) => f.id)).not.toContain("back2");
    await unhideFavorite("back2");
    expect((await loadFavorites(12)).map((f) => f.id)).toContain("back2");
  });

  it("loadPinnedAndFrequent splits pins from auto picks", async () => {
    await recordCommunityVisit(input("auto"), 10);
    await pinCommunity(input("mine"), 11);
    const { pinned, frequent } = await loadPinnedAndFrequent(12);
    expect(pinned.map((f) => f.id)).toEqual(["mine"]);
    expect(frequent.map((f) => f.id)).toEqual(["auto"]);
  });
});

describe("NSFW communities and Frequent", () => {
  const nsfwInput = (id: string, nsfw?: boolean, postNsfw?: boolean) => ({
    ...input(id),
    ...(nsfw !== undefined && { nsfw }),
    ...(postNsfw !== undefined && { postNsfw }),
  });
  const stored = async (id: string) =>
    (await loadFavorites(100, 50, { excludeNsfw: false })).find(
      (f) => f.id === id,
    );
  const frequentIds = async (now = 100) =>
    (await loadPinnedAndFrequent(now, 10)).frequent.map((f) => f.id);

  it("records the community-level flag with the visit", async () => {
    await recordCommunityVisit(nsfwInput("lewd", true), 1);
    await recordCommunityVisit(nsfwInput("tame", false), 1);
    expect((await stored("lewd"))?.nsfw).toBe(true);
    expect((await stored("tame"))?.nsfw).toBe(false);
    // The transient post hint is never persisted.
    expect(await stored("lewd")).not.toHaveProperty("postNsfw");
  });

  it("an unknown flag doesn't erase a known one", async () => {
    await recordCommunityVisit(nsfwInput("lewd", true), 1);
    await recordCommunityVisit(nsfwInput("lewd"), 2);
    expect((await stored("lewd"))?.nsfw).toBe(true);
  });

  it("infers from an NSFW post only when the community flag is unknown", async () => {
    // Community says SFW: an NSFW post in it doesn't flip that.
    await recordCommunityVisit(nsfwInput("pics", false, true), 1);
    expect((await stored("pics"))?.nsfw).toBe(false);
    // Unknown community + NSFW post → inferred NSFW…
    await recordCommunityVisit(nsfwInput("mystery", undefined, true), 1);
    expect(await stored("mystery")).toMatchObject({
      nsfw: true,
      nsfwInferred: true,
    });
    // …sticky across unknown visits with SFW posts…
    await recordCommunityVisit(nsfwInput("mystery", undefined, false), 2);
    expect((await stored("mystery"))?.nsfw).toBe(true);
    // …and replaced by the community's own flag when one arrives.
    await recordCommunityVisit(nsfwInput("mystery", false, true), 3);
    const after = await stored("mystery");
    expect(after?.nsfw).toBe(false);
    expect(after).not.toHaveProperty("nsfwInferred");
  });

  it("Frequent leaves NSFW communities out by default", async () => {
    await recordCommunityVisit(nsfwInput("lewd", true), 50);
    await recordCommunityVisit(nsfwInput("lewd", true), 51);
    await recordCommunityVisit(nsfwInput("tame", false), 50);
    await recordCommunityVisit(nsfwInput("unknown"), 50);
    // Unknown (pre-flag) entries aren't treated as NSFW. tame and unknown tie
    // exactly (one visit each at t=50), so their relative order is the stored
    // (recording) order, not a ranking fact: compare as a set.
    expect((await frequentIds()).sort()).toEqual(["tame", "unknown"]);
    expect((await loadFavorites(100)).map((f) => f.id)).not.toContain("lewd");
  });

  it("includes them with Hide NSFW from Frequent off", async () => {
    await updateSettings({ hideNsfwFromFrequent: false, hideNsfw: false });
    await recordCommunityVisit(nsfwInput("lewd", true), 50);
    await recordCommunityVisit(nsfwInput("tame", false), 40);
    expect(await frequentIds()).toEqual(["lewd", "tame"]);
    await updateSettings({ hideNsfwFromFrequent: true });
    expect(await frequentIds()).toEqual(["tame"]);
  });

  it("the global Hide NSFW posts excludes them regardless", async () => {
    await updateSettings({ hideNsfwFromFrequent: false, hideNsfw: true });
    await recordCommunityVisit(nsfwInput("lewd", true), 50);
    expect(await frequentIds()).toEqual([]);
    expect(
      frequentHidesNsfw({ hideNsfw: true, hideNsfwFromFrequent: false }),
    ).toBe(true);
    expect(
      frequentHidesNsfw({ hideNsfw: false, hideNsfwFromFrequent: true }),
    ).toBe(true);
    expect(
      frequentHidesNsfw({ hideNsfw: false, hideNsfwFromFrequent: false }),
    ).toBe(false);
    await updateSettings({ hideNsfwFromFrequent: true, hideNsfw: false });
  });

  it("keeps a pinned NSFW community (explicit choice)", async () => {
    await recordCommunityVisit(nsfwInput("lewd", true), 50);
    await pinCommunity(nsfwInput("lewd", true), 51);
    await updateSettings({ hideNsfw: true });
    const { pinned, frequent } = await loadPinnedAndFrequent(100, 10);
    expect(pinned.map((f) => f.id)).toEqual(["lewd"]);
    expect(frequent).toEqual([]);
    await updateSettings({ hideNsfw: false });
  });

  it("an explicit excludeNsfw option overrides settings", async () => {
    await recordCommunityVisit(nsfwInput("lewd", true), 50);
    const ids = async (excludeNsfw: boolean) =>
      (await loadPinnedAndFrequent(100, 10, { excludeNsfw })).frequent.map(
        (f) => f.id,
      );
    expect(await ids(false)).toEqual(["lewd"]);
    expect(await ids(true)).toEqual([]);
  });

  it("pre-flag entries fill in on their next visit", async () => {
    // A visit stored by an older build: no nsfw field at all.
    createMMKV({ id: "janus.communityAffinity.v1" }).set(
      "janus.communityVisits.v1",
      JSON.stringify([visit("old", 5, 10)]),
    );
    expect(await frequentIds(20)).toEqual(["old"]);
    await recordCommunityVisit(nsfwInput("old", true), 20);
    expect(await frequentIds(30)).toEqual([]);
    expect((await stored("old"))?.count).toBe(6);
  });

  it("backfills unknown/inferred flags from communities in hand", async () => {
    await recordCommunityVisit(nsfwInput("a"), 1);
    await recordCommunityVisit(nsfwInput("b", undefined, true), 1);
    await recordCommunityVisit(nsfwInput("c", false), 1);
    await pinCommunity(nsfwInput("p"), 1);
    const n = await backfillCommunityNsfw([
      { id: "a", isNSFW: true },
      { id: "b", isNSFW: false },
      { id: "c", isNSFW: true }, // already known from its own flag: kept
      { id: "p", isNSFW: true },
      { id: "zz", isNSFW: true }, // never visited: ignored
    ]);
    expect(n).toBe(3);
    expect((await stored("a"))?.nsfw).toBe(true);
    expect(await stored("b")).toMatchObject({ nsfw: false });
    expect(await stored("b")).not.toHaveProperty("nsfwInferred");
    expect((await stored("c"))?.nsfw).toBe(false);
    expect((await stored("p"))?.nsfw).toBe(true);
    // Idempotent.
    expect(await backfillCommunityNsfw([{ id: "a", isNSFW: true }])).toBe(0);
  });
});
