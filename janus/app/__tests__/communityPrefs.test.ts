import * as SecureStore from "expo-secure-store";
import {
  __resetCommunityPrefs,
  getCommunitySort,
  getCommunityView,
  markGalleryOffered,
  peekCommunityView,
  peekGalleryOffered,
  preloadCommunityPrefs,
  setCommunitySort,
  setCommunityView,
  wasGalleryOffered,
} from "../communityPrefs";

const KEY = "janus.communitySort.v1";

beforeEach(async () => {
  await SecureStore.deleteItemAsync(KEY);
  __resetCommunityPrefs();
});

describe("communityPrefs view + galleryOffered", () => {
  it("remembers a per-community view alongside its sort", async () => {
    await setCommunitySort("c1", "post", "top");
    await setCommunityView("c1", "gallery");
    expect(await getCommunityView("c1")).toBe("gallery");
    expect(await getCommunitySort("c1", "post")).toBe("top");
    expect(await getCommunityView("c2")).toBeUndefined();
  });

  it("concurrent writes don't clobber each other", async () => {
    await Promise.all([
      setCommunitySort("c1", "post", "new"),
      setCommunityView("c1", "gallery"),
      markGalleryOffered("c1"),
    ]);
    __resetCommunityPrefs(); // force a re-read from storage
    expect(await getCommunitySort("c1", "post")).toBe("new");
    expect(await getCommunityView("c1")).toBe("gallery");
    expect(await wasGalleryOffered("c1")).toBe(true);
  });

  it("peek reads synchronously once loaded", async () => {
    await setCommunityView("c1", "list");
    __resetCommunityPrefs();
    expect(peekCommunityView("c1")).toBeUndefined(); // not loaded yet
    await preloadCommunityPrefs();
    expect(peekCommunityView("c1")).toBe("list");
  });

  it("tracks the one-time gallery offer", async () => {
    expect(await wasGalleryOffered("c9")).toBe(false);
    await markGalleryOffered("c9");
    expect(await wasGalleryOffered("c9")).toBe(true);
    expect(peekGalleryOffered("c9")).toBe(true);
  });

  it("finds a subreddit's prefs however its name was typed", async () => {
    const id = (name: string) => `reddit:www.reddit.com:community:${name}`;
    await setCommunitySort(id("AskReddit"), "post", "new");
    expect(await getCommunitySort(id("askreddit"), "post")).toBe("new");
    // And adds to them instead of starting a second set.
    await setCommunityView(id("askreddit"), "gallery");
    expect(peekCommunityView(id("AskReddit"))).toBe("gallery");
    expect(
      Object.keys(JSON.parse((await SecureStore.getItemAsync(KEY))!)),
    ).toEqual([id("AskReddit")]);
  });

  it("ignores a corrupt stored view", async () => {
    await SecureStore.setItemAsync(
      KEY,
      JSON.stringify({ c1: { view: "grid" } }),
    );
    expect(await getCommunityView("c1")).toBeUndefined();
  });
});

describe("communityPrefs read errors", () => {
  it("a failed read isn't cached as empty, so a write can't wipe every community", async () => {
    await setCommunitySort("c1", "post", "top");
    await setCommunityView("c2", "gallery");
    __resetCommunityPrefs(); // a fresh session…
    (SecureStore.getItemAsync as jest.Mock).mockRejectedValueOnce(
      new Error("keychain locked"),
    );
    // …whose first read fails, then the user changes c3's view.
    await setCommunityView("c3", "list");
    expect(peekCommunityView("c3")).toBe("list"); // kept for this session
    // The next read succeeds: nothing was lost, and c3's change lands too.
    expect(await getCommunitySort("c1", "post")).toBe("top");
    expect(await getCommunityView("c2")).toBe("gallery");
    expect(await getCommunityView("c3")).toBe("list");
    await setCommunitySort("c3", "post", "new");
    const stored = JSON.parse((await SecureStore.getItemAsync(KEY))!);
    expect(Object.keys(stored).sort()).toEqual(["c1", "c2", "c3"]);
    expect(stored.c3).toEqual({ view: "list", post: "new" });
  });
});
