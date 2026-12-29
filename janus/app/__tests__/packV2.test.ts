import type { Post } from "../../core/model";
import {
  migrateManifest,
  getPackManifest,
  listPackedItems,
  upsertPackedItem,
  savePackedPost,
  getPackedPost,
  isPackedPost,
  clearPack,
  packStats,
  packBreakdown,
  removePackedGroup,
  removePackedItem,
  openPackSession,
  beginPackSession,
  finishPackSession,
  packContentAt,
  packedFeedPage,
  type PackedItem,
} from "../offlinePack";
import {
  runPack,
  fetchPostsUpTo,
  EST_BYTES_PER_IMAGE,
  MAX_RATE_LIMIT_WAITS,
  type PackProgress,
} from "../packer";
import { manifestFreshness, packEtaMs } from "../packPlanner";
import {
  PACK_RATE_LIMIT_COOLDOWN_MS,
  PACK_STALE_MS,
  shouldAutoRefresh,
} from "../packAutoRefresh";
import { RateLimitError } from "../../core/errors";
import { RequestDeferredError } from "../../core/requestBudget";
import {
  COMMENTS_CACHE,
  COMMUNITY_ABOUT_CACHE,
  SUBSCRIPTIONS_CACHE,
  commentsCacheKey,
  invalidateAccountCaches,
  subscriptionsCacheKey,
} from "../contentCaches";
import { FEED_CACHE, communityFeedCacheKey } from "../feedCache";
import { browsingCacheStats, clearBrowsingCache } from "../browsingCache";
import { addReadLater, __resetReadLater } from "../readLater";
import { __resetThreadSeries } from "../threadSeries";

jest.mock("../communityPrefs", () => ({
  getCommunitySort: jest.fn(async () => undefined),
}));

const store = () =>
  (globalThis as unknown as { __mmkvById: Map<string, Map<string, string>> })
    .__mmkvById;

const rPost = (n: string, over: Partial<Post> = {}): Post =>
  ({
    id: `reddit:www.reddit.com:post:${n}`,
    dedupKey: `reddit:${n}`,
    source: "reddit",
    instance: "www.reddit.com",
    title: `Post ${n}`,
    community: {
      id: "reddit:www.reddit.com:community:pics",
      handle: "r/pics",
    },
    commentCount: 5,
    createdAt: 1,
    media: [],
    ...over,
  }) as unknown as Post;

const lPost = (n: string): Post =>
  ({
    id: `lemmy:lemmy.world:post:${n}`,
    dedupKey: `lemmy:${n}`,
    source: "lemmy",
    instance: "lemmy.world",
    title: `Lemmy ${n}`,
    community: { id: "lemmy:lemmy.world:community:tech", handle: "tech" },
    commentCount: 3,
    createdAt: 1,
    media: [],
  }) as unknown as Post;

function adapter(
  source: "reddit" | "lemmy",
  over: Record<string, unknown> = {},
) {
  return {
    source,
    instance: source === "reddit" ? "www.reddit.com" : "lemmy.world",
    account: {
      id: `${source}:x:user:me`,
      isGuest: false,
    },
    capabilities: {
      sorts: {
        feed: [{ id: source === "reddit" ? "hot" : "Active" }],
        comment: [{ id: source === "reddit" ? "top" : "Top" }],
      },
    },
    getPost: jest.fn(async (id: string) => rPost(id.split(":").pop()!)),
    getComments: jest.fn(async () => ({ items: [{ id: "c1" }] })),
    getFeed: jest.fn(async () => ({ items: [] })),
    getUserContent: jest.fn(async () => ({ items: [] })),
    ...over,
  } as any;
}

function deps(reddit: any, lemmy: any, over: Record<string, unknown> = {}) {
  return {
    reddit,
    lemmy,
    adapterForEntity: (e: { source: string }) =>
      e.source === "reddit" ? reddit : lemmy,
    resolveSort: async (a: any) => (a.source === "reddit" ? "top" : "Top"),
    prefetchImage: jest.fn(async () => true),
    sleep: async () => {},
    now: () => 1_000,
    paceMs: 0,
    ...over,
  } as any;
}

const feedOnly = { readLater: false, series: false, feedSnapshot: true };

const row = (id: string, over: Partial<PackedItem> = {}): PackedItem => ({
  id,
  title: id,
  community: "r/pics",
  source: "reddit",
  commentCount: 10,
  origin: "feed",
  status: "packed",
  ...over,
});

beforeEach(async () => {
  clearPack();
  __resetReadLater();
  __resetThreadSeries();
});

describe("manifest migration (v1 → v2)", () => {
  it("reads a v1 manifest as a completed session, keeping every row", () => {
    const v1 = { packedAt: 500, items: [row("a"), row("b")] };
    expect(migrateManifest(v1)).toEqual({
      version: 2,
      packedAt: 500,
      items: v1.items,
      session: { startedAt: 500, complete: true, endedAt: 500 },
    });
  });

  it("v1 data on disk keeps working through the public API", () => {
    store()
      .get("janus.offlinePack.v1")!
      .set("manifest", JSON.stringify({ packedAt: 7, items: [row("old")] }));
    expect(getPackManifest()?.packedAt).toBe(7);
    expect(openPackSession()).toBeNull();
    expect(isPackedPost("old")).toBe(true);
  });

  it("rejects junk and drops malformed rows", () => {
    expect(migrateManifest(null)).toBeNull();
    expect(migrateManifest({ items: [] })).toBeNull();
    expect(
      migrateManifest({
        packedAt: 1,
        items: [row("ok"), { nope: 1 }, null],
      })?.items.map((i) => i.id),
    ).toEqual(["ok"]);
  });
});

