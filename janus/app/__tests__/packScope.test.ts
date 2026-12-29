import type { Post } from "../../core/model";
import { runPack, estimatePackTotal } from "../packer";
import {
  packedFeedPage,
  packedSavedPage,
  hasPackedSaved,
  getPackedPost,
  listPackedItems,
  clearPack,
  beginPack,
  upsertPackedItem,
  savePackedPost,
} from "../offlinePack";
import {
  getPackPrefs,
  setPackPrefs,
  togglePackCommunity,
  DEFAULT_PACK_PREFS,
} from "../packPrefs";
import { addReadLater, __resetReadLater } from "../readLater";

const rPost = (nativeId: string, over: Partial<Post> = {}): Post =>
  ({
    id: `reddit:www.reddit.com:post:${nativeId}`,
    dedupKey: `reddit:${nativeId}`,
    source: "reddit",
    instance: "www.reddit.com",
    title: `Post ${nativeId}`,
    community: {
      id: "reddit:www.reddit.com:community:churning",
      handle: "r/churning",
    },
    commentCount: 5,
    createdAt: 100,
    media: [{ kind: "image", url: "https://img/x", isNSFW: false }],
    ...over,
  }) as unknown as Post;

function fakeAdapter(source: "reddit" | "lemmy", over: any = {}) {
  return {
    source,
    instance: source === "reddit" ? "www.reddit.com" : "lemmy.world",
    capabilities: {
      sorts: { feed: [{ id: "hot" }], comment: [{ id: "top" }] },
    },
    getPost: jest.fn(async () => rPost("x")),
    getComments: jest.fn(async () => ({ items: [], nextCursor: undefined })),
    getFeed: jest.fn(async () => ({ items: [], nextCursor: undefined })),
    search: jest.fn(async () => ({ items: [], nextCursor: undefined })),
    ...over,
  } as any;
}

const deps = (reddit: any, lemmy: any, over: any = {}) => ({
  reddit,
  lemmy,
  adapterForEntity: jest.fn((e: { source: string }) =>
    e.source === "reddit" ? reddit : lemmy,
  ),
  resolveSort: jest.fn(async () => "top"),
  prefetchImage: jest.fn(async () => true),
  sleep: async () => {},
  now: () => 1_000,
  ...over,
});

afterEach(() => {
  __resetReadLater();
  clearPack();
  jest.clearAllMocks();
});

