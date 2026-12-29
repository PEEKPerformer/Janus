import {
  accountScopedKey,
  accountTag,
  accountsOfKey,
  createIndexedCache,
  registerAccountCache,
} from "../accountCaches";
import { invalidateAccountCaches } from "../contentCaches";
import {
  FEED_CACHE,
  FEED_CACHE_MAX_ENTRIES,
  FEED_MAX_AGE_MS,
  feedCacheKey,
  patchCachedFeedPosts,
  type FeedCacheKeyParts,
} from "../feedCache";
import { getAccountLedger, markSeen, putAccountLedger } from "../notify/ledger";
import {
  INBOX_CACHE,
  PROFILE_CACHE,
  inboxKey,
  patchInboxReadState,
  profileTabKey,
  profileUserKey,
  unreadKey,
} from "../userCaches";

const NOW = 1_700_000_000_000;
const MIN = 60_000;
const ALICE = "reddit:www.reddit.com:user:alice";
const BOB = "lemmy:lemmy.world:user:bob";
const CAROL = "lemmy:hexbear.net:user:carol";

const base: FeedCacheKeyParts = {
  accountIds: [ALICE],
  scope: "all",
  mode: "subscribed",
  poolKey: "reddit:www.reddit.com",
  sort: "Hot",
};

describe("account-scoped keys", () => {
  it("tags keys with the sorted, lower-cased signed-in ids (or guest)", () => {
    expect(accountTag([])).toBe("guest");
    expect(accountTag([BOB, ALICE])).toBe(accountTag([ALICE, BOB]));
    expect(accountTag(["Reddit:www.reddit.com:user:Alice"])).toBe(ALICE);
    const key = accountScopedKey([BOB, ALICE], "feed|x");
    expect(accountsOfKey(key).sort()).toEqual([ALICE, BOB].sort());
    expect(accountsOfKey(accountScopedKey([], "feed|x"))).toEqual([]);
  });

  it("feed keys isolate account, sort, scope, window, community and group", () => {
    const k = feedCacheKey(base);
    expect(feedCacheKey({ ...base })).toBe(k);
    const variants: Partial<FeedCacheKeyParts>[] = [
      { accountIds: [BOB] },
      { accountIds: [] },
      { accountIds: [ALICE, BOB] },
      { sort: "New" },
      { scope: "reddit" },
      { mode: "all" },
      { timeWindow: "week" },
      { communityId: "reddit:www.reddit.com:community:pics" },
      { multiId: "m1" },
      { groupKey: "g1|a,b" },
      { extraKey: "lemmy:x" },
      { poolKey: "reddit:www.reddit.com,lemmy:lemmy.world" },
      { feedMix: "reddit" },
    ];
    const keys = variants.map((v) => feedCacheKey({ ...base, ...v }));
    expect(new Set([k, ...keys]).size).toBe(variants.length + 1);
  });
});

describe("indexed cache", () => {
  it("evicts least-recently-used feeds past the cap (reads count as use)", () => {
    const keyN = (n: number) => feedCacheKey({ ...base, sort: `s${n}` });
    for (let i = 0; i < FEED_CACHE_MAX_ENTRIES; i++)
      FEED_CACHE.write(keyN(i), { items: [i] }, NOW + i);
    // Touch the oldest so it's no longer the LRU victim.
    expect(FEED_CACHE.read(keyN(0), NOW + 100, MIN)).not.toBeNull();
    FEED_CACHE.write(keyN(999), { items: [999] }, NOW + 200);
    expect(FEED_CACHE.keys()).toHaveLength(FEED_CACHE_MAX_ENTRIES);
    expect(FEED_CACHE.read(keyN(0), NOW + 300, MIN)).not.toBeNull();
    expect(FEED_CACHE.read(keyN(1), NOW + 300, MIN)).toBeNull(); // evicted
    expect(FEED_CACHE.read(keyN(999), NOW + 300, MIN)).not.toBeNull();
  });

  it("expires entries past the max age, and reports fresh vs stale", () => {
    const key = feedCacheKey(base);
    FEED_CACHE.write(key, { items: [1] }, NOW);
    expect(FEED_CACHE.read(key, NOW + 10 * MIN, 30 * MIN)?.fresh).toBe(true);
    expect(FEED_CACHE.read(key, NOW + 60 * MIN, 30 * MIN)?.fresh).toBe(false);
    expect(FEED_CACHE.read(key, NOW + FEED_MAX_AGE_MS + 1, MIN)).toBeNull();
    expect(FEED_CACHE.keys()).not.toContain(key);
  });

  it("patch rewrites a value but keeps its timestamp", () => {
    const key = feedCacheKey(base);
    FEED_CACHE.write(
      key,
      {
        items: [
          { id: "p1", userVote: 0, score: 1, saved: false },
          { id: "p2", userVote: 0, score: 5, saved: false },
        ],
      },
      NOW,
    );
    patchCachedFeedPosts<{ id: string; userVote: number; score: number }>(
      key,
      (p) => (p.id === "p1" ? { ...p, userVote: 1, score: 2 } : p),
    );
    const got = FEED_CACHE.read<{ items: { id: string; score: number }[] }>(
      key,
      NOW + 40 * MIN,
      30 * MIN,
    );
    expect(got?.value.items.map((p) => p.score)).toEqual([2, 5]);
    expect(got?.fresh).toBe(false); // a patch is not a refetch
  });
});

