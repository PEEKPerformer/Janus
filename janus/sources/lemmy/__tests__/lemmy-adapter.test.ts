import { LemmyAdapter, type FetchJson } from "../lemmy-adapter";
import {
  lemmyListFixture,
  lemmyPostFixture,
  lemmyCommentsFixture,
} from "../__fixtures__/lemmySamples";
import { lid, mapLemmyComment } from "../mappers";
import { buildCommentTree, countComments } from "../../../core/comment-tree";
import { Vote } from "../../../core/vote";
import type { JanusId } from "../../../core/ids";
import type { PageCursor } from "../../../core/pagination";

function fixtureAdapter(jwt?: string) {
  const urls: string[] = [];
  const fetchJson: FetchJson = async (url) => {
    urls.push(url);
    if (url.includes("/post/list")) return lemmyListFixture;
    if (url.includes("/post?")) return lemmyPostFixture;
    if (url.includes("/comment/list")) return lemmyCommentsFixture;
    if (url.includes("/resolve_object"))
      return { community: { community: { id: 3 } } };
    throw new Error(`unexpected url ${url}`);
  };
  return {
    adapter: new LemmyAdapter({ instance: "lemmy.world", fetchJson, jwt }),
    urls,
  };
}

/** Adapter that records every POST (url + parsed body) and returns canned JSON. */
function writeAdapter(routes: Record<string, any>, jwt = "JWT") {
  const calls: { url: string; body?: any; method?: string }[] = [];
  const fetchJson: FetchJson = async (url, init) => {
    calls.push({
      url,
      body: init?.body ? JSON.parse(init.body) : undefined,
      method: init?.method,
    });
    for (const [frag, res] of Object.entries(routes)) {
      if (url.includes(frag)) return res;
    }
    throw new Error(`unexpected url ${url}`);
  };
  return {
    adapter: new LemmyAdapter({ instance: "lemmy.world", fetchJson, jwt }),
    calls,
  };
}

