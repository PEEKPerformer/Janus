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
  type PackedItem,
} from "../offlinePack";
import { runPack, fetchPostsUpTo, EST_BYTES_PER_IMAGE } from "../packer";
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