describe("refresh in place (no up-front wipe)", () => {
  const seedOld = () => {
    beginPackSession(10);
    savePackedPost(rPost("old"));
    upsertPackedItem(row(rPost("old").id, { packedAt: 10 }));
    finishPackSession(20, { complete: true });
  };

  it("a stopped run keeps the old pack AND what it got, and leaves the session open", async () => {
    seedOld();
    const reddit = adapter("reddit", {
      getFeed: jest.fn(async () => ({ items: [rPost("n1"), rPost("n2")] })),
    });
    let n = 0;
    const summary = await runPack(
      feedOnly,
      deps(reddit, adapter("lemmy"), {
        shouldStop: () => {
          // Stop after the first thread lands.
          return (
            listPackedItems().some((i) => i.id === rPost("n1").id) && ++n > 0
          );
        },
      }),
    );
    expect(summary.cancelled).toBe(true);
    expect(summary.interrupted).toBe("stopped");
    const ids = listPackedItems().map((i) => i.id);
    expect(ids).toEqual(
      expect.arrayContaining([rPost("old").id, rPost("n1").id]),
    );
    expect(getPackedPost(rPost("old").id)).not.toBeNull();
    expect(openPackSession()).toMatchObject({
      complete: false,
      reason: "stopped",
    });
    // The pack's age is unchanged — it'll still read as stale and refresh.
    expect(getPackManifest()?.packedAt).toBe(20);
  });

  it("Continue (resume) skips what already landed and finishes; a complete run prunes untouched rows", async () => {
    seedOld();
    const getComments = jest.fn(async () => ({ items: [{ id: "c" }] }));
    const reddit = adapter("reddit", {
      getFeed: jest.fn(async () => ({ items: [rPost("n1"), rPost("n2")] })),
      getComments,
    });
    let stop = true;
    await runPack(
      feedOnly,
      deps(reddit, adapter("lemmy"), {
        now: () => 100,
        shouldStop: () =>
          stop && listPackedItems().some((i) => i.id === rPost("n1").id),
      }),
    );
    expect(getComments).toHaveBeenCalledTimes(1);
    // The page a thread open would ask for, not a shorter one.
    expect(getComments).toHaveBeenCalledWith(rPost("n1").id, { sort: "top" });
    stop = false;
    const summary = await runPack(
      feedOnly,
      deps(reddit, adapter("lemmy"), { now: () => 200, resume: true }),
    );
    expect(summary.skipped).toBe(1);
    expect(summary.packed).toBe(1);
    expect(getComments).toHaveBeenCalledTimes(2); // n2 only
    expect(openPackSession()).toBeNull();
    // The old row wasn't in this pack's scope any more: pruned.
    expect(
      listPackedItems()
        .map((i) => i.id)
        .sort(),
    ).toEqual([rPost("n1").id, rPost("n2").id].sort());
    expect(getPackedPost(rPost("old").id)).toBeNull();
    expect(getPackManifest()?.packedAt).toBe(200);
  });

  it("a stop before any thread is gathered keeps the whole pack (never a 'complete' run that prunes)", async () => {
    seedOld();
    const reddit = adapter("reddit", {
      getFeed: jest.fn(async () => ({ items: [rPost("n1")] })),
    });
    const summary = await runPack(
      feedOnly,
      deps(reddit, adapter("lemmy"), {
        shouldStop: () => true, // e.g. backgrounded during a background refresh
        stopReason: "background",
      }),
    );
    expect(summary.cancelled).toBe(true);
    expect(summary.interrupted).toBe("background");
    expect(listPackedItems().map((i) => i.id)).toEqual([rPost("old").id]);
    expect(getPackedPost(rPost("old").id)).not.toBeNull();
    expect(openPackSession()).toMatchObject({
      complete: false,
      reason: "background",
    });
    expect(getPackManifest()?.packedAt).toBe(20);
  });

  it("a stop mid-gather (targets partly collected) is interrupted too", async () => {
    seedOld();
    let gathered = 0;
    const reddit = adapter("reddit", {
      getFeed: jest.fn(async () => {
        gathered++;
        return { items: [rPost("n1")] };
      }),
    });
    const getComments = reddit.getComments;
    const summary = await runPack(
      feedOnly,
      deps(reddit, adapter("lemmy"), { shouldStop: () => gathered > 0 }),
    );
    expect(summary.interrupted).toBe("stopped");
    expect(getComments).not.toHaveBeenCalled();
    expect(listPackedItems().map((i) => i.id)).toContain(rPost("old").id);
  });

  it("a stop in the middle of a thread's images leaves it partial, and Continue re-packs it", async () => {
    const withImages = rPost("img", {
      media: [
        { kind: "image", url: "https://i.example/a.jpg" },
        { kind: "image", url: "https://i.example/b.jpg" },
      ],
    } as Partial<Post>);
    const reddit = adapter("reddit", {
      getFeed: jest.fn(async () => ({ items: [withImages] })),
    });
    let stop = false;
    const prefetchImage = jest.fn(async () => {
      stop = true; // the user taps Stop as the first image lands
      return true;
    });
    const first = await runPack(
      feedOnly,
      deps(reddit, adapter("lemmy"), {
        prefetchImage,
        shouldStop: () => stop,
        now: () => 100,
      }),
    );
    expect(first.interrupted).toBe("stopped");
    expect(listPackedItems()[0]).toMatchObject({
      status: "partial",
      imagesPacked: 1,
    });
    stop = false;
    prefetchImage.mockImplementation(async () => true);
    const resumed = await runPack(
      feedOnly,
      deps(reddit, adapter("lemmy"), {
        prefetchImage,
        resume: true,
        now: () => 200,
      }),
    );
    expect(resumed.skipped).toBe(0);
    expect(resumed.packed).toBe(1);
    expect(listPackedItems()[0]).toMatchObject({
      status: "packed",
      imagesPacked: 2,
    });
  });

  it("a failed comments fetch keeps the row's earlier sort hint (its page is still cached)", async () => {
    const reddit = adapter("reddit", {
      getFeed: jest.fn(async () => ({ items: [rPost("n1")] })),
    });
    await runPack(feedOnly, deps(reddit, adapter("lemmy"), { now: () => 10 }));
    expect(listPackedItems()[0]).toMatchObject({
      sort: "top",
      commentsPacked: 1,
    });
    reddit.getComments = jest.fn(async () => {
      throw new Error("500");
    });
    await runPack(feedOnly, deps(reddit, adapter("lemmy"), { now: () => 20 }));
    expect(listPackedItems()[0]).toMatchObject({
      status: "partial",
      sort: "top",
      commentsPacked: 1,
    });
  });

  it("losing signal mid-pack stops cleanly instead of writing comment-less rows", async () => {
    seedOld();
    let offline = false;
    const reddit = adapter("reddit", {
      getFeed: jest.fn(async () => ({ items: [rPost("n1"), rPost("n2")] })),
      getComments: jest.fn(async () => {
        offline = true; // the radio drops after the first thread
        return { items: [] };
      }),
    });
    const summary = await runPack(
      feedOnly,
      deps(reddit, adapter("lemmy"), { isOffline: () => offline }),
    );
    expect(summary.interrupted).toBe("offline");
    expect(summary.packed).toBe(1);
    expect(
      listPackedItems().find((i) => i.id === rPost("n2").id),
    ).toBeUndefined();
    expect(
      listPackedItems().find((i) => i.id === rPost("old").id),
    ).toBeDefined();
  });

  it("a source that fails to gather keeps its old rows through a completed refresh", async () => {
    beginPackSession(10);
    upsertPackedItem(
      row("l-old", {
        source: "lemmy",
        origin: "feed",
        packedAt: 10,
      }),
    );
    finishPackSession(20, { complete: true });
    const lemmy = adapter("lemmy", {
      getFeed: jest.fn(async () => {
        throw new Error("lemmy down");
      }),
    });
    const reddit = adapter("reddit", {
      getFeed: jest.fn(async () => ({ items: [rPost("n1")] })),
    });
    const summary = await runPack(feedOnly, deps(reddit, lemmy));
    expect(summary.failed).toBe(1);
    expect(listPackedItems().map((i) => i.id)).toContain("l-old");
  });

  it("awaits the gate before every thread (pauses while backgrounded)", async () => {
    const order: string[] = [];
    const reddit = adapter("reddit", {
      getFeed: jest.fn(async () => ({ items: [rPost("a"), rPost("b")] })),
      getComments: jest.fn(async (id: string) => {
        order.push(`fetch:${id.split(":").pop()}`);
        return { items: [] };
      }),
    });
    await runPack(
      feedOnly,
      deps(reddit, adapter("lemmy"), {
        gate: async () => {
          order.push("gate");
        },
      }),
    );
    expect(order).toEqual(["gate", "fetch:a", "gate", "fetch:b"]);
  });
});