describe("invalidateAccountCaches", () => {
  it("drops every feed, profile and inbox entry cached under the account", () => {
    const aliceFeed = feedCacheKey(base);
    const bothFeed = feedCacheKey({ ...base, accountIds: [ALICE, BOB] });
    const bobFeed = feedCacheKey({ ...base, accountIds: [BOB] });
    const guestFeed = feedCacheKey({ ...base, accountIds: [] });
    for (const k of [aliceFeed, bothFeed, bobFeed, guestFeed])
      FEED_CACHE.write(k, { items: [1] }, NOW);
    PROFILE_CACHE.write(profileUserKey([ALICE], ALICE), { id: ALICE }, NOW);
    PROFILE_CACHE.write(profileTabKey([ALICE], ALICE, "saved"), [], NOW);
    PROFILE_CACHE.write(profileUserKey([BOB], ALICE), { id: ALICE }, NOW);
    INBOX_CACHE.write(inboxKey([ALICE], "all"), { items: [] }, NOW);
    INBOX_CACHE.write(unreadKey([ALICE]), 3, NOW);
    const other = jest.fn();
    const unregister = registerAccountCache({ removeForAccount: other });

    invalidateAccountCaches(ALICE);

    const live = (c: typeof FEED_CACHE, k: string) =>
      c.read(k, NOW, MIN) !== null;
    expect(live(FEED_CACHE, aliceFeed)).toBe(false);
    expect(live(FEED_CACHE, bothFeed)).toBe(false);
    expect(live(FEED_CACHE, bobFeed)).toBe(true);
    expect(live(FEED_CACHE, guestFeed)).toBe(true);
    expect(live(PROFILE_CACHE, profileUserKey([ALICE], ALICE))).toBe(false);
    expect(live(PROFILE_CACHE, profileTabKey([ALICE], ALICE, "saved"))).toBe(
      false,
    );
    // Bob looking at Alice's profile was cached as Bob — untouched.
    expect(live(PROFILE_CACHE, profileUserKey([BOB], ALICE))).toBe(true);
    expect(live(INBOX_CACHE, inboxKey([ALICE], "all"))).toBe(false);
    expect(live(INBOX_CACHE, unreadKey([ALICE]))).toBe(false);
    expect(other).toHaveBeenCalledWith(ALICE);
    unregister();
  });

  it("a separately created store registers itself", () => {
    const store = createIndexedCache("janus.test.indexed.v1", {
      maxEntries: 5,
      maxAgeMs: FEED_MAX_AGE_MS,
    });
    store.write(accountScopedKey([BOB], "x"), 1, NOW);
    invalidateAccountCaches(BOB);
    expect(store.keys()).toEqual([]);
  });
});

