/**
 * Reddit writing-flow behaviour: rule-cited reports (W17), async image
 * submissions (W4), split unread counts (W23).
 */
import { RedditAdapter } from "../reddit-adapter";
import type { RedditTransport } from "../transport";
import { rid } from "../mappers/shared";
import { SubmissionPendingError } from "../../../core/adapter";
import { NetworkError } from "../../../core/errors";
import { buildId } from "../../../core/ids";

const account = {
  id: buildId({
    source: "reddit",
    instance: "www.reddit.com",
    kind: "user",
    nativeId: "alice",
  }),
  source: "reddit" as const,
  instance: "www.reddit.com",
  username: "alice",
  isGuest: false,
};

function adapterWith(route: (url: string, body?: any) => any) {
  const calls: { url: string; body?: any }[] = [];
  const transport = {
    request: async (url: string, opts?: { body?: unknown }) => {
      calls.push({ url, body: opts?.body });
      return route(url, opts?.body);
    },
  } as unknown as RedditTransport;
  const adapter = new RedditAdapter({
    transport,
    account,
    auth: { modhash: "mh" },
    sleep: async () => {},
  });
  return { adapter, calls };
}

describe("RedditAdapter.reportContent rule_reason (W17)", () => {
  it("sends a cited rule as rule_reason", async () => {
    const { adapter, calls } = adapterWith(() => ({}));
    await adapter.reportContent(rid("post", "t3_a"), "No memes", {
      ruleReason: "No memes",
    });
    expect(calls[0].body).toMatchObject({
      thing_id: "t3_a",
      reason: "No memes",
      rule_reason: "No memes",
    });
  });

  it("omits rule_reason for a plain reason", async () => {
    const { adapter, calls } = adapterWith(() => ({}));
    await adapter.reportContent(rid("post", "t3_a"), "Spam");
    expect(calls[0].body.rule_reason).toBeUndefined();
  });
});

describe("RedditAdapter.submitPost reading the new post back", () => {
  it("a post that can't be read back is pending, never a failure to retry", async () => {
    const { adapter } = adapterWith((url) => {
      if (url.includes("/api/submit"))
        return { json: { errors: [], data: { name: "t3_new" } } };
      throw new NetworkError("Network request timed out");
    });
    await expect(
      adapter.submitPost({
        communityId: rid("community", "pics"),
        title: "Hello",
        kind: "self",
      }),
    ).rejects.toBeInstanceOf(SubmissionPendingError);
  });
});

describe("RedditAdapter image submit (W4 — unverified against live Reddit)", () => {
  const submitNoName = {
    json: {
      errors: [],
      data: {
        websocket_url: "wss://x",
        user_submitted_page: "https://www.reddit.com/user/alice/submitted/",
      },
    },
  };

  it("polls the user's submissions and returns the new post when it appears", async () => {
    let polls = 0;
    const { adapter } = adapterWith((url) => {
      if (url.includes("/api/submit")) return submitNoName;
      if (url.includes("/user/alice/submitted")) {
        polls++;
        return {
          data: {
            children:
              polls < 2
                ? []
                : [
                    {
                      kind: "t3",
                      data: {
                        name: "t3_new",
                        id: "new",
                        title: "My pic",
                        subreddit: "pics",
                        author: "alice",
                        created_utc: Date.now() / 1000,
                        url: "https://i.redd.it/new.jpg",
                        permalink: "/r/pics/comments/new/my_pic/",
                      },
                    },
                  ],
          },
        };
      }
      throw new Error(`unexpected ${url}`);
    });
    const post = await adapter.submitPost({
      communityId: rid("community", "pics"),
      title: "My pic",
      kind: "image",
      url: "https://reddit-uploaded-media.s3/x",
    });
    expect(post.title).toBe("My pic");
    expect(polls).toBe(2);
  });

  it("never mistakes an earlier same-title post for the new one (plausible)", async () => {
    const old = {
      kind: "t3",
      data: {
        name: "t3_old",
        id: "old",
        title: "My pic",
        subreddit: "pics",
        author: "alice",
        // A minute ago — inside the old 120 s window.
        created_utc: Date.now() / 1000 - 60,
        url: "https://i.redd.it/old.jpg",
        permalink: "/r/pics/comments/old/my_pic/",
      },
    };
    const fresh = {
      ...old,
      data: {
        ...old.data,
        name: "t3_new",
        id: "new",
        // Device clock ahead of Reddit's: looks "older" than the window.
        created_utc: Date.now() / 1000 - 600,
        permalink: "/r/pics/comments/new/my_pic/",
      },
    };
    let submitted = false;
    let polls = 0;
    const { adapter } = adapterWith((url) => {
      if (url.includes("/api/submit")) {
        submitted = true;
        return submitNoName;
      }
      if (url.includes("/user/alice/submitted")) {
        if (!submitted) return { data: { children: [old] } };
        polls++;
        return { data: { children: polls < 2 ? [old] : [fresh, old] } };
      }
      throw new Error(`unexpected ${url}`);
    });
    const post = await adapter.submitPost({
      communityId: rid("community", "pics"),
      title: "My pic",
      kind: "image",
      url: "https://reddit-uploaded-media.s3/x",
    });
    expect(post.id).toBe(rid("post", "t3_new"));
  });

  it("throws SubmissionPendingError (not a retryable failure) when it never appears", async () => {
    const { adapter } = adapterWith((url) => {
      if (url.includes("/api/submit")) return submitNoName;
      return { data: { children: [] } };
    });
    await expect(
      adapter.submitPost({
        communityId: rid("community", "pics"),
        title: "My pic",
        kind: "image",
        url: "https://reddit-uploaded-media.s3/x",
      }),
    ).rejects.toBeInstanceOf(SubmissionPendingError);
  });
});

describe("RedditAdapter.getUnreadCounts (W23)", () => {
  it("splits DMs from replies/mentions", async () => {
    const { adapter } = adapterWith(() => ({
      data: {
        children: [
          { kind: "t4", data: { was_comment: false } },
          { kind: "t1", data: { was_comment: true } },
          { kind: "t1", data: { was_comment: true } },
        ],
      },
    }));
    await expect(adapter.getUnreadCounts()).resolves.toEqual({
      inbox: 2,
      messages: 1,
    });
  });

  it("a check that fails is not zero unread", async () => {
    const { adapter } = adapterWith(() => {
      throw new NetworkError("Network request timed out");
    });
    await expect(adapter.getUnreadCounts()).rejects.toBeTruthy();
    await expect(adapter.getUnreadCount()).rejects.toBeTruthy();
  });
});
