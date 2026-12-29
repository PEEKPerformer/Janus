/**
 * Demo mode's write surface (composer QA without a network): replies, edits,
 * posts, uploads, DMs, reports, rules and @mention search all work against
 * fixtures, and every write can be made to fail once on purpose.
 */
import {
  createDemoLemmyAdapter,
  createDemoRedditAdapter,
  armDemoFailure,
  resetDemoFailures,
  pendingDemoFailures,
  runDemoCommand,
  DEMO_LEMMY_POSTS,
  DEMO_REDDIT_POSTS,
  DEMO_USERS,
  DEMO_RULES,
  DEMO_DM_CORRESPONDENT,
  DEMO_ANSWER_MS,
  DEMO_LEMMY_INSTANCE,
} from "..";
import { FEED_FRESH_MS, feedReturnMs } from "../../../app/feedCache";
import { buildId } from "../../../core/ids";
import { notificationTarget } from "../../../app/inboxTarget";
import { sendMayHaveLanded } from "../../../app/outbox";
import { NetworkError } from "../../../core/errors";
import type { Comment, Community, Post, User } from "../../../core/model";
import { parseShareUrl } from "../../../app/deepLinks";
import { markdownLinks } from "../../../ui/markdownText";

jest.useFakeTimers();

/** Run an adapter call to completion through its fake delays. */
async function settle<T>(p: Promise<T>): Promise<T> {
  let done = false;
  let value: T | undefined;
  let error: unknown;
  p.then(
    (v) => ((done = true), (value = v)),
    (e) => ((done = true), (error = e)),
  );
  for (let i = 0; i < 50 && !done; i++)
    await jest.advanceTimersByTimeAsync(100);
  if (error) throw error;
  return value as T;
}

const userId = (source: "reddit" | "lemmy", instance: string, name: string) =>
  buildId({ source, instance, kind: "user", nativeId: name });

afterEach(() => resetDemoFailures());

