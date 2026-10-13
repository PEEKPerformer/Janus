import type { Post } from "../../core/model";
import {
  chooseOfflineFeed,
  offlineFeedPage,
  resolveOfflineFeed,
} from "../offlineFeed";
import { FEED_CACHE } from "../feedCache";
import { savePackedPost, upsertPackedItem, clearPack } from "../offlinePack";

const post = (id: string, communityId = "c:pics") =>
  ({
    id,
    title: id,
    source: "reddit",
    community: { id: communityId, handle: "r/pics" },
    media: [],
  }) as unknown as Post;

function pack(p: Post) {
  savePackedPost(p);
  upsertPackedItem({
    id: p.id,
    title: p.title,
    community: "r/pics",
    source: "reddit",
    commentCount: 0,
    origin: "feed",
    status: "packed",
    packedAt: 50,
  });
}

beforeEach(() => clearPack());

describe("chooseOfflineFeed (precedence)", () => {
  it.each([
    // kind, packHasFeed, cacheHit, expected
    ["home", true, true, "pack"],
    ["home", false, true, "cache"],
    ["home", false, false, "none"],
    ["community", true, true, "pack"],
    ["community", false, true, "cache"],
    ["other", true, true, "cache"],
    ["other", true, false, "pack"],
    ["other", false, false, "none"],
  ] as const)(
    "%s pack=%s cache=%s → %s",
    (kind, packHasFeed, cacheHit, want) => {
      expect(chooseOfflineFeed({ kind, packHasFeed, cacheHit })).toBe(want);
    },
  );
});

describe("resolveOfflineFeed", () => {
  it("a community the pack doesn't hold falls back to its cached page, with its age", () => {
    pack(post("packed", "c:other"));
    FEED_CACHE.write(
      "guest::community|c:pics|hot|",
      { items: [post("cached")] },
      1_000,
    );
    const r = resolveOfflineFeed({
      kind: "community",
      communityId: "c:pics",
      cacheKey: "guest::community|c:pics|hot|",
      now: 4_000,
    });
    expect(r.source).toBe("cache");
    expect(r.at).toBe(1_000);
    expect(offlineFeedPage(r, { limit: 25 }).items.map((p) => p.id)).toEqual([
      "cached",
    ]);
    // A cached page 1 is all there is offline.
    expect(offlineFeedPage(r, { limit: 25, cursor: "next" }).items).toEqual([]);
  });

  it("the pack wins for a community it holds", () => {
    pack(post("packed", "c:pics"));
    FEED_CACHE.write("k", { items: [post("cached")] }, 1_000);
    const r = resolveOfflineFeed({
      kind: "community",
      communityId: "c:pics",
      cacheKey: "k",
      now: 4_000,
    });
    expect(r).toMatchObject({ source: "pack" });
    expect(
      offlineFeedPage(r, { limit: 25 }, "c:pics").items.map((p) => p.id),
    ).toEqual(["packed"]);
  });

  it("nothing anywhere → none (an empty, honest feed)", () => {
    expect(
      resolveOfflineFeed({ kind: "home", cacheKey: null, now: 1 }).source,
    ).toBe("none");
  });
});