describe("packPrefs (extent & contexts persistence)", () => {
  it("defaults, patches and round-trips", () => {
    expect(getPackPrefs()).toEqual(DEFAULT_PACK_PREFS);
    setPackPrefs({ feedLimit: 100, includeImages: false });
    expect(getPackPrefs().feedLimit).toBe(100);
    expect(getPackPrefs().includeImages).toBe(false);
    expect(getPackPrefs().readLater).toBe(true); // untouched keys keep defaults
  });

  it("resets a Saved toggle stored before the reset once, then keeps your choice", () => {
    const store = (
      globalThis as unknown as { __mmkvById: Map<string, Map<string, string>> }
    ).__mmkvById.get("janus.packPrefs.v1")!;
    // Stored by the old one-tap plan, which forced Saved on.
    store.set("prefs", JSON.stringify({ saved: true, feedLimit: 100 }));
    expect(getPackPrefs()).toMatchObject({ saved: false, feedLimit: 100 });
    setPackPrefs({ saved: true });
    expect(getPackPrefs().saved).toBe(true);
    expect(getPackPrefs().saved).toBe(true);
  });

  it("moves a stored On-open auto-refresh to While browsing once, then keeps your choice", () => {
    const store = (
      globalThis as unknown as { __mmkvById: Map<string, Map<string, string>> }
    ).__mmkvById.get("janus.packPrefs.v1")!;
    expect(getPackPrefs()).toMatchObject({
      autoRefresh: "background",
      autoOnCellular: false,
    });
    store.set("prefs", JSON.stringify({ autoRefresh: "onOpen" }));
    expect(getPackPrefs().autoRefresh).toBe("background");
    setPackPrefs({ autoRefresh: "onOpen" });
    expect(getPackPrefs().autoRefresh).toBe("onOpen");
  });

  it("snaps a stored max size to the sizes a pack can reach", () => {
    const store = (
      globalThis as unknown as { __mmkvById: Map<string, Map<string, string>> }
    ).__mmkvById.get("janus.packPrefs.v1")!;
    for (const [stored, read] of [
      [1000, 500],
      [300, 250],
      [100, 100],
      [50, 100],
      [0, 0],
    ]) {
      store.set("prefs", JSON.stringify({ budgetMB: stored }));
      expect(getPackPrefs().budgetMB).toBe(read);
    }
  });

  it("packs Mix by default and drops an unknown stored sort", () => {
    expect(getPackPrefs().packSort).toBe("mix");
    setPackPrefs({ packSort: "topWeek" });
    expect(getPackPrefs().packSort).toBe("topWeek");
    setPackPrefs({ packSort: "bogus" as never });
    expect(getPackPrefs().packSort).toBe("mix");
  });

  it("togglePackCommunity adds then removes", () => {
    const c = {
      id: "reddit:www.reddit.com:community:churning",
      handle: "r/churning",
      source: "reddit",
    };
    togglePackCommunity(c);
    expect(getPackPrefs().communities).toHaveLength(1);
    togglePackCommunity(c);
    expect(getPackPrefs().communities).toHaveLength(0);
  });
});

describe("packer: community scope and image extent", () => {
  const community = {
    id: "reddit:www.reddit.com:community:churning",
    handle: "r/churning",
  };

  it("packs chosen communities through their own adapter, honouring the limit", async () => {
    const reddit = fakeAdapter("reddit", {
      getFeed: jest.fn(async () => ({
        items: [rPost("c1"), rPost("c2")],
        nextCursor: undefined,
      })),
    });
    const d = deps(reddit, fakeAdapter("lemmy"));
    const summary = await runPack(
      {
        readLater: false,
        series: false,
        feedSnapshot: false,
        communities: [community],
        communityLimit: 10,
      },
      d,
    );
    expect(summary.total).toBe(2);
    expect(reddit.getFeed).toHaveBeenCalledWith(
      { communityId: community.id, sort: "hot" },
      { limit: 10 },
    );
    expect(listPackedItems().every((i) => i.origin === "community")).toBe(true);
  });

  it("includeImages: false skips every prefetch (text-only pack)", async () => {
    const reddit = fakeAdapter("reddit", {
      getFeed: jest.fn(async () => ({
        items: [rPost("a")],
        nextCursor: undefined,
      })),
    });
    const d = deps(reddit, fakeAdapter("lemmy"));
    await runPack(
      {
        readLater: false,
        series: false,
        feedSnapshot: false,
        communities: [community],
        includeImages: false,
      },
      d,
    );
    expect(d.prefetchImage).not.toHaveBeenCalled();
  });

  it("estimate counts community posts", () => {
    addReadLater(rPost("rl") as any, 1);
    expect(
      estimatePackTotal(
        {
          readLater: true,
          series: false,
          feedSnapshot: false,
          communities: [community],
          communityLimit: 10,
        },
        50,
      ),
    ).toBe(1 + 10);
  });
});