describe("what landed, measured", () => {
  const imagePost = rPost("img", {
    media: [
      {
        kind: "image",
        url: "https://i/1",
        thumbnailUrl: "https://t/1",
        isNSFW: false,
      },
    ],
  } as Partial<Post>);

  it("records sort, comment count, images and bytes per row; a false prefetch is a failure", async () => {
    const reddit = adapter("reddit", {
      getFeed: jest.fn(async () => ({ items: [imagePost] })),
      getComments: jest.fn(async () => ({
        items: [{ id: "c1" }, { id: "c2" }],
      })),
    });
    const summary = await runPack(
      feedOnly,
      deps(reddit, adapter("lemmy"), {
        prefetchImage: jest.fn(async (u: string) => u !== "https://i/1"),
        imageBytes: async () => 5_000,
      }),
    );
    const r = listPackedItems()[0];
    expect(r).toMatchObject({
      status: "partial",
      sort: "top",
      commentsPacked: 2,
      imagesPacked: 1,
      imagesFailed: 1,
      imagesSkipped: false,
      imageBytes: 5_000,
      communityId: "reddit:www.reddit.com:community:pics",
    });
    expect(r.textBytes).toBeGreaterThan(0);
    expect(summary.bytes).toBe(r.textBytes! + 5_000);
  });

  it("falls back to an estimate when the disk cache can't measure", async () => {
    const reddit = adapter("reddit", {
      getFeed: jest.fn(async () => ({ items: [imagePost] })),
    });
    await runPack(feedOnly, deps(reddit, adapter("lemmy")));
    expect(listPackedItems()[0].imageBytes).toBe(2 * EST_BYTES_PER_IMAGE);
  });

  it("a text-only row doesn't claim its images are on disk", async () => {
    const reddit = adapter("reddit", {
      getFeed: jest.fn(async () => ({ items: [imagePost] })),
    });
    await runPack(
      { ...feedOnly, includeImages: false },
      deps(reddit, adapter("lemmy")),
    );
    expect(listPackedItems()[0].imagesSkipped).toBe(true);
    expect(isPackedPost(imagePost.id)).toBe(false);
  });

  it("the size budget ends the run as a complete pack", async () => {
    const reddit = adapter("reddit", {
      getFeed: jest.fn(async () => ({
        items: [rPost("a"), rPost("b"), rPost("c")],
      })),
    });
    const summary = await runPack(
      { ...feedOnly, budgetBytes: 1 },
      deps(reddit, adapter("lemmy")),
    );
    expect(summary.budgetReached).toBe(true);
    expect(summary.packed).toBe(1);
    expect(summary.cancelled).toBe(false);
    expect(openPackSession()).toBeNull();
  });
});