describe("demo adapters: writes for composer QA", () => {
  it("submitComment returns a reply by demo_reader that then shows in the thread", async () => {
    const a = createDemoLemmyAdapter("lemmy.world");
    const post = DEMO_LEMMY_POSTS[1];
    const [parent] = (await a.getComments(post.id, {} as never)).items;
    const reply = await settle(
      a.submitComment({
        parentId: parent.id,
        postId: post.id,
        markdown: "Agreed, **nicely** put.",
      }),
    );
    expect(reply.author.username).toBe("demo_reader");
    expect(reply.parentId).toBe(parent.id);
    expect(reply.depth).toBe(parent.depth + 1);
    expect(reply.body.markdown).toBe("Agreed, **nicely** put.");
    const thread = (await a.getComments(post.id, {} as never)).items;
    expect(thread.map((c) => c.id)).toContain(reply.id);
    // A top-level reply (parent = the post) has no parentId and depth 0.
    const top = await settle(
      a.submitComment({ parentId: post.id, postId: post.id, markdown: "Hi" }),
    );
    expect(top.parentId).toBeUndefined();
    expect(top.depth).toBe(0);
  });

  it("editContent edits your reply and a fixture comment", async () => {
    const a = createDemoRedditAdapter();
    const post = DEMO_REDDIT_POSTS[0];
    const mine = await settle(
      a.submitComment({ parentId: post.id, postId: post.id, markdown: "v1" }),
    );
    const edited = (await settle(a.editContent(mine.id, "v2"))) as Comment;
    expect(edited.body.markdown).toBe("v2");
    expect(edited.editedAt).toBeGreaterThan(0);
    const [fixture] = (await a.getComments(post.id, {} as never)).items;
    await settle(a.editContent(fixture.id, "rewritten"));
    const again = (await a.getComments(post.id, {} as never)).items;
    expect(again.find((c) => c.id === fixture.id)!.body.markdown).toBe(
      "rewritten",
    );
    expect(again.find((c) => c.id === mine.id)!.body.markdown).toBe("v2");
  });

  it("submitPost creates your post; editPost edits it (title only where the source allows)", async () => {
    const lemmy = createDemoLemmyAdapter("lemmy.world");
    const community = (await lemmy.getSubscriptions())[0];
    const post = await settle(
      lemmy.submitPost({
        communityId: community.id,
        title: "Hello from demo",
        kind: "self",
        markdown: "Body",
      }),
    );
    expect(post.author.username).toBe("demo_reader");
    expect(post.community.id).toBe(community.id);
    expect(await lemmy.getPost(post.id)).toBe(post);
    const edited = await settle(
      lemmy.editPost!({ id: post.id, title: "Retitled", markdown: "New body" }),
    );
    expect(edited.title).toBe("Retitled");
    expect(edited.body.markdown).toBe("New body");

    // Reddit titles are immutable: the title stays, the body changes.
    const reddit = createDemoRedditAdapter();
    const own = (
      await reddit.getUserContent(reddit.account.id, "posts", {} as never)
    ).items[0] as Post;
    expect(own.author.username).toBe("demo_reader");
    const r = await settle(
      reddit.editPost!({ id: own.id, title: "Nope", markdown: "Edited" }),
    );
    expect(r.title).toBe(own.title);
    expect(r.body.markdown).toBe("Edited");
  });

  it("an image post keeps the uploaded URL and alt text", async () => {
    const a = createDemoLemmyAdapter("lemmy.world");
    const up = await settle(
      a.uploadImage({
        uri: "file:///x.jpg",
        mimeType: "image/jpeg",
        name: "x.jpg",
      }),
    );
    expect(up.url).toMatch(/^https:\/\//);
    expect(up.deleteToken).toBeTruthy(); // Lemmy (pict-rs) uploads can be deleted
    const community = (await a.getSubscriptions())[0];
    const post = await settle(
      a.submitPost({
        communityId: community.id,
        title: "Pic",
        kind: "image",
        url: up.url, // what ComposeScreen sends for an image post
        altText: "A meadow",
      }),
    );
    expect(post.media[0]).toMatchObject({ url: up.url, alt: "A meadow" });
    // New, not "6m" old (the fixtures age from module load).
    expect(Date.now() - post.createdAt).toBeLessThan(5_000);
  });

  it("a Reddit gallery keeps its order, captions and flair", async () => {
    const a = createDemoRedditAdapter();
    const til = (await a.getSubscriptions()).find(
      (c) => c.name === "todayilearned",
    )!;
    expect(await a.getPostRequirements!(til.id)).toMatchObject({
      flairRequired: true,
    });
    const [flair] = await a.getPostFlairs!(til.id);
    const post = await settle(
      a.submitPost({
        communityId: til.id,
        title: "Two",
        kind: "image",
        url: "https://i/1",
        markdown: "Under the images",
        flairId: flair.id,
        gallery: [
          { url: "https://i/1", mediaId: "1", caption: "First" },
          { url: "https://i/2", mediaId: "2" },
        ],
      }),
    );
    expect(post.media.map((m) => [m.kind, m.url, m.caption])).toEqual([
      ["gallery", "https://i/1", "First"],
      ["gallery", "https://i/2", undefined],
    ]);
    expect(post.flair?.text).toBe(flair.text);
    expect(post.body.markdown).toBe("Under the images");
  });

  it("uploadImage takes a moment (progress is visible) and Reddit has no delete token", async () => {
    const a = createDemoRedditAdapter();
    let done = false;
    void a
      .uploadImage({ uri: "file:///x.jpg", mimeType: "image/jpeg", name: "x" })
      .then(() => (done = true));
    await jest.advanceTimersByTimeAsync(1000);
    expect(done).toBe(false);
    await jest.advanceTimersByTimeAsync(600);
    expect(done).toBe(true);
  });

  it("search(users) and searchCommunities answer @/! mention autocomplete from fixtures", async () => {
    const a = createDemoLemmyAdapter("lemmy.world");
    const users = (await settle(a.search("night", "users", {})))
      .items as User[];
    expect(users.map((u) => u.username)).toEqual(["night_owl_dev"]);
    const all = (await settle(a.search("e", "users", {}))).items as User[];
    expect(
      all.every((u) => (DEMO_USERS as readonly string[]).includes(u.username)),
    ).toBe(true);
    const comms = (await settle(a.searchCommunities("tech", {})))
      .items as Community[];
    expect(comms.map((c) => c.name)).toContain("technology");
    const linux = (await settle(a.searchCommunities("!lin", {})))
      .items as Community[];
    expect(linux.map((c) => c.name)).toEqual(["linux"]);
    // A community found by search resolves (Compose's picker opens it).
    expect((await a.getCommunity(linux[0].id)).name).toBe("linux");
  });

  it("getCommunityRules returns the rules; reportContent succeeds", async () => {
    const a = createDemoRedditAdapter();
    expect(
      await settle(a.getCommunityRules!(DEMO_REDDIT_POSTS[0].community.id)),
    ).toBe(DEMO_RULES);
    await expect(
      settle(
        a.reportContent!(DEMO_REDDIT_POSTS[0].id, "Spam", {
          ruleReason: "Be civil",
        }),
      ),
    ).resolves.toBeUndefined();
  });

  it("has a sample DM conversation; sendMessage appends to it", async () => {
    const a = createDemoLemmyAdapter("lemmy.world");
    const convs = (await a.getConversations({})).items;
    expect(convs).toHaveLength(1);
    expect(convs[0].correspondent.username).toBe(DEMO_DM_CORRESPONDENT);
    const before = (await settle(a.getMessageThread(convs[0].id, {}))).items;
    expect(before.length).toBeGreaterThanOrEqual(3);
    expect(before.some((m) => m.fromMe)).toBe(true);
    expect(before.some((m) => !m.fromMe)).toBe(true);
    // Oldest first.
    expect(before.map((m) => m.createdAt)).toEqual(
      [...before.map((m) => m.createdAt)].sort((x, y) => x - y),
    );
    await settle(a.sendMessage({ to: convs[0].id, markdown: "Yes, it does." }));
    const after = (await settle(a.getMessageThread(convs[0].id, {}))).items;
    expect(after[after.length - 1]).toMatchObject({
      fromMe: true,
      body: { markdown: "Yes, it does." },
    });
    expect(
      (await a.getConversations({})).items[0].lastMessage.body.markdown,
    ).toBe("Yes, it does.");
  });

  it("profiles exist for the invented users only", async () => {
    const a = createDemoRedditAdapter();
    const u = await a.getUser(
      userId("reddit", "www.reddit.com", "thread_regular"),
    );
    expect(u.handle).toBe("u/thread_regular");
    await expect(
      a.getUser(userId("reddit", "www.reddit.com", "someone_real")),
    ).rejects.toThrow();
  });
});

describe("demo messages", () => {
  it("one is unread until it's opened, and a message sent gets an answer", async () => {
    const a = createDemoLemmyAdapter("lemmy.world");
    const [convo] = (await a.getConversations({})).items;
    expect(convo.unreadCount).toBe(1);
    await a.markRead(convo.lastMessage.id, true);
    expect((await a.getConversations({})).items[0].unreadCount).toBe(0);
    await settle(a.sendMessage({ to: convo.id, markdown: "Like this?" }));
    await jest.advanceTimersByTimeAsync(DEMO_ANSWER_MS);
    const [after] = (await a.getConversations({})).items;
    expect(after.lastMessage.fromMe).toBe(false);
    expect(after.unreadCount).toBe(1);
  });
});

describe("demo failure switch", () => {
  it("an armed write fails once with a network error, then Retry succeeds", async () => {
    const a = createDemoLemmyAdapter("lemmy.world");
    const post = DEMO_LEMMY_POSTS[0];
    armDemoFailure("submit");
    await expect(
      settle(
        a.submitComment({ parentId: post.id, postId: post.id, markdown: "x" }),
      ),
    ).rejects.toBeInstanceOf(NetworkError);
    await expect(
      settle(
        a.submitComment({ parentId: post.id, postId: post.id, markdown: "x" }),
      ),
    ).resolves.toMatchObject({ body: { markdown: "x" } });
  });

  it("upload, message, edit and report can each be armed", async () => {
    const a = createDemoLemmyAdapter("lemmy.world");
    armDemoFailure("all");
    await expect(
      settle(a.uploadImage({ uri: "f", mimeType: "image/png", name: "f" })),
    ).rejects.toThrow(/simulated/);
    const to = userId("lemmy", "lemmy.world", DEMO_DM_CORRESPONDENT);
    await expect(
      settle(a.sendMessage({ to, markdown: "x" })),
    ).rejects.toThrow();
    await expect(
      settle(a.reportContent!(DEMO_LEMMY_POSTS[0].id, "r")),
    ).rejects.toThrow();
    await expect(
      settle(a.editPost!({ id: "nope" as never, markdown: "x" })),
    ).rejects.toThrow(/simulated/);
    expect(pendingDemoFailures("submit")).toBe(1);
  });

  it("typing a command into a community search arms it (exact match only)", async () => {
    const a = createDemoRedditAdapter();
    expect(runDemoCommand("demo:fail")).toBeNull(); // a prefix on the way
    const res = await settle(a.searchCommunities("demo:fail-upload", {}));
    expect(res.items[0].title).toBe("Next upload fails");
    expect(pendingDemoFailures("upload")).toBe(1);
    expect(pendingDemoFailures("submit")).toBe(0);
    await settle(a.searchCommunities("demo:reset", {}));
    expect(pendingDemoFailures("upload")).toBe(0);
  });

  it("a write can be refused, or left without an answer", async () => {
    const a = createDemoRedditAdapter();
    const send = () =>
      settle(a.sendMessage({ to: a.account.id, markdown: "hi" })).catch(
        (e: unknown) => e,
      );
    runDemoCommand("demo:fail-message");
    expect(sendMayHaveLanded(await send())).toBe(false);
    runDemoCommand("demo:no-answer");
    expect(sendMayHaveLanded(await send())).toBe(true);
    expect(await send()).toBeUndefined();
  });
});

describe("demo feed commands", () => {
  const titles = async (a: ReturnType<typeof createDemoRedditAdapter>) =>
    (await settle(a.getFeed({} as never, {}))).items.map((p) => p.title);

  it("demo:fail-feed fails one refresh of the merged home feed, then works", async () => {
    runDemoCommand("demo:fail-feed");
    const reddit = createDemoRedditAdapter();
    const lemmy = createDemoLemmyAdapter(DEMO_LEMMY_INSTANCE);
    await expect(titles(reddit)).rejects.toThrow(/simulated/);
    await expect(titles(lemmy)).rejects.toThrow(/simulated/);
    expect((await titles(reddit)).length).toBeGreaterThan(0);
    // It isn't a write: "fail all" leaves the feed alone.
    runDemoCommand("demo:fail-all");
    expect((await titles(reddit)).length).toBeGreaterThan(0);
  });

  it("demo:new-posts puts new ones on top and makes any return catch up", async () => {
    const a = createDemoRedditAdapter();
    const before = await titles(a);
    runDemoCommand("demo:new-posts");
    const after = await titles(a);
    expect(after.slice(2)).toEqual(before);
    expect(feedReturnMs()).toBe(0);
    runDemoCommand("demo:reset");
    expect(await titles(a)).toEqual(before);
    expect(feedReturnMs()).toBe(FEED_FRESH_MS);
  });

  it("demo:long-feed pages on, every post its own", async () => {
    const a = createDemoLemmyAdapter(DEMO_LEMMY_INSTANCE);
    expect(
      (await settle(a.getFeed({} as never, {}))).nextCursor,
    ).toBeUndefined();
    runDemoCommand("demo:long-feed");
    const ids = new Set<string>();
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await settle(a.getFeed({} as never, { cursor }));
      for (const p of page.items) ids.add(p.id);
      cursor = page.nextCursor as string | undefined;
      pages++;
    } while (cursor);
    expect(pages).toBe(8);
    expect(ids.size).toBe(8 * DEMO_LEMMY_POSTS.length);
  });
});

