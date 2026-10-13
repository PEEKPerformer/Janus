import {
  HISTORY_PRIOR_HALF_VISITS,
  HISTORY_PRIOR_MAX,
  blendFrequent,
  hideFromFavorites,
  historyPriorWeight,
  loadFavorites,
  loadPinnedAndFrequent,
  pinCommunity,
  rankVisits,
  recordCommunityVisit,
  type CommunityVisit,
} from "../communityAffinity";
import {
  __resetHistoryAffinity,
  refreshAccountHistory,
  type HistoryCommunity,
} from "../historyAffinity";
import { loadPackCommunities } from "../packCommunities";
import { updateSettings } from "../settingsStore";
import type { AccountRef, SourceAdapter } from "../../core/adapter";
import type { CommunityRef, Post } from "../../core/model";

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

afterEach(() => __resetHistoryAffinity());

const NOW = 1_800_000_000_000;
const rid = (name: string) => `reddit:www.reddit.com:community:${name}`;

function hist(
  name: string,
  score: number,
  over: Partial<HistoryCommunity> = {},
): HistoryCommunity {
  return {
    key: `reddit:community:${name}`,
    id: rid(name),
    source: "reddit",
    instance: "www.reddit.com",
    name,
    handle: `r/${name}`,
    score,
    posts: 1,
    comments: 0,
    votes: 0,
    lastTs: NOW,
    ...over,
  };
}

function visit(name: string, count: number, lastTs = NOW): CommunityVisit {
  return {
    id: rid(name),
    source: "reddit",
    instance: "www.reddit.com",
    name,
    handle: `r/${name}`,
    count,
    lastTs,
  };
}

describe("historyPriorWeight", () => {
  it("starts at the max and halves by K visits", () => {
    expect(historyPriorWeight(0)).toBe(HISTORY_PRIOR_MAX);
    expect(historyPriorWeight(HISTORY_PRIOR_HALF_VISITS)).toBeCloseTo(
      HISTORY_PRIOR_MAX / 2,
    );
    expect(historyPriorWeight(1000)).toBeLessThan(0.15);
    expect(historyPriorWeight(-5)).toBe(HISTORY_PRIOR_MAX);
  });
});

describe("blendFrequent", () => {
  it("with no visits, history decides Frequent (learned entries, best first)", () => {
    const out = blendFrequent(
      [],
      [hist("rust", 10), hist("aww", 2), hist("ts", 6)],
      NOW,
      5,
    );
    expect(out.map((v) => v.name)).toEqual(["rust", "ts", "aww"]);
    expect(out.every((v) => v.learned && v.count === 0)).toBe(true);
  });

  it("history dominates a brand-new sign-in's few visits…", () => {
    const out = blendFrequent([visit("news", 1)], [hist("rust", 10)], NOW, 5);
    expect(out.map((v) => v.name)).toEqual(["rust", "news"]);
  });

  it("…and fades as local browsing grows", () => {
    // 200 visits spread over many communities, 4 of them to "news".
    const visits = [
      visit("news", 4),
      ...Array.from({ length: 49 }, (_, i) =>
        visit(`v${i}`, 4, NOW - 30 * 24 * 3600e3),
      ),
    ];
    const out = blendFrequent(visits, [hist("rust", 10)], NOW, 2);
    expect(out[0].name).toBe("news");
  });

  it("matches a visit to its history by identity: one entry, visited snapshot wins", () => {
    const viaWorld: CommunityVisit = {
      id: "lemmy:lemmy.world:community:5",
      source: "lemmy",
      instance: "lemmy.world",
      name: "technology",
      handle: "technology@lemmy.ml",
      count: 1,
      lastTs: NOW,
    };
    const learned = hist("technology", 10, {
      key: "lemmy:community:technology@lemmy.ml",
      id: "lemmy:lemmy.ml:community:2",
      source: "lemmy",
      instance: "lemmy.ml",
      handle: "technology",
      nsfw: false,
    });
    const out = blendFrequent([viaWorld, visit("news", 2)], [learned], NOW, 5);
    expect(out.map((v) => v.id)).toEqual([viaWorld.id, rid("news")]);
    expect(out[0].learned).toBeUndefined();
    // History lends its NSFW flag to an unknown visit.
    expect(out[0].nsfw).toBe(false);
  });

  it("is exactly rankVisits without history", () => {
    const visits = [visit("a", 3, NOW - 1e9), visit("b", 1), visit("c", 2)];
    expect(blendFrequent(visits, [], NOW, 2)).toEqual(
      rankVisits(visits, NOW, 2),
    );
  });

  it("applies exclusions before ranking and skips negligible history", () => {
    const out = blendFrequent(
      [],
      [hist("rust", 10), hist("lewd", 9, { nsfw: true }), hist("dust", 0.1)],
      NOW,
      5,
      (c) => c.nsfw === true,
    );
    expect(out.map((v) => v.name)).toEqual(["rust"]);
  });
});

