import {
  COMMUNITY_EXTRAS_CACHE,
  EMPTY_FLAIRS_FRESH_MS,
  FLAIRS_FRESH_MS,
  MULTIS_FRESH_MS,
  RULES_FRESH_MS,
  flairsKey,
  invalidateCommunityExtrasForAccount,
  invalidateMultireddits,
  loadCommunityRules,
  loadMultireddits,
  loadPostFlairs,
  loadPostRequirements,
  multisKey,
  peekCommunityRules,
  peekPostFlairs,
  peekPostRequirements,
  rulesKey,
} from "../communityExtras";
import { invalidateAccountCaches } from "../contentCaches";
import type { SourceAdapter } from "../../core/adapter";
import type { JanusId } from "../../core/ids";
import type { Multireddit } from "../../core/model";

const COMMUNITY = "reddit:reddit.com:community:Pics" as JanusId;
const flush = () => new Promise((r) => setTimeout(r, 0));

function fakeAdapter(accountId = "reddit:reddit.com:user:alice") {
  const calls = { rules: 0, flairs: 0, multis: 0 };
  let rules = [{ name: "Be nice" }];
  let flairs = [{ id: "f1", text: "OC" }];
  let multis: Multireddit[] = [{ name: "m1" } as Multireddit];
  const adapter = {
    account: { id: accountId, isGuest: false } as SourceAdapter["account"],
    getCommunityRules: jest.fn(async () => {
      calls.rules++;
      return rules;
    }),
    getPostFlairs: jest.fn(async () => {
      calls.flairs++;
      return flairs;
    }),
    getMultireddits: jest.fn(async () => {
      calls.multis++;
      return multis;
    }),
  };
  return {
    adapter,
    calls,
    setRules: (r: typeof rules) => (rules = r),
    setFlairs: (f: typeof flairs) => (flairs = f),
    setMultis: (m: Multireddit[]) => (multis = m),
  };
}

/** Rewrite an entry's timestamp to `ageMs` ago. */
function age(key: string, ageMs: number) {
  const hit = COMMUNITY_EXTRAS_CACHE.read<unknown>(key, Date.now(), 1);
  COMMUNITY_EXTRAS_CACHE.write(key, hit!.value, Date.now() - ageMs);
}