describe("scope: saved posts, paging, feed-cache seeding", () => {
  it("packs each signed-in account's saved posts (not saved comments)", async () => {
    const reddit = adapter("reddit", {
      getUserContent: jest.fn(async () => ({
        items: [rPost("s1"), { id: "comment", postId: "x", body: {} }],
      })),
    });
    const summary = await runPack(
      { readLater: false, saved: true, series: false, feedSnapshot: false },
      deps(reddit, adapter("lemmy"), { savedSources: [reddit] }),
    );
    expect(reddit.getUserContent).toHaveBeenCalledWith(
      "reddit:x:user:me",
      "saved",
      { limit: 50 },
    );
    expect(summary.packed).toBe(1);
    expect(listPackedItems()[0]).toMatchObject({ origin: "saved" });
  });

  it("keeps Saved and Read Later out of the offline feed unless the feed had them too", async () => {
    addReadLater(rPost("rl"));
    const reddit = adapter("reddit", {
      getUserContent: jest.fn(async () => ({
        items: [rPost("s1"), rPost("both")],
      })),
      getFeed: jest.fn(async () => ({
        items: [rPost("f1"), rPost("both")],
      })),
    });
    await runPack(
      { readLater: true, saved: true, series: false, feedSnapshot: true },
      deps(reddit, adapter("lemmy"), { savedSources: [reddit] }),
    );
    const rows = listPackedItems();
    expect(rows.map((r) => [r.id.split(":").pop(), r.origin])).toEqual([
      ["rl", "readLater"],
      ["s1", "saved"],
      ["both", "saved"],
      ["f1", "feed"],
    ]);
    expect(rows.find((r) => r.id.endsWith(":both"))?.inFeed).toBe(true);
    // Every row is still packed and openable — just not in the feed.
    expect(getPackedPost(rPost("s1").id)).not.toBeNull();
    expect(
      packedFeedPage({ limit: 25 }).items.map((p) => p.id.split(":").pop()),
    ).toEqual(["both", "f1"]);
  });

  it("fetchPostsUpTo pages Lemmy at 50 (it rejects limit 100)", async () => {
    const lemmy = adapter("lemmy", {
      getFeed: jest
        .fn()
        .mockResolvedValueOnce({
          items: Array.from({ length: 50 }, (_, i) => lPost(`a${i}`)),
          nextCursor: 2,
        })
        .mockResolvedValueOnce({
          items: Array.from({ length: 50 }, (_, i) => lPost(`b${i}`)),
          nextCursor: 3,
        }),
    });
    const page = await fetchPostsUpTo(
      lemmy,
      { listingType: "Subscribed" },
      100,
    );
    expect(page.items).toHaveLength(100);
    expect(lemmy.getFeed.mock.calls.map((c: any[]) => c[1])).toEqual([
      { limit: 50 },
      { limit: 50, cursor: 2 },
    ]);
  });

  describe("posts the filters hide", () => {
    /** p0, p1, p2, … for as long as anyone asks. */
    const endless = (source: "reddit" | "lemmy") => {
      let n = 0;
      return adapter(source, {
        getFeed: jest.fn(async (_q: unknown, page: { limit: number }) => ({
          items: Array.from({ length: page.limit }, () => rPost(`p${n++}`)),
          nextCursor: `t3_${n}`,
        })),
      });
    };
    const hides = (rest: number, every: number) => (p: Post) =>
      Number(p.id.split(":p").pop()) % every === rest;
    const limits = (a: any) =>
      a.getFeed.mock.calls.map((c: any[]) => c[1].limit);

    it("costs no request to replace a few", async () => {
      const reddit = endless("reddit");
      const page = await fetchPostsUpTo(reddit, {}, 8, undefined, hides(4, 9));
      expect(page.items).toHaveLength(8);
      expect(page.items.some(hides(4, 9))).toBe(false);
      expect(limits(reddit)).toEqual([25]);
      // The cursor continues what was read, hidden and spare posts included.
      expect(page.raw).toHaveLength(25);
      expect(page.nextCursor).toBe("t3_25");
    });

    it("isn't worth a request when the listing is nearly full", async () => {
      // The biggest pages there are: no room for spares.
      const reddit = endless("reddit");
      const lemmy = endless("lemmy");
      const few = hides(4, 9);
      const [r, l] = [
        await fetchPostsUpTo(reddit, {}, 100, undefined, few),
        await fetchPostsUpTo(lemmy, {}, 100, undefined, few),
      ];
      expect(limits(reddit)).toEqual([100]);
      expect(limits(lemmy)).toEqual([50, 50]);
      expect(r.items).toHaveLength(89);
      expect(l.items).toHaveLength(89);
    });

    it("reads one page on when half of them are", async () => {
      const reddit = endless("reddit");
      const page = await fetchPostsUpTo(reddit, {}, 30, undefined, hides(1, 2));
      expect(page.items).toHaveLength(30);
      expect(limits(reddit)).toEqual([40, 25]);
    });
  });

  it("gives up on a listing the filters hide whole, after one more page", async () => {
    const reddit = adapter("reddit", {
      getFeed: jest.fn(async () => ({
        items: Array.from({ length: 25 }, (_, i) => rPost(`x${i}`)),
        nextCursor: "t3_more",
      })),
    });
    const page = await fetchPostsUpTo(reddit, {}, 25, undefined, () => true);
    expect(page.items).toEqual([]);
    expect(reddit.getFeed).toHaveBeenCalledTimes(2);
  });

  it("filters the home feed and communities, never your own picks, and caches the page unfiltered", async () => {
    await addReadLater(rPost("rl", { title: "hide me" }));
    const reddit = adapter("reddit", {
      getPost: jest.fn(async () => rPost("rl", { title: "hide me" })),
      getFeed: jest.fn(async (q: { communityId?: string }) => ({
        items: q.communityId
          ? [rPost("c1"), rPost("c2", { title: "hide me" })]
          : [rPost("f1", { title: "hide me" }), rPost("f2")],
      })),
    });
    const community = "reddit:www.reddit.com:community:pics";
    const asked: boolean[] = [];
    await runPack(
      {
        readLater: true,
        series: false,
        feedSnapshot: true,
        communities: [{ id: community, handle: "r/pics" }],
      },
      deps(reddit, adapter("lemmy"), {
        accountIds: ["reddit:x:user:me"],
        feedSortFor: async () => "new",
        exclude: (p: Post, where: { pickedCommunity: boolean }) => {
          asked.push(where.pickedCommunity);
          return p.title === "hide me";
        },
      }),
    );
    expect(
      listPackedItems()
        .map((r) => r.id.split(":").pop())
        .sort(),
    ).toEqual(["c1", "f2", "rl"]);
    expect(asked).toEqual([true, true, false, false]);
    const key = communityFeedCacheKey({
      accountIds: ["reddit:x:user:me"],
      communityId: community,
      sort: "new",
    });
    expect(
      FEED_CACHE.read<{ items: Post[] }>(key, 1_000, 1)?.value.items,
    ).toHaveLength(2);
  });

  it("seeds a packed community's page 1 into the feed cache under the community screen's key", async () => {
    const reddit = adapter("reddit", {
      getFeed: jest
        .fn()
        .mockResolvedValueOnce({ items: [rPost("c1")], nextCursor: "t3_x" })
        .mockResolvedValue({ items: [] }),
    });
    await runPack(
      {
        readLater: false,
        series: false,
        feedSnapshot: false,
        communities: [
          { id: "reddit:www.reddit.com:community:pics", handle: "r/pics" },
        ],
      },
      deps(reddit, adapter("lemmy"), {
        accountIds: ["reddit:x:user:me"],
        feedSortFor: async () => "new",
      }),
    );
    expect(reddit.getFeed).toHaveBeenNthCalledWith(
      1,
      { communityId: "reddit:www.reddit.com:community:pics", sort: "new" },
      { limit: 25 },
    );
    const key = communityFeedCacheKey({
      accountIds: ["reddit:x:user:me"],
      communityId: "reddit:www.reddit.com:community:pics",
      sort: "new",
    });
    expect(
      FEED_CACHE.read<{ items: Post[]; nextCursor: string }>(key, 1_000, 1)
        ?.value,
    ).toMatchObject({ items: [{ id: rPost("c1").id }] });
  });

  it("Mix packs Top this week and Hot, interleaved and de-duplicated", async () => {
    const reddit = adapter("reddit", {
      getFeed: jest.fn(async (q: { sort: string }) => ({
        items:
          q.sort === "top"
            ? [rPost("t1"), rPost("both"), rPost("t2")]
            : [rPost("h1"), rPost("both")],
      })),
    });
    await runPack(
      {
        readLater: false,
        series: false,
        feedSnapshot: false,
        communities: [
          { id: "reddit:www.reddit.com:community:pics", handle: "r/pics" },
        ],
        communityLimit: 5,
        sort: "mix",
      },
      deps(reddit, adapter("lemmy"), {
        accountIds: ["reddit:x:user:me"],
        feedSortFor: async () => "hot",
      }),
    );
    // Overrides the community's own sort; the first listing takes the odd post.
    expect(reddit.getFeed.mock.calls.map((c: any[]) => [c[0], c[1]])).toEqual([
      [
        {
          communityId: "reddit:www.reddit.com:community:pics",
          sort: "top",
          timeWindow: "week",
        },
        { limit: 3 },
      ],
      [
        { communityId: "reddit:www.reddit.com:community:pics", sort: "hot" },
        { limit: 2 },
      ],
    ]);
    expect(listPackedItems().map((r) => r.id.split(":").pop())).toEqual([
      "t1",
      "h1",
      "both",
      "t2",
    ]);
    // A mixed page isn't the screen's page 1: nothing seeded under "hot".
    const key = communityFeedCacheKey({
      accountIds: ["reddit:x:user:me"],
      communityId: "reddit:www.reddit.com:community:pics",
      sort: "hot",
    });
    expect(FEED_CACHE.read(key, 1_000, 1)).toBeNull();
  });

  it("a single pack sort fetches the home feed under it", async () => {
    const reddit = adapter("reddit");
    const lemmy = adapter("lemmy");
    await runPack(
      {
        readLater: false,
        series: false,
        feedSnapshot: true,
        sort: "topDay",
      },
      deps(reddit, lemmy, { feedLimit: 10 }),
    );
    expect(reddit.getFeed).toHaveBeenCalledWith(
      { listingType: "home", sort: "top", timeWindow: "day" },
      { limit: 10 },
    );
    expect(lemmy.getFeed).toHaveBeenCalledWith(
      { listingType: "Subscribed", sort: "top", timeWindow: "day" },
      { limit: 10 },
    );
  });

  it("Top/Controversial community sorts fetch and seed under the screen's time window", async () => {
    const reddit = adapter("reddit", {
      capabilities: {
        sorts: {
          feed: [{ id: "hot" }, { id: "top", needsTimeWindow: true }],
          comment: [{ id: "top" }],
        },
      },
      getFeed: jest
        .fn()
        .mockResolvedValueOnce({ items: [rPost("c1")] })
        .mockResolvedValue({ items: [] }),
    });
    await runPack(
      {
        readLater: false,
        series: false,
        feedSnapshot: false,
        communities: [
          { id: "reddit:www.reddit.com:community:pics", handle: "r/pics" },
        ],
      },
      deps(reddit, adapter("lemmy"), {
        accountIds: ["reddit:x:user:me"],
        feedSortFor: async () => "top",
        topTimeWindow: "week",
      }),
    );
    expect(reddit.getFeed).toHaveBeenNthCalledWith(
      1,
      {
        communityId: "reddit:www.reddit.com:community:pics",
        sort: "top",
        timeWindow: "week",
      },
      { limit: 25 },
    );
    const key = communityFeedCacheKey({
      accountIds: ["reddit:x:user:me"],
      communityId: "reddit:www.reddit.com:community:pics",
      sort: "top",
      timeWindow: "week",
    });
    expect(FEED_CACHE.read(key, 1_000, 1)).not.toBeNull();
  });

  it("a community's remembered time range beats Settings' default, as on its screen", async () => {
    const reddit = adapter("reddit", {
      capabilities: {
        sorts: {
          feed: [{ id: "top", needsTimeWindow: true }],
          comment: [{ id: "top" }],
        },
      },
    });
    const remembered: Record<string, "all"> = {
      "reddit:www.reddit.com:community:pics": "all",
    };
    await runPack(
      {
        readLater: false,
        series: false,
        feedSnapshot: false,
        communities: [
          { id: "reddit:www.reddit.com:community:pics", handle: "r/pics" },
          { id: "reddit:www.reddit.com:community:news", handle: "r/news" },
        ],
      },
      deps(reddit, adapter("lemmy"), {
        feedSortFor: async () => "top",
        topTimeWindow: "week",
        feedWindowFor: async (id: string) => remembered[id],
      }),
    );
    expect(
      (reddit.getFeed as jest.Mock).mock.calls.map(([q]) => q.timeWindow),
    ).toEqual(["all", "week"]);
  });

  it("read-later posts that can't be reached keep the copy already packed", async () => {
    const p = rPost("rl");
    addReadLater(p as any, 1);
    upsertPackedItem(row(p.id, { origin: "readLater", packedAt: 1 }));
    const reddit = adapter("reddit", {
      getPost: jest.fn(async () => {
        throw new Error("503");
      }),
    });
    await runPack(
      { readLater: true, series: false, feedSnapshot: false },
      deps(reddit, adapter("lemmy")),
    );
    expect(listPackedItems()[0]).toMatchObject({ id: p.id, status: "packed" });
  });
});