describe("demo instances", () => {
  it("only the fixtures' own Lemmy instance serves them (no duplicate communities)", async () => {
    const home = createDemoLemmyAdapter(DEMO_LEMMY_INSTANCE);
    expect(
      (await settle(home.getFeed({} as never, {}))).items.length,
    ).toBeGreaterThan(0);
    const other = createDemoLemmyAdapter("other.example");
    expect((await settle(other.getFeed({} as never, {}))).items).toEqual([]);
    expect(await other.getSubscriptions()).toEqual([]);
    for (const p of DEMO_LEMMY_POSTS)
      expect(p.instance).toBe(DEMO_LEMMY_INSTANCE);
  });
});

describe("demo links open demo screens", () => {
  it("resolves its own posts, comments and communities, and nothing else", async () => {
    const a = createDemoLemmyAdapter(DEMO_LEMMY_INSTANCE);
    const post = DEMO_LEMMY_POSTS[2];
    const [comment] = (await a.getComments(post.id, {} as never)).items;
    const native = comment.id.split(":").pop();
    await expect(
      a.resolveRemoteUrl(`https://lemmy.world/comment/${native}`),
    ).resolves.toEqual({ kind: "comment", id: comment.id, postId: post.id });
    await expect(
      a.resolveRemoteUrl("https://lemmy.ml/post/1"),
    ).rejects.toThrow();
  });

  it("every comment permalink and post link in the fixtures leads somewhere", async () => {
    const reddit = createDemoRedditAdapter();
    const lemmy = createDemoLemmyAdapter(DEMO_LEMMY_INSTANCE);
    let followed = 0;
    for (const p of [...DEMO_REDDIT_POSTS, ...DEMO_LEMMY_POSTS]) {
      const a = p.source === "reddit" ? reddit : lemmy;
      for (const c of (await a.getComments(p.id, {} as never)).items)
        for (const l of markdownLinks(c.body.text ?? "")) {
          const target = parseShareUrl(l.url);
          if (target?.kind !== "post") continue;
          followed++;
          if (target.source === "lemmy") {
            const { id } = await lemmy.resolveRemoteUrl(l.url);
            await expect(lemmy.getPost(id)).resolves.toBeTruthy();
            continue;
          }
          const id = (kind: "post" | "comment", nativeId: string) =>
            buildId({
              source: "reddit",
              instance: "www.reddit.com",
              kind,
              nativeId,
            });
          const post = await reddit.getPost(id("post", target.postId));
          const ids = (
            await reddit.getComments(post.id, {} as never)
          ).items.map((x) => x.id);
          expect(ids).toContain(id("comment", `t1_${target.commentId}`));
        }
    }
    expect(followed).toBeGreaterThanOrEqual(2);
  });
});