describe("packedFeedPage (first-class offline feed)", () => {
  const seed = (n: number) => {
    beginPack(1);
    for (let i = 0; i < n; i++) {
      const p = rPost(`p${i}`);
      savePackedPost(p);
      upsertPackedItem({
        id: p.id,
        title: p.title,
        community: p.community.handle,
        source: "reddit",
        commentCount: 1,
        origin: "feed",
        status: "packed",
      });
    }
  };

  it("pages through the pack with an offset cursor", () => {
    seed(7);
    const first = packedFeedPage({ limit: 3 });
    expect(first.items.map((p) => p.id)).toEqual([
      "reddit:www.reddit.com:post:p0",
      "reddit:www.reddit.com:post:p1",
      "reddit:www.reddit.com:post:p2",
    ]);
    expect(first.nextCursor).toBe(3);
    const second = packedFeedPage({ cursor: first.nextCursor, limit: 3 });
    expect(second.items).toHaveLength(3);
    const last = packedFeedPage({ cursor: second.nextCursor, limit: 3 });
    expect(last.items).toHaveLength(1);
    expect(last.nextCursor).toBeUndefined();
  });

  it("a community's threads are found however its name was typed", () => {
    seed(2);
    const typed = "reddit:www.reddit.com:community:Churning";
    expect(packedFeedPage({ limit: 25 }, typed).items).toHaveLength(2);
    expect(packedFeedPage({ limit: 25 }, `${typed}2`).items).toHaveLength(0);
  });

  it("skips failed rows and filters by community when pinned", () => {
    seed(2);
    upsertPackedItem({
      id: "reddit:www.reddit.com:post:p0",
      title: "t",
      community: "r/churning",
      source: "reddit",
      commentCount: 1,
      origin: "feed",
      status: "failed",
    });
    expect(packedFeedPage({ limit: 25 }).items.map((p) => p.id)).toEqual([
      "reddit:www.reddit.com:post:p1",
    ]);
    expect(
      packedFeedPage({ limit: 25 }, "reddit:www.reddit.com:community:other")
        .items,
    ).toEqual([]);
  });

  it("leaves out Read Later and Saved rows (your lists, not your feed)", () => {
    seed(1);
    for (const [n, origin, inFeed] of [
      ["rl", "readLater", false],
      ["sv", "saved", false],
      ["svFeed", "saved", true],
      ["sr", "series", false],
    ] as const) {
      const p = rPost(n);
      savePackedPost(p);
      upsertPackedItem({
        id: p.id,
        title: p.title,
        community: p.community.handle,
        source: "reddit",
        commentCount: 1,
        origin,
        status: "packed",
        ...(inFeed ? { inFeed } : {}),
      });
    }
    expect(packedFeedPage({ limit: 25 }).items.map((p) => p.id)).toEqual([
      "reddit:www.reddit.com:post:p0",
      "reddit:www.reddit.com:post:svFeed",
      "reddit:www.reddit.com:post:sr",
    ]);
  });

  it("serves one account's packed Saved posts for the offline Saved tab", () => {
    beginPack(1);
    for (const [n, origin, account, status] of [
      ["mine", "saved", "reddit:www.reddit.com:user:me", "packed"],
      ["theirs", "saved", "reddit:www.reddit.com:user:alt", "packed"],
      ["broken", "saved", "reddit:www.reddit.com:user:me", "failed"],
      ["feed", "feed", undefined, "packed"],
    ] as const) {
      const p = rPost(n);
      savePackedPost(p);
      upsertPackedItem({
        id: p.id,
        title: p.title,
        community: p.community.handle,
        source: "reddit",
        commentCount: 1,
        origin,
        status,
        ...(account ? { account } : {}),
      });
    }
    expect(hasPackedSaved("reddit:www.reddit.com:user:ME")).toBe(true);
    expect(hasPackedSaved("reddit:www.reddit.com:user:nobody")).toBe(false);
    expect(
      packedSavedPage("reddit:www.reddit.com:user:me", { limit: 25 }).items.map(
        (p) => p.id,
      ),
    ).toEqual(["reddit:www.reddit.com:post:mine"]);
  });

  it("getPackedPost round-trips what the feed will open", () => {
    seed(1);
    expect(getPackedPost("reddit:www.reddit.com:post:p0")?.title).toBe(
      "Post p0",
    );
  });
});