describe("derived views and per-item removal", () => {
  it("stats and the per-community breakdown", () => {
    const items = [
      row("a", { textBytes: 100, imageBytes: 900, imagesPacked: 2 }),
      row("b", {
        textBytes: 50,
        commentsPacked: 3,
        commentCount: 10,
        status: "partial",
      }),
      row("c", {
        community: "tech",
        source: "lemmy",
        textBytes: 10,
        imagesSkipped: true,
      }),
      row("d", { status: "failed" }),
    ];
    expect(packStats(items)).toEqual({
      threads: 3,
      partial: 1,
      failed: 1,
      images: 2,
      imagesFailed: 0,
      textOnly: 1,
      truncated: 1,
      bytes: 1060,
    });
    expect(packBreakdown(items)).toEqual([
      {
        key: "reddit|r/pics",
        community: "r/pics",
        source: "reddit",
        threads: 2,
        bytes: 1050,
      },
      {
        key: "lemmy|tech",
        community: "tech",
        source: "lemmy",
        threads: 1,
        bytes: 10,
      },
    ]);
  });

  it("two instances' same-named local communities stay separate groups (and removal takes only one)", () => {
    beginPackSession(1);
    const world = "lemmy:lemmy.world:community:technology";
    const dev = "lemmy:programming.dev:community:technology";
    upsertPackedItem(
      row("w1", {
        source: "lemmy",
        community: "technology",
        communityId: world,
        packedAt: 1,
      }),
    );
    upsertPackedItem(
      row("w2", {
        source: "lemmy",
        community: "technology",
        communityId: world,
        packedAt: 1,
      }),
    );
    upsertPackedItem(
      row("d1", {
        source: "lemmy",
        community: "technology",
        communityId: dev,
        packedAt: 1,
      }),
    );
    const groups = packBreakdown(listPackedItems());
    expect(groups.map((g) => [g.community, g.threads])).toEqual([
      ["technology@lemmy.world", 2],
      ["technology@programming.dev", 1],
    ]);
    expect(removePackedGroup(groups[1].key)).toBe(1);
    expect(listPackedItems().map((i) => i.id)).toEqual(["w1", "w2"]);
  });

  it("removes one thread or a whole community from the pack", () => {
    beginPackSession(1);
    for (const id of ["a", "b"]) {
      savePackedPost({ ...rPost(id), id } as Post);
      upsertPackedItem(row(id, { packedAt: 1 }));
    }
    upsertPackedItem(
      row("t", { community: "tech", source: "lemmy", packedAt: 1 }),
    );
    removePackedItem("a");
    expect(getPackedPost("a")).toBeNull();
    expect(listPackedItems().map((i) => i.id)).toEqual(["b", "t"]);
    expect(removePackedGroup("reddit|r/pics")).toBe(1);
    expect(listPackedItems().map((i) => i.id)).toEqual(["t"]);
    removePackedItem("t");
    expect(getPackManifest()).toBeNull();
  });
});