// --- Through the stores ---------------------------------------------------------

const me: AccountRef = {
  id: "reddit:www.reddit.com:user:me" as AccountRef["id"],
  source: "reddit",
  instance: "www.reddit.com",
  username: "me",
  isGuest: false,
};

const ref = (name: string, nsfw?: boolean): CommunityRef => ({
  id: rid(name) as CommunityRef["id"],
  name,
  handle: `r/${name}`,
  ...(nsfw !== undefined && { nsfw }),
});

/** Learn a history: `posts` maps community → number of your posts in it. */
async function learn(posts: Record<string, number>, nsfw: string[] = []) {
  const items: Post[] = [];
  for (const [name, n] of Object.entries(posts))
    for (let i = 0; i < n; i++)
      items.push({
        title: "t",
        community: ref(name, nsfw.includes(name) ? true : undefined),
        createdAt: NOW,
        isNSFW: false,
      } as unknown as Post);
  const adapter = {
    source: "reddit",
    instance: "www.reddit.com",
    account: me,
    getUserContent: async () => ({ items }),
  } as unknown as SourceAdapter;
  await refreshAccountHistory(adapter, NOW);
}

const names = (list: { name: string }[]) => list.map((c) => c.name);

describe("loadFavorites with learned history", () => {
  it("fills Frequent for a fresh sign-in, respecting hide, pins and NSFW", async () => {
    await learn({ rust: 5, aww: 3, lewd: 4, ts: 2, golang: 1 }, ["lewd"]);
    expect(names(await loadFavorites(NOW, 5, { excludeNsfw: true }))).toEqual([
      "rust",
      "aww",
      "ts",
      "golang",
    ]);
    await hideFromFavorites(rid("aww"));
    await pinCommunity(
      {
        id: rid("ts"),
        source: "reddit",
        instance: "www.reddit.com",
        name: "ts",
        handle: "r/ts",
      },
      NOW,
    );
    const { pinned, frequent } = await loadPinnedAndFrequent(NOW, 5, {
      excludeNsfw: true,
    });
    expect(names(pinned)).toEqual(["ts"]);
    expect(names(frequent)).toEqual(["rust", "golang"]);
    expect(frequent.every((f) => f.learned)).toBe(true);
    expect(
      names(await loadFavorites(NOW, 5, { excludeNsfw: false })),
    ).toContain("lewd");
  });

  it("hiding by a twin's id hides the learned community too", async () => {
    await learn({ rust: 2 });
    // A visit to the same community recorded under another id (an alias).
    await recordCommunityVisit(
      {
        id: "reddit:www.reddit.com:community:Rust",
        source: "reddit",
        instance: "www.reddit.com",
        name: "Rust",
        handle: "r/rust",
      },
      NOW,
    );
    await hideFromFavorites("reddit:www.reddit.com:community:Rust");
    expect(await loadFavorites(NOW, 5, { excludeNsfw: true })).toEqual([]);
  });

  it("is off with useHistory false or the setting off", async () => {
    await learn({ rust: 2 });
    expect(
      await loadFavorites(NOW, 5, { excludeNsfw: true, useHistory: false }),
    ).toEqual([]);
    await updateSettings({ historyFrequent: false });
    expect(await loadFavorites(NOW, 5, { excludeNsfw: true })).toEqual([]);
    await updateSettings({ historyFrequent: true });
    expect(names(await loadFavorites(NOW, 5, { excludeNsfw: true }))).toEqual([
      "rust",
    ]);
  });

  it("Plane Mode's auto-include inherits it", async () => {
    await learn({ rust: 5, aww: 3, lewd: 4 }, ["lewd"]);
    const list = await loadPackCommunities(
      {
        communities: [],
        includeFrequent: true,
        frequentLimit: 2,
        excludedFrequent: [],
      },
      NOW,
    );
    expect(list.map((c) => [c.id, c.origin])).toEqual([
      [rid("rust"), "frequent"],
      [rid("aww"), "frequent"],
    ]);
  });
});
