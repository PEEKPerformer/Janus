/**
 * Writing-flow guarantees of the Lemmy adapter (W2, W5, W14, W20, W23, W35).
 */
import { LemmyAdapter, type FetchJson } from "../lemmy-adapter";
import { lid } from "../mappers";
import { InstanceMismatchError } from "../../../core/adapter";
import { NetworkError } from "../../../core/errors";
import { Vote } from "../../../core/vote";

function writeAdapter(routes: Record<string, any>, jwt = "JWT") {
  const calls: { url: string; body?: any; method?: string }[] = [];
  const fetchJson: FetchJson = async (url, init) => {
    calls.push({
      url,
      body: init?.body ? JSON.parse(init.body) : undefined,
      method: init?.method,
    });
    for (const [frag, res] of Object.entries(routes)) {
      if (url.includes(frag)) return typeof res === "function" ? res() : res;
    }
    throw new Error(`unexpected url ${url}`);
  };
  const adapter = new LemmyAdapter({
    instance: "lemmy.world",
    fetchJson,
    jwt,
    account: {
      id: lid("lemmy.world", "user", 1),
      source: "lemmy",
      instance: "lemmy.world",
      username: "me",
      isGuest: false,
    },
  });
  return { adapter, calls };
}

describe("LemmyAdapter writes — instance safety net (W2)", () => {
  const foreignPost = lid("lemmy.ml", "post", 42);
  const foreignComment = lid("lemmy.ml", "comment", 7);

  it("refuses to write to an entity minted on another instance", async () => {
    const { adapter, calls } = writeAdapter({ "/": {} });
    await expect(adapter.vote(foreignPost, Vote.Up)).rejects.toBeInstanceOf(
      InstanceMismatchError,
    );
    await expect(
      adapter.submitComment({
        postId: foreignPost,
        parentId: foreignComment,
        markdown: "hi",
      }),
    ).rejects.toBeInstanceOf(InstanceMismatchError);
    await expect(
      adapter.submitPost({
        communityId: lid("lemmy.ml", "community", 3),
        title: "t",
        kind: "self",
      }),
    ).rejects.toBeInstanceOf(InstanceMismatchError);
    await expect(
      adapter.reportContent(foreignPost, "spam"),
    ).rejects.toBeInstanceOf(InstanceMismatchError);
    await expect(adapter.editContent(foreignComment, "x")).rejects.toThrow(
      /lemmy\.ml/,
    );
    await expect(adapter.deleteContent(foreignComment)).rejects.toBeInstanceOf(
      InstanceMismatchError,
    );
    await expect(
      adapter.sendMessage({ to: lid("lemmy.ml", "user", 9), markdown: "x" }),
    ).rejects.toBeInstanceOf(InstanceMismatchError);
    // Nothing reached the network.
    expect(calls).toHaveLength(0);
  });

  it("still writes to its own entities (instance compare is case-insensitive)", async () => {
    const { adapter, calls } = writeAdapter({
      "/comment": {
        comment_view: {
          comment: { id: 5, content: "hi", path: "0.5", ap_id: "x" },
          creator: { name: "me" },
          counts: { score: 1 },
        },
      },
    });
    await adapter.submitComment({
      postId: lid("Lemmy.World", "post", 1),
      parentId: lid("lemmy.world", "post", 1),
      markdown: "hi",
    });
    expect(calls[0].body).toEqual({ content: "hi", post_id: 1 });
  });
});

describe("LemmyAdapter reports (W5)", () => {
  it("never sends an empty reason", async () => {
    const { adapter, calls } = writeAdapter({ "/post/report": {} });
    await adapter.reportContent(lid("lemmy.world", "post", 1), "   ");
    expect(calls[0].body).toEqual({
      post_id: 1,
      reason: "Breaks community rules",
    });
  });

  it("uses a cited rule when there's no free text", async () => {
    const { adapter, calls } = writeAdapter({ "/comment/report": {} });
    await adapter.reportContent(lid("lemmy.world", "comment", 2), "", {
      ruleReason: "No spam",
    });
    expect(calls[0].body).toEqual({ comment_id: 2, reason: "No spam" });
  });
});