describe("LemmyAdapter", () => {
  it("advertises Lemmy capabilities (federation yes, multireddits no)", () => {
    const { adapter } = fixtureAdapter();
    expect(adapter.source).toBe("lemmy");
    expect(adapter.capabilities.supportsFederationResolve).toBe(true);
    expect(adapter.capabilities.supportsMultireddits).toBe(false);
    expect(adapter.capabilities.topRequiresTimeWindow).toBe(true);
    expect(adapter.account.isGuest).toBe(true);
  });

  it("getFeed maps posts and threads the page cursor", async () => {
    const { adapter, urls } = fixtureAdapter();
    const page = await adapter.getFeed(
      { sort: "top", timeWindow: "week", listingType: "All" },
      { limit: 25 },
    );
    expect(urls[0]).toContain("/post/list");
    expect(urls[0]).toContain("sort=TopWeek"); // top + week -> TopWeek
    expect(urls[0]).toContain("type_=All");
    expect(page.items).toHaveLength(2);
    expect(page.items[0].title).toBe("A local image post");
    expect(page.nextCursor).toBe("PAGECURSOR2");
  });

  it("getComments returns a flat list that the CORE tree builder nests", async () => {
    const { adapter } = fixtureAdapter();
    const postId = lid("lemmy.world", "post", 1001);
    const page = await adapter.getComments(postId, {});
    expect(page.items).toHaveLength(3);

    // Same builder Reddit uses — proves the unified comment path.
    const forest = buildCommentTree(page.items);
    expect(forest).toHaveLength(2); // c10 (with child c11) + c12
    expect(forest[0].replies).toHaveLength(1);
    expect(forest[0].replies[0].comment.dedupKey).toBe(
      "https://lemmy.world/comment/11",
    );
    expect(countComments(forest)).toBe(3);
  });

  it("getPost maps the post_view", async () => {
    const { adapter, urls } = fixtureAdapter();
    const post = await adapter.getPost(lid("lemmy.world", "post", 1001));
    expect(urls[0]).toContain("/post?id=1001");
    expect(post.commentCount).toBe(12);
  });

  it("vote without a JWT throws a typed NotAuthenticatedError", async () => {
    const { adapter } = fixtureAdapter();
    await expect(
      adapter.vote(lid("lemmy.world", "post", 1001), Vote.Up),
    ).rejects.toMatchObject({
      code: "NOT_AUTHENTICATED",
    });
  });

  it("resolveRemoteUrl works (Lemmy federation)", async () => {
    const { adapter } = fixtureAdapter();
    const resolved = await adapter.resolveRemoteUrl(
      "https://beehaw.org/c/news",
    );
    expect(resolved).toEqual({
      kind: "community",
      id: lid("lemmy.world", "community", 3),
    });
  });

  it("a comment link resolves to the comment and the post it's on", async () => {
    const view = { comment: { id: 9, post_id: 4 }, post: { id: 4 } };
    const { adapter, calls } = writeAdapter({
      "/resolve_object": { comment: view },
      "/comment?": { comment_view: view },
    });
    const resolved = {
      kind: "comment",
      id: lid("lemmy.world", "comment", 9),
      postId: lid("lemmy.world", "post", 4),
    };
    await expect(
      adapter.resolveRemoteUrl("https://beehaw.org/comment/77"),
    ).resolves.toEqual(resolved);
    // Its own link: by id, whatever the comment's home address is.
    await expect(
      adapter.resolveRemoteUrl("https://lemmy.world/comment/9"),
    ).resolves.toEqual(resolved);
    await expect(
      adapter.resolveRemoteUrl("https://lemmy.world/post/4/9"),
    ).resolves.toEqual(resolved);
    expect(calls.map((c) => c.url)).toEqual([
      expect.stringContaining("/resolve_object?q="),
      expect.stringMatching(/\/comment\?id=9$/),
      expect.stringMatching(/\/comment\?id=9$/),
    ]);
  });

  it("its own post link needs no request at all", async () => {
    const { adapter, urls } = fixtureAdapter();
    await expect(
      adapter.resolveRemoteUrl("https://lemmy.world/post/1001?scroll=1"),
    ).resolves.toEqual({
      kind: "post",
      id: lid("lemmy.world", "post", 1001),
    });
    expect(urls).toEqual([]);
  });

  describe("community search", () => {
    const cv = (id: number, actor: string, subscribers = 0) => ({
      community: { id, name: `c${id}`, actor_id: actor, local: false },
      counts: { subscribers },
    });
    const results = {
      communities: [
        cv(1, "https://lemmy.ml/c/linux", 68000),
        cv(2, "https://tux-edu.tv/video-channels/lxr"),
        cv(3, "https://poliverso.org/profile/eventilinux"),
        cv(4, "https://fedia.io/m/linux", 12),
      ],
    };

    it("searchCommunities ranks TopAll and drops non-community actors", async () => {
      const { adapter, calls } = writeAdapter({ "/search": results }, "");
      const page = await adapter.searchCommunities("linux", { limit: 10 });
      expect(calls[0].url).toContain("type_=Communities");
      expect(calls[0].url).toContain("sort=TopAll");
      expect(page.items.map((c) => c.ext && (c.ext as any).apId)).toEqual([
        "https://lemmy.ml/c/linux",
        "https://fedia.io/m/linux",
      ]);
    });

    it("search(communities) defaults to TopAll and filters the same way", async () => {
      const { adapter, calls } = writeAdapter({ "/search": results }, "");
      const page = await adapter.search("linux", "communities", { limit: 10 });
      expect(calls[0].url).toContain("sort=TopAll");
      expect(page.items).toHaveLength(2);
      // An explicit sort still wins.
      await adapter.search("linux", "communities", { sort: "new" });
      expect(calls[1].url).toContain("sort=New");
    });
  });

  describe("login", () => {
    const siteRes = {
      my_user: {
        local_user_view: {
          person: {
            id: 42,
            name: "alice",
            display_name: "Alice",
            avatar: "https://lemmy.world/a.png",
          },
        },
      },
    };

    function loginAdapter(loginRes: any) {
      const bodies: any[] = [];
      const fetchJson: FetchJson = async (url, init) => {
        if (url.includes("/user/login")) {
          bodies.push(JSON.parse(init!.body!));
          if (loginRes instanceof Error) throw loginRes;
          return loginRes;
        }
        if (url.includes("/site")) return siteRes;
        throw new Error(`unexpected url ${url}`);
      };
      return {
        adapter: new LemmyAdapter({ instance: "lemmy.world", fetchJson }),
        bodies,
      };
    }

    it("exchanges credentials for a JWT and loads identity from /site", async () => {
      const { adapter, bodies } = loginAdapter({ jwt: "JWT123" });
      const { account, secret } = await adapter.completeLogin({
        mode: "credentials",
        usernameOrEmail: "  alice ",
        password: "pw",
      });
      expect(bodies[0]).toEqual({
        username_or_email: "alice",
        password: "pw",
        totp_2fa_token: undefined,
      });
      expect(secret).toEqual({ source: "lemmy", jwt: "JWT123" });
      expect(account.isGuest).toBe(false);
      expect(account.username).toBe("alice");
      expect(account.displayName).toBe("Alice");
      expect(account.id).toBe(lid("lemmy.world", "user", 42));
      expect(adapter.account.username).toBe("alice");
    });

    it("passes the TOTP token through when provided", async () => {
      const { adapter, bodies } = loginAdapter({ jwt: "J" });
      await adapter.completeLogin({
        mode: "credentials",
        usernameOrEmail: "a",
        password: "p",
        totp: "654321",
      });
      expect(bodies[0].totp_2fa_token).toBe("654321");
    });

    it("maps a missing-2FA error to a friendly NotAuthenticated message", async () => {
      const { adapter } = loginAdapter(new Error("Lemmy: missing_totp_token"));
      await expect(
        adapter.completeLogin({
          mode: "credentials",
          usernameOrEmail: "a",
          password: "p",
        }),
      ).rejects.toMatchObject({
        code: "NOT_AUTHENTICATED",
        message: expect.stringMatching(/2FA/i),
      });
    });

    it("maps incorrect credentials to a friendly NotAuthenticated message", async () => {
      const { adapter } = loginAdapter(new Error("Lemmy: incorrect_login"));
      await expect(
        adapter.completeLogin({
          mode: "credentials",
          usernameOrEmail: "a",
          password: "p",
        }),
      ).rejects.toMatchObject({
        code: "NOT_AUTHENTICATED",
        message: expect.stringMatching(/incorrect/i),
      });
    });

    it("treats a response with no jwt as a failed login", async () => {
      const { adapter } = loginAdapter({ jwt: null });
      await expect(
        adapter.completeLogin({
          mode: "credentials",
          usernameOrEmail: "a",
          password: "p",
        }),
      ).rejects.toMatchObject({
        code: "NOT_AUTHENTICATED",
      });
    });

    it("restore() rehydrates identity from a stored JWT", async () => {
      const { adapter } = loginAdapter({ jwt: "ignored" });
      const account = await adapter.restore({ source: "lemmy", jwt: "STORED" });
      expect(account.isGuest).toBe(false);
      expect(account.username).toBe("alice");
    });

    it("restore() falls back to guest when the JWT is stale", async () => {
      const fetchJson: FetchJson = async (url) => {
        if (url.includes("/site")) throw new Error("Lemmy: not_logged_in");
        throw new Error(`unexpected url ${url}`);
      };
      const adapter = new LemmyAdapter({ instance: "lemmy.world", fetchJson });
      const account = await adapter.restore({ source: "lemmy", jwt: "STALE" });
      expect(account.isGuest).toBe(true);
    });

    it("logout() returns to a guest account", async () => {
      const { adapter } = loginAdapter({ jwt: "J" });
      await adapter.completeLogin({
        mode: "credentials",
        usernameOrEmail: "a",
        password: "p",
      });
      await adapter.logout();
      expect(adapter.account.isGuest).toBe(true);
    });
  });

  describe("writes (require JWT)", () => {
    it("save PUTs to /post/save and /comment/save (a POST there is a 404)", async () => {
      const { adapter, calls } = writeAdapter({
        "/post/save": {},
        "/comment/save": {},
      });
      await adapter.save(lid("lemmy.world", "post", 1001), true);
      await adapter.save(lid("lemmy.world", "comment", 11), false);
      expect(calls[0]).toMatchObject({
        method: "PUT",
        body: { post_id: 1001, save: true },
      });
      expect(calls[0].url).toContain("/post/save");
      expect(calls[1]).toMatchObject({
        method: "PUT",
        body: { comment_id: 11, save: false },
      });
      expect(calls[1].url).toContain("/comment/save");
    });

    it("save without a JWT throws NotAuthenticated", async () => {
      const adapter = new LemmyAdapter({
        instance: "lemmy.world",
        fetchJson: async () => ({}),
      });
      await expect(
        adapter.save(lid("lemmy.world", "post", 1), true),
      ).rejects.toMatchObject({ code: "NOT_AUTHENTICATED" });
    });

    it("submitComment posts top-level (no parent_id) vs reply (parent_id)", async () => {
      const cv = lemmyCommentsFixture.comments[0];
      const { adapter, calls } = writeAdapter({
        "/comment": { comment_view: cv },
      });
      await adapter.submitComment({
        postId: lid("lemmy.world", "post", 1001),
        parentId: lid("lemmy.world", "post", 1001),
        markdown: "hi",
      });
      expect(calls[0].body).toEqual({ content: "hi", post_id: 1001 });
      await adapter.submitComment({
        postId: lid("lemmy.world", "post", 1001),
        parentId: lid("lemmy.world", "comment", 10),
        markdown: "re",
      });
      expect(calls[1].body).toEqual({
        content: "re",
        post_id: 1001,
        parent_id: 10,
      });
    });

    it("setSubscription follows/unfollows and returns the updated community", async () => {
      const cv = {
        community: {
          id: 7,
          name: "tech",
          local: true,
          actor_id: "https://lemmy.world/c/tech",
        },
        counts: { subscribers: 5 },
        subscribed: "Subscribed",
      };
      const { adapter, calls } = writeAdapter({
        "/community/follow": { community_view: cv },
      });
      const c = await adapter.setSubscription(
        lid("lemmy.world", "community", 7),
        true,
      );
      expect(calls[0].body).toEqual({ community_id: 7, follow: true });
      expect(c.name).toBe("tech");
    });

    it("getSubscriptions lists the Subscribed communities", async () => {
      const communities = [
        {
          community: {
            id: 7,
            name: "tech",
            local: true,
            actor_id: "https://lemmy.world/c/tech",
          },
          counts: { subscribers: 5 },
        },
      ];
      const { adapter, calls } = writeAdapter({
        "/community/list": { communities },
      });
      const list = await adapter.getSubscriptions();
      expect(calls[0].url).toContain("type_=Subscribed");
      expect(list).toHaveLength(1);
      expect(list[0].handle).toBe("tech");
    });

    it("getUserContent maps posts and comments and paginates by page number", async () => {
      const res = {
        posts: lemmyListFixture.posts,
        comments: lemmyCommentsFixture.comments,
      };
      const { adapter, calls } = writeAdapter({ "/user": res });
      const page = await adapter.getUserContent(
        lid("lemmy.world", "user", 42),
        "overview",
        { limit: 25 },
      );
      expect(calls[0].url).toContain("person_id=42");
      expect(page.items.length).toBe(
        lemmyListFixture.posts.length + lemmyCommentsFixture.comments.length,
      );
      expect(page.nextCursor).toBe(2);
    });

    it("search posts hits /search with the right type", async () => {
      const { adapter, calls } = writeAdapter({
        "/search": { posts: lemmyListFixture.posts },
      });
      const page = await adapter.search("cats", "posts", { limit: 25 });
      expect(calls[0].url).toContain("type_=Posts");
      expect(page.items).toHaveLength(2);
    });

    it("search comments asks for the best first, each naming its thread", async () => {
      const cv = lemmyCommentsFixture.comments[0];
      const { adapter, calls } = writeAdapter({
        "/search": {
          comments: [{ ...cv, post: { ...cv.post, name: "Cats", nsfw: true } }],
        },
      });
      const page = await adapter.search("cats", "comments", {});
      expect(calls[0].url).toContain("type_=Comments");
      expect(calls[0].url).toContain("sort=TopAll");
      expect(page.items[0].context).toMatchObject({
        postTitle: "Cats",
        postNSFW: true,
      });
      expect(page.nextCursor).toBe(2);
    });

    it("editContent PUTs a comment edit", async () => {
      const cv = lemmyCommentsFixture.comments[0];
      const { adapter, calls } = writeAdapter({
        "/comment": { comment_view: cv },
      });
      await adapter.editContent(
        lid("lemmy.world", "comment", 10),
        "edited body",
      );
      expect(calls[0].method).toBe("PUT");
      expect(calls[0].body).toEqual({ comment_id: 10, content: "edited body" });
    });

    it("editContent PUTs a post body edit", async () => {
      const pv = lemmyListFixture.posts[0];
      const { adapter, calls } = writeAdapter({ "/post": { post_view: pv } });
      await adapter.editContent(lid("lemmy.world", "post", 1001), "new body");
      expect(calls[0].method).toBe("PUT");
      expect(calls[0].body).toEqual({ post_id: 1001, body: "new body" });
    });

    it("deleteContent marks a comment deleted", async () => {
      const { adapter, calls } = writeAdapter({ "/comment/delete": {} });
      await adapter.deleteContent(lid("lemmy.world", "comment", 10));
      expect(calls[0].body).toEqual({ comment_id: 10, deleted: true });
    });

    it("getUnreadCount sums replies, mentions and messages", async () => {
      const { adapter } = writeAdapter({
        "/user/unread_count": { replies: 2, mentions: 1, private_messages: 3 },
      });
      expect(await adapter.getUnreadCount()).toBe(6);
    });

    it("getInbox maps comment replies", async () => {
      const replies = [
        {
          comment_reply: { id: 1, read: false },
          comment: {
            content: "nice post",
            published: "2024-01-01T00:00:00Z",
            ap_id: "https://lemmy.world/comment/1",
          },
          creator: {
            id: 2,
            name: "bob",
            local: true,
            actor_id: "https://lemmy.world/u/bob",
          },
          post: { id: 9, name: "The Post" },
        },
      ];
      const { adapter, calls } = writeAdapter({ "/user/replies": { replies } });
      const page = await adapter.getInbox("replies", { limit: 25 });
      expect(calls[0].url).toContain("/user/replies");
      expect(page.items).toHaveLength(1);
      expect(page.items[0].kind).toBe("commentReply");
      expect(page.items[0].read).toBe(false);
      expect(page.items[0].author?.handle).toBe("bob");
      expect(page.items[0].id).toBe(lid("lemmy.world", "message", "reply:1"));
    });

    it("getInbox tells a comment on your post from a reply to your comment", async () => {
      const reply = (id: number, path?: string) => ({
        comment_reply: { id, read: false },
        comment: { id, content: "hi", path },
        post: { id: 9, name: "The Post" },
      });
      const { adapter } = writeAdapter({
        "/user/replies": {
          replies: [reply(5, "0.5"), reply(6, "0.5.6"), reply(7)],
        },
      });
      const page = await adapter.getInbox("replies", { limit: 25 });
      const kinds = Object.fromEntries(
        page.items.map((n) => [n.contextRoute?.params?.commentId, n.kind]),
      );
      expect(kinds).toEqual({
        "5": "postReply",
        "6": "commentReply",
        "7": "commentReply",
      });
    });

    it("getInbox asks for unread replies and mentions, and no messages", async () => {
      const { adapter, calls } = writeAdapter({
        "/user/replies": {
          replies: [{ comment_reply: { id: 1, read: false }, comment: {} }],
        },
        "/user/mention": { mentions: [] },
      });
      const page = await adapter.getInbox("unread", { limit: 25 });
      expect(page.items).toHaveLength(1);
      expect(page.nextCursor).toBeUndefined();
      expect(calls.map((c) => c.url)).toEqual([
        expect.stringMatching(/\/user\/replies.*unread_only=true/),
        expect.stringMatching(/\/user\/mention.*unread_only=true/),
      ]);
    });

    it("getInbox misses no unread reply when some are read between pages", async () => {
      let unread = Array.from({ length: 80 }, (_, i) => i + 1);
      const pages: number[] = [];
      const fetchJson: FetchJson = async (url, init) => {
        if (init?.body) {
          const { comment_reply_id } = JSON.parse(init.body);
          unread = unread.filter((id) => id !== comment_reply_id);
          return {};
        }
        if (!url.includes("/user/replies")) return { mentions: [] };
        const page = Number(new URL(url).searchParams.get("page"));
        pages.push(page);
        return {
          replies: unread
            .slice((page - 1) * 25, page * 25)
            .map((id) => ({ comment_reply: { id, read: false }, comment: {} })),
        };
      };
      const adapter = new LemmyAdapter({
        instance: "lemmy.world",
        fetchJson,
        jwt: "JWT",
      });
      const listed = new Set<JanusId>();
      const read = (from: number, to: number) =>
        Promise.all(
          [...listed].slice(from, to).map((id) => adapter.markRead(id, true)),
        );
      let cursor: PageCursor | undefined;
      const next = async () => {
        const page = await adapter.getInbox("unread", { limit: 25, cursor });
        for (const n of page.items) listed.add(n.id);
        cursor = page.nextCursor;
      };
      await next();
      await next();
      // More than one page's worth, then a few.
      await read(0, 30);
      await next();
      expect(listed.size).toBe(55);
      await read(30, 35);
      while (cursor !== undefined) await next();
      expect(listed.size).toBe(80);
      // Nothing read since: straight on to the next page.
      expect(pages).toEqual([1, 2, 1, 1, 2]);
    });

    it("getInbox leaves out the messages you sent", async () => {
      const pm = (id: number, creator: number) => ({
        private_message: { id, read: false, content: `pm ${id}` },
        creator: { id: creator, name: `user${creator}`, local: true },
      });
      const { adapter } = writeAdapter({
        "/private_message/list": { private_messages: [pm(1, 7), pm(2, 42)] },
      });
      adapter.account = {
        ...adapter.account,
        id: lid("lemmy.world", "user", 7),
      };
      const page = await adapter.getInbox("messages", { limit: 25 });
      expect(page.items.map((n) => n.author?.username)).toEqual(["user42"]);
    });

    it("markRead routes by the encoded notification type", async () => {
      const { adapter, calls } = writeAdapter({
        "/comment/mark_as_read": {},
        "/private_message/mark_as_read": {},
      });
      await adapter.markRead(lid("lemmy.world", "message", "reply:1"), true);
      expect(calls[0].url).toContain("/comment/mark_as_read");
      expect(calls[0].body).toEqual({ comment_reply_id: 1, read: true });
      await adapter.markRead(lid("lemmy.world", "message", "pm:5"), true);
      expect(calls[1].url).toContain("/private_message/mark_as_read");
      expect(calls[1].body).toEqual({ private_message_id: 5, read: true });
    });

    it("sendMessage posts a private message to the recipient", async () => {
      const { adapter, calls } = writeAdapter({ "/private_message": {} });
      await adapter.sendMessage({
        to: lid("lemmy.world", "user", 42),
        markdown: "hello",
      });
      expect(calls[0].body).toEqual({ content: "hello", recipient_id: 42 });
    });

    it("blockUser posts a block", async () => {
      const { adapter, calls } = writeAdapter({ "/user/block": {} });
      await adapter.blockUser(lid("lemmy.world", "user", 42), true);
      expect(calls[0].body).toEqual({ person_id: 42, block: true });
    });

    it("reportContent posts to /post/report for a post", async () => {
      const { adapter, calls } = writeAdapter({ "/post/report": {} });
      await adapter.reportContent(lid("lemmy.world", "post", 1001), "spam");
      expect(calls[0].url).toContain("/post/report");
      expect(calls[0].body).toEqual({ post_id: 1001, reason: "spam" });
    });

    it("reportContent posts to /comment/report for a comment", async () => {
      const { adapter, calls } = writeAdapter({ "/comment/report": {} });
      await adapter.reportContent(lid("lemmy.world", "comment", 55), "rude");
      expect(calls[0].url).toContain("/comment/report");
      expect(calls[0].body).toEqual({ comment_id: 55, reason: "rude" });
    });

    it("search threads community_id + Top time window into the query", async () => {
      const { adapter, calls } = writeAdapter({ "/search": { posts: [] } });
      await adapter.search("cats", "posts", {
        sort: "top",
        timeWindow: "week",
        communityId: lid("lemmy.world", "community", 7),
      });
      expect(calls[0].url).toContain("/search");
      expect(calls[0].url).toContain("community_id=7");
      expect(calls[0].url).toContain("sort=TopWeek");
    });

    it("getCustomEmojis maps /site custom_emojis to insertable markdown", async () => {
      const site = {
        custom_emojis: [
          {
            custom_emoji: {
              shortcode: "marx-hi",
              image_url: "https://hexbear.net/pictrs/image/m.png",
              alt_text: "marx waving",
              category: "Theory",
            },
            keywords: [{ keyword: "wave" }, { keyword: "hi" }],
          },
        ],
      };
      const adapter = new LemmyAdapter({
        instance: "hexbear.net",
        fetchJson: async (u) => (u.includes("/site") ? site : {}),
      });
      const emojis = await adapter.getCustomEmojis();
      expect(emojis).toHaveLength(1);
      expect(emojis[0]).toMatchObject({
        shortcode: "marx-hi",
        url: "https://hexbear.net/pictrs/image/m.png",
        category: "Theory",
        keywords: ["wave", "hi"],
      });
      expect(emojis[0].markdown).toBe(
        '![marx-hi](https://hexbear.net/pictrs/image/m.png "emoji marx-hi")',
      );
    });

    it("getDownvotesEnabled reads enable_downvotes from /site (false on Hexbear-like)", async () => {
      const off = new LemmyAdapter({
        instance: "hexbear.net",
        fetchJson: async (u) =>
          u.includes("/site")
            ? { site_view: { local_site: { enable_downvotes: false } } }
            : {},
      });
      expect(await off.getDownvotesEnabled()).toBe(false);
      const on = new LemmyAdapter({
        instance: "lemmy.ml",
        fetchJson: async (u) =>
          u.includes("/site")
            ? { site_view: { local_site: { enable_downvotes: true } } }
            : {},
      });
      expect(await on.getDownvotesEnabled()).toBe(true);
      const missing = new LemmyAdapter({
        instance: "x",
        fetchJson: async () => ({}),
      });
      expect(await missing.getDownvotesEnabled()).toBe(true); // fail open
    });

    it("uploadImage POSTs to pict-rs and returns the public URL", async () => {
      let uploadUrl = "";
      const uploadFetch = async (url: string, init: any) => {
        uploadUrl = url;
        expect(init.method).toBe("POST");
        expect(init.headers.Authorization).toBe("Bearer JWT");
        return {
          json: async () => ({
            files: [{ file: "abc.png", delete_token: "tok" }],
          }),
        };
      };
      const adapter = new LemmyAdapter({
        instance: "lemmy.world",
        fetchJson: async () => ({}),
        jwt: "JWT",
        uploadFetch,
      });
      const result = await adapter.uploadImage({
        uri: "file:///tmp/a.png",
        name: "a.png",
        mimeType: "image/png",
      });
      expect(uploadUrl).toBe("https://lemmy.world/pictrs/image");
      expect(result).toEqual({
        url: "https://lemmy.world/pictrs/image/abc.png",
        deleteToken: "tok",
      });
    });
  });

  describe("moderation", () => {
    it("routes post + comment actions to the right Lemmy endpoints", async () => {
      const { adapter, calls } = writeAdapter({
        "/post/remove": {},
        "/post/lock": {},
        "/post/feature": {},
        "/comment/remove": {},
        "/comment/distinguish": {},
      });
      const postId = lid("lemmy.world", "post", 5);
      const commentId = lid("lemmy.world", "comment", 9);
      await adapter.moderate!(postId, { kind: "remove" });
      await adapter.moderate!(postId, { kind: "lock", locked: true });
      await adapter.moderate!(postId, { kind: "pin", pinned: true });
      await adapter.moderate!(commentId, { kind: "remove" });
      await adapter.moderate!(commentId, {
        kind: "distinguish",
        distinguished: true,
      });
      expect(calls[0].url).toContain("/post/remove");
      expect(calls[0].body).toMatchObject({ post_id: 5, removed: true });
      expect(calls[1].url).toContain("/post/lock");
      expect(calls[1].body).toMatchObject({ post_id: 5, locked: true });
      expect(calls[2].url).toContain("/post/feature");
      expect(calls[2].body).toMatchObject({
        post_id: 5,
        featured: true,
        feature_type: "Community",
      });
      expect(calls[3].url).toContain("/comment/remove");
      expect(calls[3].body).toMatchObject({ comment_id: 9, removed: true });
      expect(calls[4].url).toContain("/comment/distinguish");
      expect(calls[4].body).toMatchObject({
        comment_id: 9,
        distinguished: true,
      });
    });
  });
});