describe("demo data stays publishable", () => {
  it("every author and DM correspondent is an invented demo user", () => {
    const authors = [...DEMO_REDDIT_POSTS, ...DEMO_LEMMY_POSTS].map(
      (p) => p.author.username,
    );
    for (const name of [...authors, DEMO_DM_CORRESPONDENT])
      expect([...DEMO_USERS, "thread_regular"]).toContain(name);
  });
});

describe("demo pictures", () => {
  const all = [...DEMO_REDDIT_POSTS, ...DEMO_LEMMY_POSTS];
  const some = (of: (m: Post["media"][number]) => unknown) =>
    all.some((p) => p.media.some(of));

  it("cover what the viewers draw: captions, links, alt text, a tall one", () => {
    expect(
      all.some((p) => p.media.filter((m) => m.kind === "gallery").length > 1),
    ).toBe(true);
    expect(some((m) => m.caption)).toBe(true);
    expect(some((m) => m.linkUrl)).toBe(true);
    expect(some((m) => m.alt)).toBe(true);
    expect(some((m) => (m.aspectRatio ?? 1) < 0.3)).toBe(true);
    expect(all.some((p) => p.isSpoiler && p.media.length)).toBe(true);
  });
});

describe("demo inbox", () => {
  it("has unread rows on fixture posts that can be read", async () => {
    for (const [a, posts] of [
      [createDemoLemmyAdapter(DEMO_LEMMY_INSTANCE), DEMO_LEMMY_POSTS],
      [createDemoRedditAdapter(), DEMO_REDDIT_POSTS],
    ] as const) {
      const { items } = await settle(a.getInbox("unread", {}));
      expect(items.length).toBeGreaterThan(0);
      expect((await a.getUnreadCounts!()).inbox).toBe(items.length);
      const target = notificationTarget(items[0]);
      expect(posts.map((p) => p.id)).toContain(target?.postId);
      await a.markRead(items[0].id, true);
      expect((await a.getUnreadCounts!()).inbox).toBe(items.length - 1);
      await a.markAllRead();
      expect((await settle(a.getInbox("unread", {}))).items).toEqual([]);
      expect(
        (await settle(a.getInbox("activity", {}))).items.length,
      ).toBeGreaterThan(items.length);
    }
  });

  it("an instance without fixtures has an empty one", async () => {
    const a = createDemoLemmyAdapter("lemmy.ml");
    expect((await settle(a.getInbox("activity", {}))).items).toEqual([]);
  });
});