describe("pack vs cached browsing data: neither clear wipes the other", () => {
  const packedId = "reddit:www.reddit.com:post:p";
  const browsedId = "reddit:www.reddit.com:post:b";
  const seed = () => {
    beginPackSession(1);
    savePackedPost(rPost("p"));
    upsertPackedItem(row(packedId, { sort: "top", packedAt: 1 }));
    COMMENTS_CACHE.write(
      commentsCacheKey("reddit", packedId, "top"),
      { items: [] },
      1,
    );
    COMMENTS_CACHE.write(
      commentsCacheKey("reddit", browsedId, "top"),
      { items: [] },
      1,
    );
    FEED_CACHE.write("guest::feed|x", { items: [rPost("f")] }, 1);
  };

  it("clearing the pack leaves every cache entry (incl. the packed thread's comments)", () => {
    seed();
    clearPack();
    expect(getPackManifest()).toBeNull();
    expect(
      COMMENTS_CACHE.read(commentsCacheKey("reddit", packedId, "top"), 2, 1),
    ).not.toBeNull();
    expect(FEED_CACHE.read("guest::feed|x", 2, 1)).not.toBeNull();
  });

  it("a refresh that prunes a thread (or removing it by hand) deletes its comment page", async () => {
    seed();
    const other = "reddit:www.reddit.com:post:q";
    upsertPackedItem(row(other, { sort: "new", packedAt: 1 }));
    COMMENTS_CACHE.write(
      commentsCacheKey("reddit", other, "new"),
      { items: [] },
      1,
    );
    removePackedItem(other);
    expect(
      COMMENTS_CACHE.read(commentsCacheKey("reddit", other, "new"), 2, 1),
    ).toBeNull();
    // A completed refresh that no longer has the packed thread in scope.
    const reddit = adapter("reddit", {
      getFeed: jest.fn(async () => ({ items: [rPost("fresh")] })),
    });
    await runPack(feedOnly, deps(reddit, adapter("lemmy"), { now: () => 50 }));
    expect(listPackedItems().map((i) => i.id)).toEqual([rPost("fresh").id]);
    expect(
      COMMENTS_CACHE.read(commentsCacheKey("reddit", packedId, "top"), 51, 1),
    ).toBeNull();
    // Ordinary browsing data is untouched.
    expect(
      COMMENTS_CACHE.read(commentsCacheKey("reddit", browsedId, "top"), 51, 1),
    ).not.toBeNull();
  });

  it("clearing cached browsing keeps the pack and its comment pages", () => {
    seed();
    expect(browsingCacheStats().feeds).toBe(1);
    expect(browsingCacheStats().bytes).toBeGreaterThan(0);
    clearBrowsingCache();
    expect(FEED_CACHE.read("guest::feed|x", 2, 1)).toBeNull();
    expect(
      COMMENTS_CACHE.read(commentsCacheKey("reddit", browsedId, "top"), 2, 1),
    ).toBeNull();
    expect(
      COMMENTS_CACHE.read(commentsCacheKey("reddit", packedId, "top"), 2, 1),
    ).not.toBeNull();
    expect(getPackedPost(packedId)).not.toBeNull();
    expect(listPackedItems()).toHaveLength(1);
  });
});

describe("logging an account out", () => {
  const ME = "reddit:x:user:me";

  it("takes that account's Saved posts out of the pack (and only theirs)", async () => {
    const reddit = adapter("reddit", {
      getUserContent: jest.fn(async () => ({ items: [rPost("s1")] })),
    });
    const other = adapter("lemmy", {
      account: { id: "lemmy:y:user:you", isGuest: false },
      getUserContent: jest.fn(async () => ({ items: [lPost("s2")] })),
      getPost: jest.fn(async () => lPost("s2")),
    });
    await runPack(
      { readLater: false, saved: true, series: false, feedSnapshot: false },
      deps(reddit, other, { savedSources: [reddit, other] }),
    );
    expect(listPackedItems().map((i) => i.account)).toEqual([
      ME,
      "lemmy:y:user:you",
    ]);
    invalidateAccountCaches(ME);
    expect(listPackedItems().map((i) => i.id)).toEqual([lPost("s2").id]);
    expect(getPackedPost(rPost("s1").id)).toBeNull();
  });

  it("drops cached comment pages (they carry its votes/saves), subscriptions and community About — but keeps the pack's pages", () => {
    beginPackSession(1);
    savePackedPost(rPost("p"));
    upsertPackedItem(row(rPost("p").id, { sort: "top", packedAt: 1 }));
    const packedKey = commentsCacheKey("reddit", rPost("p").id, "top");
    const browsedKey = commentsCacheKey("reddit", rPost("b").id, "top");
    COMMENTS_CACHE.write(packedKey, { items: [] }, 1);
    COMMENTS_CACHE.write(browsedKey, { items: [] }, 1);
    SUBSCRIPTIONS_CACHE.write(subscriptionsCacheKey([ME]), [], 1);
    SUBSCRIPTIONS_CACHE.write(
      subscriptionsCacheKey(["lemmy:y:user:you"]),
      [],
      1,
    );
    COMMUNITY_ABOUT_CACHE.write("community:x", { subscribed: true }, 1);

    invalidateAccountCaches(ME);

    expect(COMMENTS_CACHE.read(packedKey, 2, 1)).not.toBeNull();
    expect(COMMENTS_CACHE.read(browsedKey, 2, 1)).toBeNull();
    expect(
      SUBSCRIPTIONS_CACHE.read(subscriptionsCacheKey([ME]), 2, 1),
    ).toBeNull();
    expect(
      SUBSCRIPTIONS_CACHE.read(
        subscriptionsCacheKey(["lemmy:y:user:you"]),
        2,
        1,
      ),
    ).not.toBeNull();
    expect(COMMUNITY_ABOUT_CACHE.read("community:x", 2, 1)).toBeNull();
  });
});