describe("LemmyAdapter.getCommunityIcons", () => {
  it("looks each id up via /community?id= and leaves failures out", async () => {
    const urls: string[] = [];
    const fetchJson: FetchJson = async (url) => {
      urls.push(url);
      const id = new URL(url).searchParams.get("id");
      if (id === "1")
        return {
          community_view: {
            community: {
              id: 1,
              name: "pics",
              actor_id: "https://lemmy.world/c/pics",
              local: true,
              icon: "https://lemmy.world/pictrs/image/pics.png",
            },
            counts: {},
          },
        };
      if (id === "2")
        return {
          community_view: {
            community: {
              id: 2,
              name: "plain",
              actor_id: "https://lemmy.world/c/plain",
              local: true,
            },
            counts: {},
          },
        };
      throw new Error("HTTP 404");
    };
    const adapter = new LemmyAdapter({ instance: "lemmy.world", fetchJson });
    const ids = [
      lid("lemmy.world", "community", 1),
      lid("lemmy.world", "community", 2),
      lid("lemmy.world", "community", 3),
    ];
    const icons = await adapter.getCommunityIcons(ids);
    expect(urls.every((u) => u.includes("/api/v3/community?id="))).toBe(true);
    expect(icons).toEqual({
      [ids[0]]:
        "https://lemmy.world/pictrs/image/pics.png?thumbnail=256&format=webp",
      [ids[1]]: null,
    });
  });

  it("profile comment rows already carry the community icon (CommentView)", () => {
    const c = mapLemmyComment(
      {
        comment: {
          id: 9,
          post_id: 5,
          path: "0.9",
          content: "hi",
          published: "2024-01-01T00:00:00Z",
          ap_id: "x",
        },
        creator: {
          id: 1,
          name: "alice",
          actor_id: "https://lemmy.world/u/alice",
          local: true,
        },
        post: { id: 5, name: "A post" },
        community: {
          id: 1,
          name: "pics",
          actor_id: "https://lemmy.world/c/pics",
          local: true,
          icon: "https://lemmy.world/pictrs/image/pics.png",
        },
        counts: { score: 1 },
      },
      lid("lemmy.world", "post", 5),
      "lemmy.world",
    );
    expect(c.context?.community.icon).toBe(
      "https://lemmy.world/pictrs/image/pics.png?thumbnail=256&format=webp",
    );
  });
});
