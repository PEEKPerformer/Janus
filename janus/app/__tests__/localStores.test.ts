import * as SecureStore from "expo-secure-store";
import { getCommunitySort, setCommunitySort } from "../communityPrefs";
import {
  getPostDraft,
  savePostDraft,
  clearPostDraft,
  getCommentDraft,
  saveCommentDraft,
} from "../drafts";
import {
  initSeenPosts,
  isSeen,
  markAllSeen,
  markSeen,
  markUnseen,
  seenCount,
  subscribeSeen,
  __resetSeenPosts,
} from "../seenPosts";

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

beforeEach(() => {
  mockStore.clear();
  __resetSeenPosts();
});

describe("communityPrefs", () => {
  it("remembers post and comment sort independently per community", async () => {
    await setCommunitySort("c1", "post", "top");
    await setCommunitySort("c1", "comment", "new");
    await setCommunitySort("c2", "post", "hot");
    expect(await getCommunitySort("c1", "post")).toBe("top");
    expect(await getCommunitySort("c1", "comment")).toBe("new");
    expect(await getCommunitySort("c2", "post")).toBe("hot");
    expect(await getCommunitySort("c2", "comment")).toBeUndefined();
  });

  it("overwrites a prior sort for the same community", async () => {
    await setCommunitySort("c1", "post", "top");
    await setCommunitySort("c1", "post", "new");
    expect(await getCommunitySort("c1", "post")).toBe("new");
  });
});

describe("drafts", () => {
  it("saves and restores a post draft, and clears it", async () => {
    await savePostDraft({
      communityId: "c1",
      title: "Hi",
      body: "body",
      ts: 1,
    });
    expect(await getPostDraft()).toMatchObject({ title: "Hi", body: "body" });
    await clearPostDraft();
    expect(await getPostDraft()).toBeUndefined();
  });

  it("treats an all-whitespace draft as no draft", async () => {
    await savePostDraft({ title: "   ", body: "\n", ts: 1 });
    expect(await getPostDraft()).toBeUndefined();
  });

  it("keys comment drafts by target and clears on empty", async () => {
    await saveCommentDraft("t1", "reply");
    await saveCommentDraft("t2", "other");
    expect(await getCommentDraft("t1")).toBe("reply");
    await saveCommentDraft("t1", "");
    expect(await getCommentDraft("t1")).toBeUndefined();
    expect(await getCommentDraft("t2")).toBe("other");
  });
});

describe("seenPosts", () => {
  it("marks and reports seen ids synchronously after init", async () => {
    await initSeenPosts();
    expect(isSeen("p1")).toBe(false);
    markSeen("p1");
    expect(isSeen("p1")).toBe(true);
  });

  it("persists and reloads the seen set", async () => {
    await initSeenPosts();
    markSeen("p1");
    markSeen("p2");
    __resetSeenPosts();
    await initSeenPosts();
    expect(isSeen("p1")).toBe(true);
    expect(isSeen("p2")).toBe(true);
  });

  it("brings over the Keychain history once, keeping what was marked meanwhile", async () => {
    mockStore.set("janus.seenPosts.v1", JSON.stringify(["old1", "old2"]));
    // Before init: this used to start an empty set that then overwrote the
    // whole history on the next save.
    markSeen("p1");
    await initSeenPosts();
    __resetSeenPosts();
    expect(["old1", "old2", "p1"].map(isSeen)).toEqual([true, true, true]);
    expect(mockStore.has("janus.seenPosts.v1")).toBe(false);
  });

  it("a Keychain that can't be read is tried again", async () => {
    mockStore.set("janus.seenPosts.v1", JSON.stringify(["old1"]));
    (SecureStore.getItemAsync as jest.Mock).mockRejectedValueOnce(
      new Error("locked"),
    );
    await initSeenPosts();
    expect(isSeen("old1")).toBe(false);
    await initSeenPosts();
    expect(isSeen("old1")).toBe(true);
  });

  it("marks unread again, across a relaunch", () => {
    markAllSeen(["p1", "p2"]);
    markUnseen("p1");
    __resetSeenPosts();
    expect(isSeen("p1")).toBe(false);
    expect(isSeen("p2")).toBe(true);
  });

  it("tells subscribers about real changes only", () => {
    const fn = jest.fn();
    const off = subscribeSeen(fn);
    markSeen("p1");
    markSeen("p1");
    markUnseen("never-read");
    expect(fn).toHaveBeenCalledTimes(1);
    off();
  });

  it("forgets the oldest once it's full, on disk too", () => {
    const ids = Array.from({ length: 10_050 }, (_, i) => `p${i}`);
    markAllSeen(ids);
    expect(seenCount()).toBeLessThanOrEqual(10_000);
    __resetSeenPosts();
    expect(isSeen("p0")).toBe(false);
    expect(isSeen("p10049")).toBe(true);
    expect(isSeen("p5000")).toBe(true);
  });
});
