import React from "react";
import {
  act,
  fireEvent,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { FlashList } from "@shopify/flash-list";

import {
  useAggregateFeed,
  useFeed,
  type FeedPageCacheOptions,
} from "../../hooks";
import {
  useFeedData,
  type FeedDataInput,
} from "../../screens/feed/useFeedData";
import { FeedScreen } from "../../screens/FeedScreen";
import {
  SWAP_TOP_SLOP,
  useFeedCacheSync,
  useFeedSwapGate,
} from "../../screens/feed/useFeedCache";
import {
  castPostVote,
  setPostSaved,
  viewerPostsVersion,
} from "../../../app/viewerPosts";
import { AccountManager } from "../../../app/AccountManager";
import {
  FEED_CACHE,
  FEED_FRESH_MS,
  FEED_REVALIDATE_MIN_MS,
  communityFeedCacheKey,
} from "../../../app/feedCache";
import { savePackedPost, upsertPackedItem } from "../../../app/offlinePack";
import { INBOX_CACHE } from "../../../app/userCaches";
import { invalidateAccountCaches } from "../../../app/contentCaches";
import { SettingsProvider } from "../../SettingsContext";
import { DEFAULT_SETTINGS } from "../../../app/settingsStore";
import { mapLemmyPost } from "../../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../../sources/lemmy/__fixtures__/lemmySamples";
import { __resetFirstRunForTests, updateFirstRun } from "../../../app/firstRun";
import { buildId, type JanusId } from "../../../core/ids";
import type { Page, PageRequest } from "../../../core/pagination";
import type { Post } from "../../../core/model";
import type { SourceAdapter } from "../../../core/adapter";
import {
  makeAdapters,
  makeMockAdapter,
  mockNavigation,
  mockRoute,
  renderWithAdapters,
  settle,
} from "../testUtils";

/**
 * The feed first-page disk cache: instant paint, the revalidate swap rules
 * (replace while nobody's reading, else hold behind "N new posts"), stale
 * fallback, key isolation, filters over cached posts, and pack precedence.
 */

type Item = { id: string };
const item = (id: string): Item => ({ id });
const ids = (xs: Item[]) => xs.map((x) => x.id);

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const KEY = "guest::feed|test";
function opts(over: Partial<FeedPageCacheOptions<Item>> = {}) {
  return {
    cache: FEED_CACHE,
    key: KEY,
    freshMs: FEED_FRESH_MS,
    keyOf: (i: Item) => i.id,
    ...over,
  } as FeedPageCacheOptions<Item>;
}
function seed(items: Item[], nextCursor?: string, ageMs = 0, key = KEY) {
  FEED_CACHE.write(key, { items, nextCursor }, Date.now() - ageMs);
}

describe("useFeed page-1 cache", () => {
  it("paints a fresh cached page on the first render, then swaps in the refetch", async () => {
    seed([item("a"), item("b")], "c1");
    const next = deferred<Page<Item>>();
    const fetchPage = jest.fn((_: PageRequest) => next.promise);
    const { result } = renderHook(() =>
      useFeed(fetchPage, ["k"], undefined, opts()),
    );
    // No skeleton: the very first render already has the cached posts.
    expect(result.current.loading).toBe(false);
    expect(ids(result.current.items)).toEqual(["a", "b"]);
    expect(result.current.fromCache).toBe(true);
    await waitFor(() => expect(result.current.revalidating).toBe(true));
    expect(fetchPage).toHaveBeenCalledWith({ limit: 25 });

    await act(async () => next.resolve({ items: [item("n"), item("a")] }));
    expect(ids(result.current.items)).toEqual(["n", "a"]);
    expect(result.current.fromCache).toBe(false);
    expect(result.current.revalidating).toBe(false);
    expect(result.current.atEnd).toBe(true);
    // Written through for the next launch.
    expect(
      ids(
        FEED_CACHE.read<{ items: Item[] }>(KEY, Date.now(), FEED_FRESH_MS)!
          .value.items,
      ),
    ).toEqual(["n", "a"]);
  });

  it("shows an item a page repeats once: from disk, the server and a later page", async () => {
    const twice = (...names: string[]) => [...names, ...names].map(item);
    seed(twice("a", "b"), "c1");
    const first = deferred<Page<Item>>();
    const { result } = renderHook(() =>
      useFeed(
        async (req: PageRequest) =>
          req.cursor ? { items: twice("c", "d") } : first.promise,
        ["k"],
        undefined,
        opts(),
      ),
    );
    expect(ids(result.current.items)).toEqual(["a", "b"]);
    await act(async () =>
      first.resolve({ items: twice("b", "c"), nextCursor: "c2" }),
    );
    expect(ids(result.current.items)).toEqual(["b", "c"]);
    await act(async () => result.current.loadMore());
    expect(ids(result.current.items)).toEqual(["b", "c", "d"]);
  });

  it("load-more during revalidation waits for it and continues from the FRESH cursor (nothing thrown away)", async () => {
    seed([item("a"), item("b")], "old-cursor", 3 * 24 * 3600_000);
    const first = deferred<Page<Item>>();
    const fetchPage = jest.fn((req: PageRequest) =>
      req.cursor
        ? Promise.resolve({ items: [item("p2")], nextCursor: "c3" })
        : first.promise,
    );
    const { result } = renderHook(() =>
      useFeed(fetchPage, ["k"], undefined, opts({ paintStale: true })),
    );
    await waitFor(() => expect(result.current.revalidating).toBe(true));
    let more!: Promise<void>;
    act(() => {
      more = result.current.loadMore() as unknown as Promise<void>;
    });
    // Not fired alongside the revalidation from the days-old cursor.
    expect(fetchPage).toHaveBeenCalledTimes(1);
    await act(async () => {
      first.resolve({ items: [item("n"), item("a")], nextCursor: "fresh" });
      await more;
    });
    expect(fetchPage).toHaveBeenLastCalledWith({ cursor: "fresh", limit: 25 });
    expect(ids(result.current.items)).toEqual(["n", "a", "p2"]);
  });

  it("a load-more queued behind a revalidation that FAILS continues from the cached cursor", async () => {
    seed([item("a"), item("b")], "c1");
    const first = deferred<Page<Item>>();
    let revalidated = false;
    const fetchPage = jest.fn((req: PageRequest) => {
      if (req.cursor)
        return Promise.resolve({ items: [item("c")], nextCursor: "c2" });
      if (!revalidated) {
        revalidated = true;
        return first.promise;
      }
      return Promise.resolve({ items: [] });
    });
    const { result } = renderHook(() =>
      useFeed(fetchPage, ["k"], undefined, opts()),
    );
    await waitFor(() => expect(result.current.revalidating).toBe(true));
    let more!: Promise<void>;
    act(() => {
      more = result.current.loadMore() as unknown as Promise<void>;
    });
    await act(async () => {
      first.reject(new Error("offline"));
      await more;
    });
    expect(fetchPage).toHaveBeenLastCalledWith({ cursor: "c1", limit: 25 });
    expect(ids(result.current.items)).toEqual(["a", "b", "c"]);
    expect(result.current.loadingMore).toBe(false);
  });

  it("writes a page's cacheCursor (a failed source cached as 'retry') instead of its session cursor", async () => {
    const fetchPage = jest.fn(async () => ({
      items: [item("r1")],
      nextCursor: JSON.stringify({ r: "rC2", l: null }),
      cacheCursor: JSON.stringify({ r: "rC2" }),
    }));
    const { result } = renderHook(() =>
      useFeed(fetchPage, ["k"], undefined, opts()),
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(
      FEED_CACHE.read<{ nextCursor: string }>(KEY, Date.now(), FEED_FRESH_MS)!
        .value.nextCursor,
    ).toBe(JSON.stringify({ r: "rC2" }));
  });

  it("holds the fresh page while the reader is engaged; applyPending swaps it in", async () => {
    seed([item("a"), item("b")], "c1");
    const fetchPage = jest.fn(async (req: PageRequest) =>
      req.cursor
        ? { items: [item("b"), item("c")], nextCursor: "c2" }
        : { items: [item("x"), item("y"), item("a")], nextCursor: "f1" },
    );
    let engaged = true;
    const { result } = renderHook(() =>
      useFeed(fetchPage, ["k"], undefined, opts({ canSwap: () => !engaged })),
    );
    await waitFor(() => expect(result.current.pendingCount).toBe(2));
    // Nothing moved under the reader.
    expect(ids(result.current.items)).toEqual(["a", "b"]);
    // Load-more continues from the CACHED cursor, de-duplicated.
    await act(async () => result.current.loadMore());
    expect(fetchPage).toHaveBeenLastCalledWith({ cursor: "c1", limit: 25 });
    expect(ids(result.current.items)).toEqual(["a", "b", "c"]);

    const gen = result.current.listGen ?? 0;
    engaged = false;
    act(() => result.current.applyPending!());
    expect(ids(result.current.items)).toEqual(["x", "y", "a"]);
    expect(result.current.pendingCount).toBe(0);
    expect(result.current.listGen).toBe(gen + 1); // list remounts at the top
    // …and paging now follows the fresh cursor.
    await act(async () => result.current.loadMore());
    expect(fetchPage).toHaveBeenLastCalledWith({ cursor: "f1", limit: 25 });
  });

  it("holds silently when the fresh page has nothing new", async () => {
    seed([item("a"), item("b")], "c1");
    const fetchPage = jest.fn(async () => ({ items: [item("b"), item("a")] }));
    const { result } = renderHook(() =>
      useFeed(fetchPage, ["k"], undefined, opts({ canSwap: () => false })),
    );
    await waitFor(() => expect(result.current.revalidating).toBe(false));
    await waitFor(() => expect(fetchPage).toHaveBeenCalled());
    expect(result.current.pendingCount).toBe(0);
    expect(ids(result.current.items)).toEqual(["a", "b"]);
  });

  it("a failed revalidation keeps the cached page without an error screen", async () => {
    seed([item("a")], "c1");
    const fetchPage = jest.fn(async (): Promise<Page<Item>> => {
      throw new Error("boom");
    });
    const { result } = renderHook(() =>
      useFeed(fetchPage, ["k"], undefined, opts()),
    );
    await waitFor(() => expect(fetchPage).toHaveBeenCalled());
    await waitFor(() => expect(result.current.revalidating).toBe(false));
    expect(ids(result.current.items)).toEqual(["a"]);
    expect(result.current.error).toBeUndefined();
  });

  it("a STALE entry isn't painted (skeleton), but beats an error screen", async () => {
    seed([item("old")], "c1", FEED_FRESH_MS + 60_000);
    const fail = deferred<Page<Item>>();
    const { result } = renderHook(() =>
      useFeed(() => fail.promise, ["k"], undefined, opts()),
    );
    expect(result.current.loading).toBe(true);
    expect(result.current.items).toEqual([]);
    await act(async () => fail.reject(new Error("offline")));
    expect(ids(result.current.items)).toEqual(["old"]);
    expect(result.current.fromCache).toBe(true);
  });

  it("a stale entry is replaced by a successful fetch", async () => {
    seed([item("old")], "c1", FEED_FRESH_MS + 60_000);
    const { result } = renderHook(() =>
      useFeed(async () => ({ items: [item("new")] }), ["k"], undefined, opts()),
    );
    await waitFor(() => expect(ids(result.current.items)).toEqual(["new"]));
  });

  it("switching to another cached feed paints it and remounts the list", async () => {
    seed([item("a")], undefined, 0, "guest::feed|one");
    seed([item("b")], undefined, 0, "guest::feed|two");
    const never = new Promise<Page<Item>>(() => {});
    const { result, rerender } = renderHook(
      ({ key }: { key: string }) =>
        useFeed(() => never, [key], undefined, opts({ key })),
      { initialProps: { key: "guest::feed|one" } },
    );
    expect(ids(result.current.items)).toEqual(["a"]);
    const gen = result.current.listGen ?? 0;
    rerender({ key: "guest::feed|two" });
    await waitFor(() => expect(ids(result.current.items)).toEqual(["b"]));
    expect(result.current.loading).toBe(false);
    expect(result.current.listGen).toBe(gen + 1);
  });

  it("switching feeds mid-refresh doesn't take the spinner along", async () => {
    seed([item("a")], undefined, 0, "guest::feed|one");
    seed([item("b")], undefined, 0, "guest::feed|two");
    const pull = deferred<Page<Item>>();
    const { result, rerender } = renderHook(
      ({ key }: { key: string }) =>
        useFeed(
          () => pull.promise,
          [key],
          undefined,
          // Both cached moments ago: painted without a request of their own.
          opts({ key, revalidateAfterMs: 60_000 }),
        ),
      { initialProps: { key: "guest::feed|one" } },
    );
    act(() => result.current.refresh());
    expect(result.current.refreshing).toBe(true);
    rerender({ key: "guest::feed|two" });
    expect(ids(result.current.items)).toEqual(["b"]);
    expect(result.current.refreshing).toBe(false);
    // The old feed's page lands late, and changes nothing here.
    await act(async () => pull.resolve({ items: [item("n")] }));
    expect(ids(result.current.items)).toEqual(["b"]);
    expect(result.current.refreshing).toBe(false);
  });

  it("key: null neither reads nor writes", async () => {
    seed([item("a")]);
    const { result } = renderHook(() =>
      useFeed(
        async () => ({ items: [item("z")] }),
        ["k"],
        undefined,
        opts({ key: null }),
      ),
    );
    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(ids(result.current.items)).toEqual(["z"]));
    expect(
      ids(
        FEED_CACHE.read<{ items: Item[] }>(KEY, Date.now(), FEED_FRESH_MS)!
          .value.items,
      ),
    ).toEqual(["a"]);
  });
});

describe("useAggregateFeed page-1 cache (inbox)", () => {
  it("paints the cached page instantly and replaces it with the refetch", async () => {
    const key = "guest::inbox|all";
    INBOX_CACHE.write(key, { items: [item("old")] }, Date.now());
    const next = deferred<Page<Item>>();
    const sources = [{ key: "s", fetch: () => next.promise }];
    const { result } = renderHook(() =>
      useAggregateFeed<Item>(
        sources,
        (i) => i.id,
        () => 0,
        ["s"],
        { cache: INBOX_CACHE, key },
      ),
    );
    expect(result.current.loading).toBe(false);
    expect(ids(result.current.items)).toEqual(["old"]);
    await act(async () => next.resolve({ items: [item("new")] }));
    expect(ids(result.current.items)).toEqual(["new"]);
    expect(
      ids(
        INBOX_CACHE.read<{ items: Item[] }>(key, Date.now(), 1e9)!.value.items,
      ),
    ).toEqual(["new"]);
  });

  it("an empty page saved last time is loading from the first frame", async () => {
    const key = "guest::inbox|conversations";
    INBOX_CACHE.write(key, { items: [] }, Date.now());
    const next = deferred<Page<Item>>();
    const sources = [{ key: "s", fetch: () => next.promise }];
    const loading: boolean[] = [];
    renderHook(() => {
      const feed = useAggregateFeed<Item>(
        sources,
        (i) => i.id,
        () => 0,
        ["s"],
        { cache: INBOX_CACHE, key },
      );
      loading.push(feed.loading);
    });
    // Otherwise "No messages" shows for a frame before the skeleton.
    expect(new Set(loading)).toEqual(new Set([true]));
    await act(async () => next.resolve({ items: [] }));
    expect(loading.at(-1)).toBe(false);
  });
});

// ── useFeedData: keys and the Plane-mode pack ──────────────────────────────

const post = (id: string) => ({ id, title: id }) as unknown as Post;
const ALICE = buildId({
  source: "reddit",
  instance: "www.reddit.com",
  kind: "user",
  nativeId: "alice",
});
const BOB = buildId({
  source: "reddit",
  instance: "www.reddit.com",
  kind: "user",
  nativeId: "bob",
});

function redditAs(user: JanusId | null, getFeed: SourceAdapter["getFeed"]) {
  const reddit = makeMockAdapter("reddit", {
    getFeed,
    ...(user
      ? {
          account: {
            id: user,
            source: "reddit",
            instance: "www.reddit.com",
            username: user.split(":").pop()!,
            isGuest: false,
          },
        }
      : {}),
  } as Partial<SourceAdapter>);
  const lemmy = makeMockAdapter("lemmy");
  return { reddit, manager: AccountManager.fromAdapters({ reddit, lemmy }) };
}

function input(
  reddit: SourceAdapter,
  manager: AccountManager,
  over: Partial<FeedDataInput> = {},
): FeedDataInput {
  return {
    offline: false,
    community: null,
    communityAdapter: null,
    multi: null,
    group: null,
    activePool: [reddit],
    effectiveMode: "subscribed",
    mixed: false,
    sort: "Hot",
    timeWindow: undefined,
    feedScope: "reddit",
    accountVersion: 0,
    poolKey: "reddit:www.reddit.com",
    feedMix: "balanced",
    manager,
    reddit,
    ...over,
  };
}

describe("useFeedData page-1 cache", () => {
  it("never paints one account's Subscribed feed for another", async () => {
    const alice = redditAs(ALICE, async () => ({ items: [post("alice-1")] }));
    const first = renderHook(() =>
      useFeedData(input(alice.reddit, alice.manager)),
    );
    await waitFor(() =>
      expect(first.result.current.items.map((p) => p.id)).toEqual(["alice-1"]),
    );
    const aliceKey = first.result.current.cacheKey!;
    first.unmount();

    // Same feed, sort and scope — but Bob is signed in.
    const bob = redditAs(BOB, () => new Promise(() => {}));
    const second = renderHook(() =>
      useFeedData(input(bob.reddit, bob.manager)),
    );
    expect(second.result.current.cacheKey).not.toBe(aliceKey);
    expect(second.result.current.loading).toBe(true);
    expect(second.result.current.items).toEqual([]);
    second.unmount();

    // Alice again: instant.
    const again = redditAs(ALICE, () => new Promise(() => {}));
    const third = renderHook(() =>
      useFeedData(input(again.reddit, again.manager)),
    );
    expect(third.result.current.items.map((p) => p.id)).toEqual(["alice-1"]);
    third.unmount();

    // Alice logs out: her cached feeds are gone.
    invalidateAccountCaches(ALICE);
    const after = redditAs(ALICE, () => new Promise(() => {}));
    const fourth = renderHook(() =>
      useFeedData(input(after.reddit, after.manager)),
    );
    expect(fourth.result.current.loading).toBe(true);
  });

  it("a different sort or scope is a different cache entry", async () => {
    const a = redditAs(ALICE, async () => ({ items: [post("hot-1")] }));
    const hot = renderHook(() => useFeedData(input(a.reddit, a.manager)));
    await waitFor(() => expect(hot.result.current.items).toHaveLength(1));
    hot.unmount();
    const b = redditAs(ALICE, () => new Promise(() => {}));
    const top = renderHook(() =>
      useFeedData(input(b.reddit, b.manager, { sort: "New" })),
    );
    expect(top.result.current.loading).toBe(true);
    top.unmount();
    const c = redditAs(ALICE, () => new Promise(() => {}));
    const all = renderHook(() =>
      useFeedData(input(c.reddit, c.manager, { feedScope: "all" })),
    );
    expect(all.result.current.loading).toBe(true);
  });

  it("offline with no pack: falls back to the cached page 1, labelled as recent browsing, and writes nothing", async () => {
    const a = redditAs(ALICE, async () => ({ items: [post("live-1")] }));
    const online = renderHook(() => useFeedData(input(a.reddit, a.manager)));
    await waitFor(() => expect(online.result.current.items).toHaveLength(1));
    const key = online.result.current.cacheKey!;
    online.unmount();

    const getFeed = jest.fn(async () => ({ items: [post("live-2")] }));
    const b = redditAs(ALICE, getFeed);
    const offline = renderHook(() =>
      useFeedData(input(b.reddit, b.manager, { offline: true })),
    );
    expect(offline.result.current.cacheKey).toBeNull();
    await waitFor(() => expect(offline.result.current.loading).toBe(false));
    expect(offline.result.current.items.map((p) => p.id)).toEqual(["live-1"]);
    expect(offline.result.current.offlineFrom?.source).toBe("cache");
    expect(offline.result.current.offlineFrom?.at).toBeGreaterThan(0);
    expect(getFeed).not.toHaveBeenCalled();
    expect(
      FEED_CACHE.read<{ items: Post[] }>(key, Date.now(), FEED_FRESH_MS)!.value
        .items[0].id,
    ).toBe("live-1");
  });

  it("offline, the pack wins wherever it has the feed", async () => {
    const a = redditAs(ALICE, async () => ({ items: [post("live-1")] }));
    const online = renderHook(() => useFeedData(input(a.reddit, a.manager)));
    await waitFor(() => expect(online.result.current.items).toHaveLength(1));
    online.unmount();

    const packed = post("packed-1");
    savePackedPost(packed);
    upsertPackedItem({
      id: packed.id,
      title: packed.title,
      community: "r/x",
      source: "reddit",
      commentCount: 0,
      origin: "feed",
      status: "packed",
      packedAt: 5,
    });
    const b = redditAs(ALICE, jest.fn());
    const offline = renderHook(() =>
      useFeedData(input(b.reddit, b.manager, { offline: true })),
    );
    await waitFor(() => expect(offline.result.current.loading).toBe(false));
    expect(offline.result.current.items.map((p) => p.id)).toEqual(["packed-1"]);
    expect(offline.result.current.offlineFrom?.source).toBe("pack");
  });

  it("a community feed has one canonical key, independent of the home scope/pool", async () => {
    const community = {
      id: "reddit:www.reddit.com:community:pics",
      handle: "r/pics",
    } as unknown as FeedDataInput["community"];
    const a = redditAs(ALICE, async () => ({ items: [post("c-1")] }));
    const first = renderHook(() =>
      useFeedData(
        input(a.reddit, a.manager, { community, communityAdapter: a.reddit }),
      ),
    );
    await waitFor(() => expect(first.result.current.items).toHaveLength(1));
    first.unmount();
    const b = redditAs(ALICE, () => new Promise(() => {}));
    const second = renderHook(() =>
      useFeedData(
        input(b.reddit, b.manager, {
          community,
          communityAdapter: b.reddit,
          feedScope: "all",
          poolKey: "other",
        }),
      ),
    );
    // Instant paint from the same entry.
    expect(second.result.current.items.map((p) => p.id)).toEqual(["c-1"]);
    expect(second.result.current.cacheKey).toBe(
      communityFeedCacheKey({
        accountIds: [ALICE],
        communityId: "reddit:www.reddit.com:community:pics",
        sort: "Hot",
      }),
    );
  });

  it("a typed name turning out to be spelled differently keeps the list", async () => {
    const named = (name: string) =>
      ({
        id: `reddit:www.reddit.com:community:${name}`,
        handle: `r/${name}`,
      }) as unknown as FeedDataInput["community"];
    const getFeed = jest.fn(async () => ({ items: [post("c-1")] }));
    const { reddit, manager } = redditAs(ALICE, getFeed);
    const { result, rerender } = renderHook(
      ({ name }: { name: string }) =>
        useFeedData(
          input(reddit, manager, {
            community: named(name),
            communityAdapter: reddit,
          }),
        ),
      { initialProps: { name: "askreddit" } },
    );
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    const { items, listGen, cacheKey } = result.current;
    rerender({ name: "AskReddit" });
    await act(async () => {});
    expect(result.current.items).toBe(items);
    expect(result.current.listGen).toBe(listGen);
    expect(result.current.cacheKey).toBe(cacheKey);
    expect(getFeed).toHaveBeenCalledTimes(1);
  });
});

// ── FeedScreen: instant paint, filters, the "N new posts" pill ─────────────

const posts: Post[] = lemmyListFixture.posts.map((pv: unknown) =>
  mapLemmyPost(pv, "lemmy.world"),
);
const freshPost: Post = {
  ...posts[0],
  id: buildId({
    source: "lemmy",
    instance: "lemmy.world",
    kind: "post",
    nativeId: "9999",
  }),
  dedupKey: "https://lemmy.world/post/9999" as Post["dedupKey"],
  title: "A brand new post",
  media: [],
};

function renderFeed(
  getFeed: SourceAdapter["getFeed"],
  settings: Partial<typeof DEFAULT_SETTINGS> = {},
) {
  return renderWithAdapters(
    <SettingsProvider initial={{ ...DEFAULT_SETTINGS, ...settings }}>
      <FeedScreen
        navigation={{ ...mockNavigation, isFocused: () => true } as any}
        route={mockRoute(undefined) as any}
      />
    </SettingsProvider>,
    {
      adapters: makeAdapters({ lemmy: { getFeed } }),
      initialSource: "lemmy",
    },
  );
}

describe("FeedScreen with a cached page 1", () => {
  beforeEach(() => {
    __resetFirstRunForTests();
    updateFirstRun({ status: "legacy" });
  });

  afterEach(() => jest.restoreAllMocks());

  /** Load the feed once; then let `ageMs` pass (default: past the floor). */
  async function warmCache(ageMs = FEED_REVALIDATE_MIN_MS + 1) {
    const first = renderFeed(async () => ({ items: posts, nextCursor: "c2" }));
    await screen.findByText("A local image post");
    first.unmount();
    const realNow = Date.now.bind(Date);
    jest.spyOn(Date, "now").mockImplementation(() => realNow() + ageMs);
  }

  it("re-entering a feed fetched moments ago paints it without a request", async () => {
    await warmCache(30_000);
    const getFeed = jest.fn(() => new Promise<Page<Post>>(() => {}));
    renderFeed(getFeed);
    expect(screen.getByText("A local image post")).toBeTruthy();
    await settle();
    expect(getFeed).not.toHaveBeenCalled();
  });

  it("paints cached posts with no skeleton, mutes applied", async () => {
    await warmCache();
    renderFeed(() => new Promise(() => {}), {
      filters: {
        ...DEFAULT_SETTINGS.filters,
        mutedCommunities: [posts[1].community.id],
      },
    });
    // Synchronously on mount — the network never answered.
    expect(screen.getByText("A local image post")).toBeTruthy();
    expect(screen.queryByText("A federated link post")).toBeNull();
    await settle();
  });

  it("swaps fresh posts in while at the top", async () => {
    await warmCache();
    const next = deferred<Page<Post>>();
    renderFeed(() => next.promise);
    expect(screen.getByText("A local image post")).toBeTruthy();
    await act(async () => next.resolve({ items: [freshPost, ...posts] }));
    expect(await screen.findByText("A brand new post")).toBeTruthy();
    expect(screen.queryByTestId("feed-new-posts")).toBeNull();
  });

  it("scrolled down: holds fresh posts behind the pill; tapping shows them", async () => {
    await warmCache();
    const next = deferred<Page<Post>>();
    renderFeed(() => next.promise);
    const list = screen.UNSAFE_getByType(FlashList);
    act(() =>
      list.props.onScroll({ nativeEvent: { contentOffset: { x: 0, y: 900 } } }),
    );
    await act(async () => next.resolve({ items: [freshPost, ...posts] }));
    const pill = await screen.findByTestId("feed-new-posts");
    expect(screen.getByText("1 new post")).toBeTruthy();
    expect(screen.queryByText("A brand new post")).toBeNull();
    fireEvent.press(pill);
    await waitFor(() =>
      expect(screen.getByText("A brand new post")).toBeTruthy(),
    );
    expect(screen.queryByTestId("feed-new-posts")).toBeNull();
  });
});

describe("useFeedSwapGate / useFeedCacheSync", () => {
  const scrollTo = (y: number) =>
    ({ nativeEvent: { contentOffset: { x: 0, y } } }) as any;

  it("swaps only when focused and at the top (list) / untouched (grid)", () => {
    let focused = true;
    const nav = { isFocused: () => focused };
    const list = renderHook(() => useFeedSwapGate(nav, "list")).result.current;
    expect(list.canSwap()).toBe(true);
    list.onScroll(scrollTo(SWAP_TOP_SLOP + 1));
    expect(list.canSwap()).toBe(false);
    list.onScroll(scrollTo(0));
    expect(list.canSwap()).toBe(true);
    focused = false; // a post or the Reel is on top
    expect(list.canSwap()).toBe(false);

    focused = true;
    const grid = renderHook(() => useFeedSwapGate(nav, "gallery")).result
      .current;
    expect(grid.canSwap()).toBe(true);
    grid.onTouchStart();
    expect(grid.canSwap()).toBe(false);
    grid.reset();
    expect(grid.canSwap()).toBe(true);
  });

  it("writes votes and saves made anywhere into the cached page 1", async () => {
    const key = "guest::feed|votes";
    const p1 = { ...post("p1"), userVote: 0, score: 1, saved: false };
    FEED_CACHE.write(key, { items: [p1] }, Date.now());
    const gate = renderHook(() => useFeedSwapGate({}, "list")).result.current;
    const { rerender } = renderHook(
      ({ viewerVersion }: { viewerVersion: number }) =>
        useFeedCacheSync({ cacheKey: key, listGen: 0, gate, viewerVersion }),
      { initialProps: { viewerVersion: viewerPostsVersion() } },
    );
    await castPostVote(
      { vote: async () => ({ userVote: 1, score: 2 }) },
      p1,
      1,
    );
    await setPostSaved({ save: async () => {} }, p1, true);
    rerender({ viewerVersion: viewerPostsVersion() });
    const cached = FEED_CACHE.read<{ items: Post[] }>(key, Date.now(), 1e9)!
      .value.items[0];
    expect(cached).toMatchObject({ userVote: 1, score: 2, saved: true });
  });

  it("a refused vote or save comes back out of the cached page 1", async () => {
    const key = "guest::feed|refused";
    const p1 = { ...post("p1"), userVote: 0, score: 1, saved: false };
    FEED_CACHE.write(key, { items: [p1] }, Date.now());
    const cached = () =>
      FEED_CACHE.read<{ items: Post[] }>(key, Date.now(), 1e9)!.value.items[0];
    const gate = renderHook(() => useFeedSwapGate({}, "list")).result.current;
    const { rerender } = renderHook(
      ({ viewerVersion }: { viewerVersion: number }) =>
        useFeedCacheSync({ cacheKey: key, listGen: 0, gate, viewerVersion }),
      { initialProps: { viewerVersion: viewerPostsVersion() } },
    );
    const vote = deferred<never>();
    const save = deferred<never>();
    const voting = castPostVote({ vote: () => vote.promise }, p1, 1);
    const saving = setPostSaved({ save: () => save.promise }, p1, true);
    rerender({ viewerVersion: viewerPostsVersion() });
    expect(cached()).toMatchObject({ userVote: 1, score: 2, saved: true });
    vote.reject(new Error("refused"));
    save.reject(new Error("refused"));
    await Promise.all([voting, saving]);
    rerender({ viewerVersion: viewerPostsVersion() });
    expect(cached()).toMatchObject({ userVote: 0, score: 1, saved: false });
  });
});