describe("communityExtras", () => {
  it("rules: miss fetches, fresh hit skips the network", async () => {
    const { adapter, calls } = fakeAdapter();
    expect(await loadCommunityRules(adapter, COMMUNITY)).toEqual([
      { name: "Be nice" },
    ]);
    expect(await loadCommunityRules(adapter, COMMUNITY)).toEqual([
      { name: "Be nice" },
    ]);
    expect(calls.rules).toBe(1);
    expect(peekCommunityRules(COMMUNITY)?.fresh).toBe(true);
  });

  it("rules are public: keyed by community (case-insensitive on Reddit), not account", async () => {
    const a = fakeAdapter("reddit:reddit.com:user:a");
    const b = fakeAdapter("reddit:reddit.com:user:b");
    await loadCommunityRules(a.adapter, COMMUNITY);
    await loadCommunityRules(
      b.adapter,
      "reddit:reddit.com:community:pics" as JanusId,
    );
    expect(b.calls.rules).toBe(0);
    expect(rulesKey(COMMUNITY)).toBe(rulesKey(COMMUNITY.toLowerCase()));
  });

  it("stale: serves the cached value now, refreshes once, notifies", async () => {
    const { adapter, calls, setRules } = fakeAdapter();
    await loadCommunityRules(adapter, COMMUNITY);
    age(rulesKey(COMMUNITY), RULES_FRESH_MS + 1000);
    setRules([{ name: "New rule" }]);
    const onRefresh = jest.fn();
    const [a, b] = await Promise.all([
      loadCommunityRules(adapter, COMMUNITY, { onRefresh }),
      loadCommunityRules(adapter, COMMUNITY),
    ]);
    expect(a).toEqual([{ name: "Be nice" }]);
    expect(b).toEqual([{ name: "Be nice" }]);
    await flush();
    expect(calls.rules).toBe(2); // one initial + ONE de-duped refresh
    expect(onRefresh).toHaveBeenCalledWith([{ name: "New rule" }]);
    expect(peekCommunityRules(COMMUNITY)?.value).toEqual([
      { name: "New rule" },
    ]);
  });

  it("a failed refetch keeps the stale value; a cold failure throws", async () => {
    const { adapter } = fakeAdapter();
    await loadCommunityRules(adapter, COMMUNITY);
    age(rulesKey(COMMUNITY), RULES_FRESH_MS + 1000);
    adapter.getCommunityRules.mockRejectedValueOnce(new Error("offline"));
    expect(await loadCommunityRules(adapter, COMMUNITY)).toEqual([
      { name: "Be nice" },
    ]);
    await flush();
    expect(peekCommunityRules(COMMUNITY)?.value).toEqual([{ name: "Be nice" }]);
    age(rulesKey(COMMUNITY), 30 * 24 * 60 * 60_000); // past max age
    adapter.getCommunityRules.mockRejectedValueOnce(new Error("offline"));
    await expect(loadCommunityRules(adapter, COMMUNITY)).rejects.toThrow(
      "offline",
    );
  });

  it("a refresh that fails leaves the flairs you had", async () => {
    const { adapter } = fakeAdapter();
    await loadPostFlairs(adapter, COMMUNITY);
    age(flairsKey(adapter.account.id, COMMUNITY), FLAIRS_FRESH_MS + 1000);
    adapter.getPostFlairs.mockRejectedValueOnce(new Error("blocked"));
    const onRefresh = jest.fn();
    await loadPostFlairs(adapter, COMMUNITY, { onRefresh });
    await flush();
    expect(onRefresh).not.toHaveBeenCalled();
    expect(peekPostFlairs(adapter, COMMUNITY)?.value).toHaveLength(1);
  });

  it("what a post needs is kept per account, and 'didn't say' isn't kept", async () => {
    const id = "reddit:reddit.com:user:alice";
    const asks = {
      flairRequired: true,
      body: "optional" as const,
      maxImages: 20,
      minGalleryImages: 2,
    };
    const getPostRequirements = jest
      .fn<Promise<typeof asks | null>, []>()
      .mockResolvedValueOnce(null)
      .mockResolvedValue(asks);
    const adapter = { ...fakeAdapter(id).adapter, getPostRequirements };
    await expect(loadPostRequirements(adapter, COMMUNITY)).resolves.toBeNull();
    expect(peekPostRequirements(adapter, COMMUNITY)).toBeUndefined();
    await loadPostRequirements(adapter, COMMUNITY);
    await loadPostRequirements(adapter, COMMUNITY);
    expect(getPostRequirements).toHaveBeenCalledTimes(2);
    expect(peekPostRequirements(adapter, COMMUNITY)).toEqual(asks);

    invalidateCommunityExtrasForAccount(id);
    expect(peekPostRequirements(adapter, COMMUNITY)).toBeUndefined();
  });

  it("flairs are account-scoped; empty lists re-check sooner", async () => {
    const alice = fakeAdapter("reddit:reddit.com:user:alice");
    const bob = fakeAdapter("reddit:reddit.com:user:bob");
    await loadPostFlairs(alice.adapter, COMMUNITY);
    expect(peekPostFlairs(alice.adapter, COMMUNITY)?.value).toHaveLength(1);
    expect(peekPostFlairs(bob.adapter, COMMUNITY)).toBeUndefined();

    bob.setFlairs([]);
    await loadPostFlairs(bob.adapter, COMMUNITY);
    age(
      flairsKey(bob.adapter.account.id, COMMUNITY),
      EMPTY_FLAIRS_FRESH_MS + 1,
    );
    expect(peekPostFlairs(bob.adapter, COMMUNITY)?.fresh).toBe(false);
    age(
      flairsKey(alice.adapter.account.id, COMMUNITY),
      EMPTY_FLAIRS_FRESH_MS + 1,
    );
    expect(peekPostFlairs(alice.adapter, COMMUNITY)?.fresh).toBe(true);
  });

  it("multireddits: cached per account, guests aren't cached", async () => {
    const { adapter, calls } = fakeAdapter();
    expect(await loadMultireddits(adapter)).toHaveLength(1);
    expect(await loadMultireddits(adapter)).toHaveLength(1);
    expect(calls.multis).toBe(1);
    const guest = fakeAdapter();
    guest.adapter.account = { ...guest.adapter.account, isGuest: true };
    await loadMultireddits(guest.adapter);
    await loadMultireddits(guest.adapter);
    expect(guest.calls.multis).toBe(2);
  });

  it("multireddits revalidate in the background past the fresh window", async () => {
    const { adapter, calls, setMultis } = fakeAdapter();
    await loadMultireddits(adapter);
    age(multisKey(adapter.account.id), MULTIS_FRESH_MS + 1);
    setMultis([{ name: "m1" } as Multireddit, { name: "m2" } as Multireddit]);
    const onRefresh = jest.fn();
    expect(await loadMultireddits(adapter, { onRefresh })).toHaveLength(1);
    await flush();
    expect(calls.multis).toBe(2);
    expect(onRefresh.mock.calls[0][0]).toHaveLength(2);
  });

  it("invalidateMultireddits forces a refetch and orphans in-flight loads", async () => {
    const { adapter, calls, setMultis } = fakeAdapter();
    await loadMultireddits(adapter);
    // A background refresh is in flight with the OLD list when a mutation lands.
    age(multisKey(adapter.account.id), MULTIS_FRESH_MS + 1);
    let release!: (v: Multireddit[]) => void;
    adapter.getMultireddits.mockImplementationOnce(
      () => new Promise((r) => (release = r)),
    );
    await loadMultireddits(adapter);
    invalidateMultireddits(adapter);
    setMultis([{ name: "created" } as Multireddit]);
    release([{ name: "m1" } as Multireddit]); // pre-mutation response
    await flush();
    const after = await loadMultireddits(adapter);
    expect(after.map((m) => m.name)).toEqual(["created"]);
    expect(calls.multis).toBe(2);
  });

  it("invalidating an account drops its scoped entries, not others", async () => {
    const alice = fakeAdapter("reddit:reddit.com:user:alice");
    const bob = fakeAdapter("reddit:reddit.com:user:bob");
    await loadPostFlairs(alice.adapter, COMMUNITY);
    await loadMultireddits(alice.adapter);
    await loadPostFlairs(bob.adapter, COMMUNITY);
    await loadCommunityRules(alice.adapter, COMMUNITY);
    invalidateCommunityExtrasForAccount(alice.adapter.account.id);
    expect(peekPostFlairs(alice.adapter, COMMUNITY)).toBeUndefined();
    expect(peekPostFlairs(bob.adapter, COMMUNITY)).toBeDefined();
    expect(peekCommunityRules(COMMUNITY)).toBeDefined(); // public
    await loadMultireddits(alice.adapter);
    expect(alice.calls.multis).toBe(2);
    // Entries written after the invalidation are valid again.
    await new Promise((r) => setTimeout(r, 2));
    await loadPostFlairs(alice.adapter, COMMUNITY);
    expect(peekPostFlairs(alice.adapter, COMMUNITY)).toBeDefined();
  });
});

describe("communityExtras + invalidateAccountCaches", () => {
  it("is swept when AccountManager invalidates an account", async () => {
    const { adapter } = fakeAdapter("reddit:reddit.com:user:Alice");
    await loadPostFlairs(adapter, COMMUNITY);
    await loadMultireddits(adapter);
    invalidateAccountCaches("reddit:reddit.com:user:Alice");
    expect(peekPostFlairs(adapter, COMMUNITY)).toBeUndefined();
    expect(
      COMMUNITY_EXTRAS_CACHE.read(multisKey(adapter.account.id), Date.now(), 1),
    ).toBeNull();
  });
});
