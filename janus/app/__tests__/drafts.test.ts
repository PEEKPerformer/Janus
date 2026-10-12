/**
 * Drafts live in MMKV (W10) with a one-time move out of the v1 SecureStore
 * blob, and comment drafts are keyed per target (W1).
 */
import * as SecureStore from "expo-secure-store";
import {
  __resetDraftsMigration,
  clearCommentDraft,
  draftKeys,
  ensureDraftsMigrated,
  getCommentDraft,
  getPostDraft,
  peekCommentDraft,
  savePostDraft,
  writeCommentDraft,
} from "../drafts";

beforeEach(async () => {
  __resetDraftsMigration();
  await SecureStore.deleteItemAsync("janus.drafts.v1");
});

describe("drafts migration (W10)", () => {
  it("moves a v1 SecureStore blob into MMKV once and deletes it", async () => {
    await SecureStore.setItemAsync(
      "janus.drafts.v1",
      JSON.stringify({
        post: { title: "Old title", body: "old body", ts: 1 },
        comments: { "reply:x": "half a reply", empty: "  " },
      }),
    );
    await ensureDraftsMigrated();
    expect(await getPostDraft()).toMatchObject({
      title: "Old title",
      body: "old body",
    });
    expect(await getCommentDraft("reply:x")).toBe("half a reply");
    expect(await getCommentDraft("empty")).toBeUndefined();
    expect(await SecureStore.getItemAsync("janus.drafts.v1")).toBeNull();

    // A second run (even with a new legacy blob) doesn't clobber v2.
    __resetDraftsMigration();
    await SecureStore.setItemAsync(
      "janus.drafts.v1",
      JSON.stringify({ post: { title: "Newer legacy", body: "", ts: 2 } }),
    );
    await ensureDraftsMigrated();
    expect((await getPostDraft())?.title).toBe("Old title");
  });

  it("survives an unreadable legacy blob", async () => {
    await SecureStore.setItemAsync("janus.drafts.v1", "{not json");
    await expect(ensureDraftsMigrated()).resolves.toBeUndefined();
    expect(await getPostDraft()).toBeUndefined();
  });
});

describe("post drafts (W10)", () => {
  it("keeps the full snapshot (community, kind, url, nsfw, flair)", async () => {
    await savePostDraft({
      title: "",
      body: "",
      kind: "link",
      url: "https://example.com",
      nsfw: true,
      flairId: "f1",
      community: { id: "reddit:www.reddit.com:community:pics" } as never,
      ts: 3,
    });
    expect(await getPostDraft()).toMatchObject({
      kind: "link",
      url: "https://example.com",
      nsfw: true,
      flairId: "f1",
      community: { id: "reddit:www.reddit.com:community:pics" },
    });
  });
});

describe("comment drafts (W1)", () => {
  it("builds the canonical keys", () => {
    expect(draftKeys.reply("t1")).toBe("reply:t1");
    expect(draftKeys.edit("t1")).toBe("edit:t1");
    expect(draftKeys.dm("lemmy", "lemmy.ml", "u9")).toBe(
      "dm:lemmy:lemmy.ml:u9",
    );
  });

  it("reads synchronously after a write, and clears on empty", async () => {
    writeCommentDraft("reply:a", "draft text");
    expect(peekCommentDraft("reply:a")).toBe("draft text");
    writeCommentDraft("reply:a", "   ");
    expect(peekCommentDraft("reply:a")).toBeUndefined();
    writeCommentDraft("reply:b", "b");
    await clearCommentDraft("reply:b");
    expect(peekCommentDraft("reply:b")).toBeUndefined();
  });
});