describe("LemmyAdapter DMs (W20, W23)", () => {
  const pm = (
    id: number,
    creatorId: number,
    recipientId: number,
    content: string,
    published: string,
  ) => ({
    private_message: {
      id,
      content,
      published,
      read: false,
      ap_id: `https://lemmy.world/pm/${id}`,
    },
    creator: { id: creatorId, name: `u${creatorId}`, local: true },
    recipient: { id: recipientId, name: `u${recipientId}`, local: true },
  });

  it("a thread shows BOTH sides of the exchange, oldest first", async () => {
    const { adapter, calls } = writeAdapter({
      "/private_message/list": {
        private_messages: [
          pm(3, 1, 9, "my reply", "2024-01-01T00:02:00Z"),
          pm(2, 9, 1, "their hello", "2024-01-01T00:01:00Z"),
          pm(4, 7, 1, "someone else", "2024-01-01T00:03:00Z"),
          pm(5, 1, 7, "to someone else", "2024-01-01T00:04:00Z"),
        ],
      },
    });
    const page = await adapter.getMessageThread(lid("lemmy.world", "user", 9), {
      limit: 50,
    });
    expect(page.items.map((m) => m.body.text ?? m.body.markdown)).toEqual([
      "their hello",
      "my reply",
    ]);
    expect(page.items.map((m) => m.fromMe)).toEqual([false, true]);
    // No creator_id narrowing — that would drop your own messages.
    expect(calls[0].url).not.toContain("creator_id");
  });

  it("splits unread counts into inbox vs messages", async () => {
    const { adapter } = writeAdapter({
      "/user/unread_count": { replies: 2, mentions: 1, private_messages: 3 },
    });
    await expect(adapter.getUnreadCounts()).resolves.toEqual({
      inbox: 3,
      messages: 3,
    });
  });

  it("a check that fails is not zero unread", async () => {
    const { adapter } = writeAdapter({
      "/user/unread_count": () => {
        throw new NetworkError("lemmy.world timed out.");
      },
    });
    await expect(adapter.getUnreadCounts()).rejects.toThrow("timed out");
    await expect(adapter.getUnreadCount()).rejects.toThrow("timed out");
  });
});

describe("LemmyAdapter images (W14)", () => {
  it("deleteImage hits the pict-rs delete route with the token + file", async () => {
    const { adapter, calls } = writeAdapter({ "/pictrs/image/delete/": {} });
    await adapter.deleteImage({
      url: "https://lemmy.world/pictrs/image/abc.jpg",
      deleteToken: "tok",
    });
    expect(calls[0].url).toBe(
      "https://lemmy.world/pictrs/image/delete/tok/abc.jpg",
    );
  });

  it("maps a 413 upload to a 'too large' NetworkError", async () => {
    const adapter = new LemmyAdapter({
      instance: "lemmy.world",
      fetchJson: async () => ({}),
      jwt: "JWT",
      uploadFetch: async () => ({
        status: 413,
        ok: false,
        json: async () => {
          throw new Error("not json");
        },
      }),
    });
    const err = await adapter
      .uploadImage({
        uri: "file:///x.jpg",
        name: "x.jpg",
        mimeType: "image/jpeg",
      })
      .catch((e) => e);
    expect(err).toBeInstanceOf(NetworkError);
    expect(err.status).toBe(413);
    expect(err.message).toMatch(/too large/i);
  });
});

describe("LemmyAdapter moderation reason (W35)", () => {
  it("passes an optional removal reason", async () => {
    const { adapter, calls } = writeAdapter({ "/post/remove": {} });
    await adapter.moderate(lid("lemmy.world", "post", 5), {
      kind: "remove",
      reason: "Rule 2",
    });
    expect(calls[0].body).toEqual({
      post_id: 5,
      removed: true,
      reason: "Rule 2",
    });
  });
});