describe("review leftovers: budget, ETA rate, write coalescing, first-pack freshness", () => {
  const galleryPost = (n: string, images: number) =>
    rPost(n, {
      media: Array.from({ length: images }, (_v, i) => ({
        kind: "gallery",
        url: `https://g/${n}/${i}`,
        isNSFW: false,
      })),
    } as Partial<Post>);

  it("checks the budget before every image: one big gallery stops at the limit, partial", async () => {
    const reddit = adapter("reddit", {
      getFeed: jest.fn(async () => ({
        items: [galleryPost("big", 8), rPost("next")],
      })),
    });
    const storeImage = jest.fn(async () => 100_000);
    const summary = await runPack(
      { ...feedOnly, budgetBytes: 350_000 },
      deps(reddit, adapter("lemmy"), { storeImage }),
    );
    // 4 × 100 KB crosses 350 KB; the 5th image is never fetched.
    expect(storeImage).toHaveBeenCalledTimes(4);
    const row = listPackedItems().find((i) => i.id === rPost("big").id)!;
    expect(row).toMatchObject({
      status: "partial",
      imagesPacked: 4,
      imagesBudgetCut: true,
      imageBytes: 400_000,
    });
    expect(summary.budgetReached).toBe(true);
    expect(summary.partial).toBe(1);
    // Out of room: the next thread isn't packed, and the run is complete.
    expect(listPackedItems().some((i) => i.id === rPost("next").id)).toBe(
      false,
    );
    expect(summary.cancelled).toBe(false);
    expect(openPackSession()).toBeNull();
  });

  it("a gallery that fits isn't marked as cut", async () => {
    const reddit = adapter("reddit", {
      getFeed: jest.fn(async () => ({ items: [galleryPost("small", 2)] })),
    });
    await runPack(
      { ...feedOnly, budgetBytes: 10_000_000 },
      deps(reddit, adapter("lemmy"), { storeImage: async () => 100_000 }),
    );
    const row = listPackedItems()[0];
    expect(row.status).toBe("packed");
    expect(row.imagesBudgetCut).toBeUndefined();
  });

  it("reports a per-thread rate that excludes gather time and skipped threads", async () => {
    // A fake clock: gathering is slow (50 s), each thread's comments take 2 s,
    // and the pace between threads is 1 s.
    let t = 0;
    const posts = [rPost("a"), rPost("b"), rPost("c")];
    const reddit = adapter("reddit", {
      getFeed: jest.fn(async () => {
        t += 50_000;
        return { items: posts };
      }),
      getComments: jest.fn(async () => {
        t += 2_000;
        return { items: [{ id: "c1" }] };
      }),
    });
    const clock = {
      now: () => t,
      sleep: async (ms: number) => {
        t += ms;
      },
      paceMs: 1_000,
    };

    // First run: stopped after thread "a" lands → "a" is skipped on Continue.
    await runPack(
      feedOnly,
      deps(reddit, adapter("lemmy"), {
        ...clock,
        shouldStop: () => listPackedItems().some((i) => i.id === posts[0].id),
      }),
    );

    const seen: PackProgress[] = [];
    const summary = await runPack(
      feedOnly,
      deps(reddit, adapter("lemmy"), {
        ...clock,
        resume: true,
        onProgress: (p: PackProgress) => {
          if (p.phase === "pack") seen.push(p);
        },
      }),
    );
    expect(summary.skipped).toBe(1);
    // Before anything was fetched: no rate yet, and the skip isn't "to fetch".
    expect(seen[0]).toMatchObject({ fetched: 0, workMs: 0, toFetch: 2 });
    expect(packEtaMs(seen[0])).toBeNull();
    const last = seen.at(-1)!;
    expect(last).toMatchObject({ fetched: 2, toFetch: 0 });
    // Two threads: 2 s + 1 s pace + 2 s — none of the 50 s of gathering.
    expect(last.workMs).toBe(5_000);
    // Mid-run (after "b"): 2 s for one thread, one left → ~2 s.
    const afterB = seen.find((p) => p.fetched === 1)!;
    expect(packEtaMs(afterB)).toBe(2_000);
  });

  it("time parked at the gate (backgrounded) doesn't count as work", async () => {
    let t = 0;
    const reddit = adapter("reddit", {
      getFeed: jest.fn(async () => ({ items: [rPost("a"), rPost("b")] })),
      getComments: jest.fn(async () => {
        t += 1_000;
        return { items: [] };
      }),
    });
    const seen: PackProgress[] = [];
    await runPack(
      feedOnly,
      deps(reddit, adapter("lemmy"), {
        now: () => t,
        sleep: async () => {},
        // The app sits in the background for 10 minutes before each thread.
        gate: async () => {
          t += 600_000;
        },
        onProgress: (p: PackProgress) => seen.push(p),
      }),
    );
    expect(seen.at(-1)).toMatchObject({ fetched: 2, workMs: 2_000 });
  });

  it("coalesces manifest writes instead of rewriting it per thread", async () => {
    const posts = Array.from({ length: 120 }, (_v, i) => rPost(`n${i}`));
    const reddit = adapter("reddit", {
      getFeed: jest.fn(async () => ({ items: posts })),
    });
    const raw = store().get("janus.offlinePack.v1")!;
    const setSpy = jest.spyOn(raw, "set");
    try {
      await runPack(
        feedOnly,
        deps(reddit, adapter("lemmy"), { feedLimit: 120 }),
      );
      const manifestWrites = setSpy.mock.calls.filter(
        ([k]) => k === "manifest",
      ).length;
      // Was one (or more) per thread: 120+. Now: open, a few flushes, close.
      expect(manifestWrites).toBeLessThanOrEqual(6);
    } finally {
      setSpy.mockRestore();
    }
    // Everything still made it to disk, readable outside the run.
    const stored = JSON.parse(raw.get("manifest")!);
    expect(stored.items).toHaveLength(120);
    expect(stored.session.complete).toBe(true);
    expect(listPackedItems()).toHaveLength(120);
  });

  it("a removal from the UI mid-run lands in the batched manifest (no lost write)", async () => {
    const reddit = adapter("reddit", {
      getFeed: jest.fn(async () => ({ items: [rPost("a"), rPost("b")] })),
    });
    let removed = false;
    await runPack(
      feedOnly,
      deps(reddit, adapter("lemmy"), {
        shouldStop: () => {
          if (!removed && listPackedItems().length === 1) {
            removePackedItem(rPost("a").id);
            removed = true;
          }
          return false;
        },
      }),
    );
    // The completed run prunes nothing it packed — but "a" was removed by
    // hand after it landed and stays removed.
    expect(listPackedItems().map((i) => i.id)).toEqual([rPost("b").id]);
  });

  it("an interrupted FIRST pack isn't fresh: packedAt stays 0 until it completes", async () => {
    const posts = [rPost("a"), rPost("b")];
    const reddit = adapter("reddit", {
      getFeed: jest.fn(async () => ({ items: posts })),
    });
    let t = 5_000;
    const now = () => t;
    await runPack(
      feedOnly,
      deps(reddit, adapter("lemmy"), {
        now,
        shouldStop: () => listPackedItems().length >= 1,
        stopReason: "background",
      }),
    );
    const m = getPackManifest()!;
    expect(m.packedAt).toBe(0);
    expect(manifestFreshness(m, t)).toBe("incomplete");
    // When its rows are from (offline strips, "Packed … ago").
    expect(packContentAt(m)).toBe(5_000);
    // Backgrounded (not the user's Stop): the auto-refresh continues it
    // right away instead of waiting out a 6 h "fresh" window.
    expect(
      shouldAutoRefresh({
        mode: "onOpen",
        manifest: m,
        now: t + 60_000,
        online: true,
        packing: false,
      }),
    ).toBe(true);

    t = 9_000;
    await runPack(
      feedOnly,
      deps(reddit, adapter("lemmy"), { now, resume: true }),
    );
    expect(getPackManifest()!.packedAt).toBe(9_000);
    expect(manifestFreshness(getPackManifest()!, 9_000)).toBe("fresh");
  });

  it("a pack the user stopped isn't restarted by the auto-refresh for one stale window", async () => {
    const reddit = adapter("reddit", {
      getFeed: jest.fn(async () => ({ items: [rPost("a"), rPost("b")] })),
    });
    await runPack(
      feedOnly,
      deps(reddit, adapter("lemmy"), {
        now: () => 1_000,
        shouldStop: () => listPackedItems().length >= 1,
        stopReason: () => "stopped",
      }),
    );
    const m = getPackManifest()!;
    expect(m.session).toMatchObject({ complete: false, reason: "stopped" });
    const ask = (now: number) =>
      shouldAutoRefresh({
        mode: "background",
        manifest: m,
        now,
        online: true,
        packing: false,
      });
    expect(ask(1_000 + 60_000)).toBe(false);
    expect(ask(1_000 + PACK_STALE_MS + 1)).toBe(true);
  });
});