describe("patchInboxReadState", () => {
  type N = { id: string; read: boolean };
  const page = (ids: string[]) => ({
    items: ids.map((id) => ({ id, read: false })),
  });
  const items = (key: string) =>
    INBOX_CACHE.read<{ items: N[] }>(key, NOW, MIN)?.value.items ?? [];

  it("marks one read in every cached filter and decrements the unread count", () => {
    INBOX_CACHE.write(inboxKey([ALICE], "all"), page(["n1", "n2"]), NOW);
    INBOX_CACHE.write(inboxKey([ALICE], "replies"), page(["n1"]), NOW);
    INBOX_CACHE.write(unreadKey([ALICE]), 2, NOW);
    patchInboxReadState(["n1"], true, -1);
    expect(items(inboxKey([ALICE], "all"))).toEqual([
      { id: "n1", read: true },
      { id: "n2", read: false },
    ]);
    expect(items(inboxKey([ALICE], "replies"))[0].read).toBe(true);
    expect(INBOX_CACHE.read(unreadKey([ALICE]), NOW, MIN)?.value).toBe(1);
  });

  it("mark all read clears every item and zeroes the count", () => {
    INBOX_CACHE.write(inboxKey([ALICE], "all"), page(["n1", "n2"]), NOW);
    INBOX_CACHE.write(unreadKey([ALICE]), 7, NOW);
    patchInboxReadState("all", true, "zero");
    expect(items(inboxKey([ALICE], "all")).every((n) => n.read)).toBe(true);
    expect(INBOX_CACHE.read(unreadKey([ALICE]), NOW, MIN)?.value).toBe(0);
  });

  it("only touches cached account sets that include the notification's account", () => {
    INBOX_CACHE.write(unreadKey([ALICE]), 3, NOW);
    INBOX_CACHE.write(unreadKey([BOB]), 2, NOW);
    INBOX_CACHE.write(unreadKey([ALICE, BOB]), 5, NOW);
    patchInboxReadState(["b1"], true, -1, { accounts: [BOB] });
    expect(INBOX_CACHE.read(unreadKey([ALICE]), NOW, MIN)?.value).toBe(3);
    expect(INBOX_CACHE.read(unreadKey([BOB]), NOW, MIN)?.value).toBe(1);
    expect(INBOX_CACHE.read(unreadKey([ALICE, BOB]), NOW, MIN)?.value).toBe(4);
  });

  it("mark all read zeroes only sets made entirely of the marked accounts", () => {
    INBOX_CACHE.write(unreadKey([ALICE]), 3, NOW);
    INBOX_CACHE.write(unreadKey([ALICE, BOB]), 5, NOW);
    INBOX_CACHE.write(inboxKey([ALICE, BOB], "all"), page(["a1", "b1"]), NOW);
    patchInboxReadState("all", true, "zero", { accounts: [ALICE] });
    expect(INBOX_CACHE.read(unreadKey([ALICE]), NOW, MIN)?.value).toBe(0);
    // {Alice, Bob} still has Bob's unread: left for its revalidation.
    expect(INBOX_CACHE.read(unreadKey([ALICE, BOB]), NOW, MIN)?.value).toBe(5);
    expect(items(inboxKey([ALICE, BOB], "all")).some((n) => !n.read)).toBe(
      true,
    );
  });

  it("the poller's counts follow, for the accounts it names", () => {
    const counts = (id: string) => getAccountLedger(id).counts;
    const count = (id: string, inbox: number, messages: number) =>
      putAccountLedger(id, {
        ...getAccountLedger(id),
        counts: { inbox, messages },
      });
    count(ALICE, 1, 2);
    count(BOB, 2, 0);
    // Accounts are named in any case: ids differ in it between routes.
    const only = { accounts: [ALICE.toUpperCase()] };
    patchInboxReadState(["n1"], true, -1, only);
    expect(counts(ALICE)).toEqual({ inbox: 0, messages: 2 });
    // With no notification left it was a message.
    patchInboxReadState(["n2"], true, -1, only);
    expect(counts(ALICE)).toEqual({ inbox: 0, messages: 1 });
    patchInboxReadState(["n2"], false, 1, only);
    expect(counts(ALICE)).toEqual({ inbox: 1, messages: 1 });
    expect(counts(BOB)).toEqual({ inbox: 2, messages: 0 });
    patchInboxReadState("all", true, "zero", only);
    expect(counts(ALICE)).toEqual({ inbox: 0, messages: 0 });
    patchInboxReadState(["n1"], true, -1, only);
    expect(counts(ALICE)).toEqual({ inbox: 0, messages: 0 });
    // No account named: every one. One never counted stays that way.
    markSeen(CAROL, ["n1"]);
    patchInboxReadState("all", true, "zero");
    expect(counts(BOB)).toEqual({ inbox: 0, messages: 0 });
    expect(counts(CAROL)).toBeUndefined();
  });

  it("never drives the count below zero", () => {
    INBOX_CACHE.write(unreadKey([ALICE]), 0, NOW);
    patchInboxReadState(["n1"], true, -1);
    expect(INBOX_CACHE.read(unreadKey([ALICE]), NOW, MIN)?.value).toBe(0);
  });
});