describe("rate limits: wait them out, never mark threads missing", () => {
  const limited = (times: number, err: () => Error) => {
    let n = 0;
    return jest.fn(async () => {
      if (n++ < times) throw err();
      return { items: [{ id: "c1" }] };
    });
  };
  const twoThreads = () =>
    jest.fn(async () => ({ items: [rPost("a"), rPost("b")] }));

  it("waits out a 429 with a countdown, then packs every thread with comments", async () => {
    const reddit = adapter("reddit", {
      getFeed: twoThreads(),
      getComments: limited(1, () => new RateLimitError(120)),
    });
    const sleep = jest.fn(async () => {});
    const progress: PackProgress[] = [];
    const summary = await runPack(
      feedOnly,
      deps(reddit, adapter("lemmy"), {
        sleep,
        onProgress: (p: PackProgress) => progress.push(p),
      }),
    );
    expect(summary).toMatchObject({ packed: 2, partial: 0, cancelled: false });
    expect(listPackedItems().every((r) => r.status === "packed")).toBe(true);
    expect(reddit.getComments).toHaveBeenCalledTimes(3);
    const wait = progress.find((p) => p.waitUntil !== undefined);
    expect(wait).toMatchObject({
      waitUntil: 1_000 + 120_000,
      waitingOn: "Reddit",
    });
    // The countdown clears once the wait is over.
    expect(progress[progress.length - 1].waitUntil).toBeUndefined();
    const waited = sleep.mock.calls
      .map((c: unknown[]) => c[0] as number)
      .reduce((a, b) => a + b, 0);
    expect(waited).toBe(120_000);
  });

  it("a request the budget deferred during gathering is asked again", async () => {
    let n = 0;
    const reddit = adapter("reddit", {
      getFeed: jest.fn(async () => {
        if (n++ === 0) throw new RequestDeferredError(30);
        return { items: [rPost("a")] };
      }),
    });
    const summary = await runPack(feedOnly, deps(reddit, adapter("lemmy")));
    expect(summary).toMatchObject({ packed: 1, failed: 0, cancelled: false });
  });

  it("an automatic refresh stops interrupted instead, and Continue picks up the thread", async () => {
    const reddit = adapter("reddit", {
      getFeed: twoThreads(),
      getComments: jest
        .fn()
        .mockResolvedValueOnce({ items: [{ id: "c1" }] })
        .mockRejectedValueOnce(new RateLimitError(60))
        .mockResolvedValue({ items: [{ id: "c1" }] }),
    });
    const summary = await runPack(
      feedOnly,
      deps(reddit, adapter("lemmy"), { onRateLimit: "stop" }),
    );
    expect(summary).toMatchObject({
      cancelled: true,
      interrupted: "rateLimited",
      rateLimitedBy: "Reddit",
      packed: 1,
      partial: 0,
    });
    // The limited thread wasn't written as a comment-less row.
    expect(listPackedItems().map((r) => r.id)).toEqual([rPost("a").id]);
    expect(openPackSession()).toMatchObject({ reason: "rateLimited" });

    const resumed = await runPack(
      feedOnly,
      deps(reddit, adapter("lemmy"), { resume: true }),
    );
    expect(resumed).toMatchObject({ skipped: 1, packed: 1, cancelled: false });
  });

  it("ends interrupted when the server asks for longer than it waits", async () => {
    const reddit = adapter("reddit", {
      getFeed: twoThreads(),
      getComments: limited(1, () => new RateLimitError(3600)),
    });
    const summary = await runPack(feedOnly, deps(reddit, adapter("lemmy")));
    expect(summary).toMatchObject({ interrupted: "rateLimited", packed: 0 });
    expect(listPackedItems()).toEqual([]);
  });

  it("gives up after repeated limits on one request", async () => {
    const reddit = adapter("reddit", {
      getFeed: twoThreads(),
      getComments: limited(99, () => new RateLimitError(5)),
    });
    const summary = await runPack(feedOnly, deps(reddit, adapter("lemmy")));
    expect(summary.interrupted).toBe("rateLimited");
    expect(reddit.getComments).toHaveBeenCalledTimes(MAX_RATE_LIMIT_WAITS + 1);
  });

  it("Stop during the wait lands as a normal stop", async () => {
    let stop = false;
    const reddit = adapter("reddit", {
      getFeed: twoThreads(),
      getComments: limited(1, () => new RateLimitError(600)),
    });
    const summary = await runPack(
      feedOnly,
      deps(reddit, adapter("lemmy"), {
        sleep: async () => {
          stop = true;
        },
        shouldStop: () => stop,
        stopReason: "stopped",
      }),
    );
    expect(summary).toMatchObject({ interrupted: "stopped", partial: 0 });
  });

  it("a rate-limited refresh waits out a cooldown before the next check continues it", async () => {
    const reddit = adapter("reddit", {
      getFeed: twoThreads(),
      getComments: limited(99, () => new RateLimitError(60)),
    });
    await runPack(
      feedOnly,
      deps(reddit, adapter("lemmy"), { onRateLimit: "stop" }),
    );
    upsertPackedItem(row(rPost("old").id, { packedAt: 1 }));
    const m = getPackManifest()!;
    const ask = (now: number) =>
      shouldAutoRefresh({
        mode: "background",
        manifest: m,
        now,
        online: true,
        packing: false,
      });
    expect(ask(1_000 + 60_000)).toBe(false);
    expect(ask(1_000 + PACK_RATE_LIMIT_COOLDOWN_MS + 1)).toBe(true);
  });
});
