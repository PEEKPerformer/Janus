import { HnAdapter, hnId } from "..";
import { sourceCan } from "../../../core/capabilities";
import { buildCommentTree, type CommentNode } from "../../../core/comment-tree";
import { isAccountSource } from "../../../core/ids";
import {
  CapabilityError,
  NetworkError,
  NotAuthenticatedError,
  NotFoundError,
  RateLimitError,
} from "../../../core/errors";
import { Vote } from "../../../core/vote";
import type { Comment, Post, User } from "../../../core/model";
import {
  FIREBASE_FRESH,
  FIREBASE_JOB,
  FIREBASE_STORY,
  HIT_ASK,
  HIT_COMMENT,
  HIT_JOB,
  HIT_LINK,
  HIT_SHOW,
  TREE,
} from "../__fixtures__/hnSamples";
import type { AlgoliaHit, FetchJsonInit } from "../api";

type Answer = unknown | ((url: string) => unknown);

/**
 * An adapter over canned answers, by a piece of the address each is for. An
 * Error is thrown; an address nothing matches is a 404.
 */
function setup(answers: Record<string, Answer>) {
  const asked: string[] = [];
  const inits: (FetchJsonInit | undefined)[] = [];
  const hn = new HnAdapter({
    fetchJson: async (url, init) => {
      asked.push(decodeURIComponent(url));
      inits.push(init);
      const key = Object.keys(answers).find((k) =>
        decodeURIComponent(url).includes(k),
      );
      if (!key) throw new NotFoundError();
      const a = answers[key];
      const value = typeof a === "function" ? a(decodeURIComponent(url)) : a;
      if (value instanceof Error) throw value;
      return value;
    },
  });
  return { hn, asked, inits };
}

const page = (hits: AlgoliaHit[], at = 0, of = 1) => ({
  hits,
  page: at,
  nbPages: of,
});
/** Answers a `story_1,story_2…` request with a made-up hit for each. */
const anyStories = (url: string) =>
  page(
    [...url.matchAll(/story_(\d+)/g)]
      .map((m) => ({ ...HIT_LINK, objectID: m[1], title: `Story ${m[1]}` }))
      .reverse(),
  );
const outline = (nodes: CommentNode[]): unknown[] =>
  nodes.map((n) => [n.comment.id.split(":").pop(), ...outline(n.replies)]);
const section = (id: string) => ({ communityId: hnId("community", id) });

describe("HnAdapter: feeds", () => {
  it("fetches a page in two requests and keeps the site's order", async () => {
    const { hn, asked } = setup({
      "topstories.json": [502, 503, 501],
      "/search?": page([HIT_LINK, HIT_ASK, HIT_SHOW]),
    });
    const { items, nextCursor } = await hn.getFeed(section("top"), {});
    expect(items.map((p) => p.id)).toEqual(
      [502, 503, 501].map((n) => hnId("post", n)),
    );
    expect(nextCursor).toBeUndefined();
    expect(asked).toHaveLength(2);
    // "story_1" alone would match 1's comments too.
    expect(asked[1]).toContain(
      "tags=(story,poll),(story_502,story_503,story_501)",
    );
  });

  it("maps a link post: address, no picture, and what the title says", async () => {
    const { hn } = setup({
      "topstories.json": [501],
      "/search?": page([HIT_LINK]),
    });
    const [post] = (await hn.getFeed(section("top"), {})).items;
    expect(post).toMatchObject({
      source: "hn",
      instance: "news.ycombinator.com",
      title: "A lock-free queue, explained slowly [pdf] (2014)",
      author: { username: "ada", handle: "ada" },
      community: { handle: "Hacker News" },
      createdAt: 1_798_490_167_000,
      score: 1426,
      commentCount: 317,
      externalLink: "https://example.com/papers/queue.pdf",
      media: [{ kind: "link", url: "https://example.com/papers/queue.pdf" }],
      body: {},
      ext: { source: "hn", story: "link" },
    });
    expect(post.thumbnail).toBeUndefined();
  });

  it("maps text posts, and says which are asks and shows", async () => {
    const { hn } = setup({
      "askstories.json": [502, 503],
      "/search?": page([HIT_ASK, HIT_SHOW]),
    });
    const [ask, show] = (await hn.getFeed(section("ask"), {})).items;
    expect(ask.body.text).toBe(
      "I've *tried* both.\n\nSee https://example.com/a",
    );
    expect(ask.media).toEqual([]);
    expect(ask.externalLink).toBeUndefined();
    expect(ask.ext).toEqual({ source: "hn", story: "ask" });
    expect(show.ext).toEqual({ source: "hn", story: "show" });
  });

  it("reads singly what the search index hasn't got, like a job ad", async () => {
    const { hn, asked } = setup({
      "topstories.json": [501, 504, 505],
      "/search?": page([HIT_LINK]),
      "/item/504.json": FIREBASE_JOB,
      // Gone between the list and the read.
      "/item/505.json": null,
    });
    const { items } = await hn.getFeed(section("top"), {});
    expect(items.map((p) => p.title)).toEqual([HIT_LINK.title, HIT_JOB.title]);
    expect(items[1]).toMatchObject({
      flair: { text: "Job" },
      scoreHidden: true,
    });
    expect(asked).toHaveLength(4);
  });

  it("asks for job ads as such: they can't be looked up by id", async () => {
    const { hn, asked } = setup({
      "jobstories.json": [504],
      "tags=job": page([HIT_JOB]),
    });
    const { items } = await hn.getFeed(section("jobs"), {});
    expect(items[0].title).toBe(HIT_JOB.title);
    expect(asked).toHaveLength(2);
  });

  it("falls back to the official API when search is down", async () => {
    const { hn } = setup({
      "topstories.json": [501],
      "/search?": new NetworkError("down", 503),
      "/item/501.json": FIREBASE_STORY,
    });
    const { items } = await hn.getFeed(section("top"), {});
    expect(items[0]).toMatchObject({ score: 1430, commentCount: 320 });
  });

  it("fails when neither has anything, and doesn't push on past a 429", async () => {
    const both = setup({
      "topstories.json": [501],
      "/search?": new NetworkError("down", 503),
      "/item/": new NetworkError("down too", 500),
    });
    await expect(both.hn.getFeed(section("top"), {})).rejects.toThrow("down");
    const limited = setup({
      "topstories.json": [501],
      "/search?": new RateLimitError(),
    });
    await expect(limited.hn.getFeed(section("top"), {})).rejects.toThrow(
      RateLimitError,
    );
    expect(limited.asked).toHaveLength(2);
  });

  it("cuts page two from the list page one came from", async () => {
    let list = [1, 2, 3, 4, 5];
    const { hn, asked } = setup({
      "topstories.json": () => list,
      "/search?": anyStories,
    });
    const first = await hn.getFeed(section("top"), { limit: 2 });
    // The front page reshuffled, and something else read it meanwhile.
    list = [5, 4, 3, 2, 1];
    await hn.getFeed(section("top"), { limit: 2 });
    asked.length = 0;
    const second = await hn.getFeed(section("top"), {
      limit: 2,
      cursor: first.nextCursor,
    });
    expect(second.items.map((p) => p.title)).toEqual(["Story 3", "Story 4"]);
    expect(asked.filter((u) => u.includes("topstories"))).toEqual([]);
    const last = await hn.getFeed(section("top"), {
      limit: 2,
      cursor: second.nextCursor,
    });
    expect(last.items.map((p) => p.title)).toEqual(["Story 5"]);
    expect(last.nextCursor).toBeUndefined();
  });

  it("goes on from a cursor kept over a relaunch", async () => {
    const { hn } = setup({
      "topstories.json": [1, 2, 3, 4],
      "/search?": anyStories,
    });
    const { items } = await hn.getFeed(section("top"), {
      limit: 2,
      cursor: "top-7:2",
    });
    expect(items.map((p) => p.title)).toEqual(["Story 3", "Story 4"]);
  });

  it("joins a merged feed under the sort closest to its own", async () => {
    const { hn, asked } = setup({
      "stories.json": [501],
      "/search?": page([HIT_LINK]),
    });
    for (const sort of ["hot", "new", "top", "controversial"])
      await hn.getFeed({ listingType: "front", sort }, {});
    expect(
      asked.flatMap((u) => /(\w+)stories\.json/.exec(u)?.[1] ?? []),
    ).toEqual(["top", "new", "best", "top"]);
    asked.length = 0;
    // "Top · Week" is a question the site has no list for; its search has.
    await hn.getFeed(
      { listingType: "front", sort: "top", timeWindow: "week" },
      {},
    );
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatch(
      /\/search\?tags=story&numericFilters=created_at_i>\d+/,
    );
  });

  it("doesn't hold up a merged feed for long", async () => {
    jest.useFakeTimers();
    try {
      const hn = new HnAdapter({ fetchJson: () => new Promise(() => {}) });
      const feed = hn.getFeed({ listingType: "front" }, {});
      const failed = expect(feed).rejects.toThrow("too long");
      await jest.advanceTimersByTimeAsync(6000);
      await failed;
    } finally {
      jest.useRealTimers();
    }
  });

  it("refuses a list the site doesn't have", async () => {
    const { hn } = setup({});
    await expect(hn.getFeed(section("cats"), {})).rejects.toThrow(
      NotFoundError,
    );
  });
});

describe("HnAdapter: threads", () => {
  const post = hnId("post", 501);

  it("reads a thread whole, its top level in the site's order", async () => {
    const { hn, asked } = setup({
      "/items/501": TREE,
      "/item/501.json": { ...FIREBASE_STORY, kids: [608, 601, 602, 603] },
    });
    const { items, nextCursor } = await hn.getComments(post, {});
    expect(outline(buildCommentTree(items))).toEqual([
      ["608"],
      ["601", ["604", ["607"]], ["606"]],
      // Deleted but answered; 603 was deleted with nothing under it.
      ["602", ["605"]],
    ]);
    expect(nextCursor).toBeUndefined();
    expect(asked).toHaveLength(2);
    const by = (n: number) => items.find((c) => c.id === hnId("comment", n))!;
    expect(by(601)).toMatchObject({ depth: 0, childCount: 3, isOP: false });
    expect(by(601).parentId).toBeUndefined();
    expect(by(607)).toMatchObject({ depth: 2, parentId: hnId("comment", 604) });
    expect(by(604).isOP).toBe(true);
    // Nobody but its author sees a comment's points.
    expect(by(601).scoreHidden).toBe(true);
    expect(by(602)).toMatchObject({
      author: { username: "[deleted]" },
      body: { text: "[deleted]" },
    });
  });

  it("adds what was posted since the search index last looked", async () => {
    const { hn, asked } = setup({
      "/items/501": TREE,
      "/item/501.json": FIREBASE_STORY,
      "/item/609.json": FIREBASE_FRESH,
    });
    const { items } = await hn.getComments(post, {});
    expect(
      outline(buildCommentTree(items)).map((n) => (n as string[])[0]),
    ).toEqual(["608", "601", "609", "602"]);
    // 603 is older than what's indexed: deleted, not delayed, so not asked for.
    expect(asked.some((u) => u.includes("/item/603"))).toBe(false);
  });

  it("sorts by age at every level when asked", async () => {
    const { hn } = setup({
      "/items/501": TREE,
      "/item/501.json": { ...FIREBASE_STORY, kids: [608, 601, 602] },
    });
    const get = async (sort: string) =>
      outline(buildCommentTree((await hn.getComments(post, { sort })).items));
    expect(await get("new")).toEqual([
      ["608"],
      ["602", ["605"]],
      ["601", ["606"], ["604", ["607"]]],
    ]);
    expect(await get("old")).toEqual([
      ["601", ["604", ["607"]], ["606"]],
      ["602", ["605"]],
      ["608"],
    ]);
  });

  it("still shows the thread when the ranking can't be read", async () => {
    const { hn } = setup({
      "/items/501": TREE,
      "/item/501.json": new NetworkError("down"),
    });
    const { items } = await hn.getComments(post, {});
    expect(items[0].id).toBe(hnId("comment", 601));
  });

  it("reads a thread too new for the index one comment at a time", async () => {
    const item = (id: number, parent: number, kids?: number[]) => ({
      id,
      type: "comment",
      by: "ken",
      text: `c${id}`,
      time: id,
      parent,
      kids,
    });
    const { hn, asked } = setup({
      "/item/501.json": { ...FIREBASE_STORY, kids: [11, 12] },
      "/item/11.json": item(11, 501, [13]),
      "/item/12.json": { id: 12, type: "comment", deleted: true, parent: 501 },
      "/item/13.json": item(13, 11),
    });
    const { items } = await hn.getComments(post, {});
    expect(outline(buildCommentTree(items))).toEqual([["11", ["13"]]]);
    expect(asked).toHaveLength(5);
  });

  it("leaves the rest of a long one behind a row that loads it", async () => {
    const kids = Array.from({ length: 34 }, (_, i) => i + 700);
    const { hn, asked } = setup({
      "/items/7": (url: string) => {
        const id = Number(/items\/(\d+)/.exec(url)![1]);
        return { ...TREE.children![0], id, parent_id: 501, children: [] };
      },
      "/items/501": new NetworkError("down", 500),
      "/item/501.json": { ...FIREBASE_STORY, kids },
      "/item/7": (url: string) => ({
        ...FIREBASE_FRESH,
        id: Number(/item\/(\d+)/.exec(url)![1]),
      }),
    });
    const { items } = await hn.getComments(post, {});
    expect(items).toHaveLength(30);
    const more = items[29].continuation!;
    expect(more).toEqual({ kind: "hn", ids: [730, 731, 732, 733], depth: 0 });
    asked.length = 0;
    const next = await hn.loadMoreComments(post, more);
    expect(next.map((c) => c.id)).toEqual(
      [730, 731, 732, 733].map((n) => hnId("comment", n)),
    );
    expect(next[0].parentId).toBeUndefined();
    expect(asked).toHaveLength(4);
  });

  it("reads one comment where it was said, with its replies", async () => {
    const at = (id: number, parent: number) => ({
      ...FIREBASE_FRESH,
      id,
      parent,
    });
    const [first] = TREE.children!;
    const { hn } = setup({
      "/items/604": first.children![0],
      "/item/604.json": at(604, 601),
      "/item/601.json": at(601, 501),
      "/item/609.json": { ...at(609, 501), deleted: true, text: undefined },
    });
    const read = (n: number) =>
      hn.getComments(post, { parentId: hnId("comment", n) });
    const { items } = await read(604);
    expect(outline(buildCommentTree(items))).toEqual([
      ["601", ["604", ["607"]]],
    ]);
    expect(items.map((c) => c.depth)).toEqual([0, 1, 2]);
    await expect(read(609)).rejects.toThrow(NotFoundError);
  });

  it("says so when the post is gone, and when nothing answers", async () => {
    const gone = setup({ "/item/501.json": null });
    await expect(gone.hn.getComments(post, {})).rejects.toThrow(NotFoundError);
    await expect(gone.hn.getPost(post)).rejects.toThrow(NotFoundError);
    const down = setup({
      "/items/501": new NetworkError("Couldn't reach Hacker News."),
      "/item/501.json": new NetworkError("Couldn't reach Hacker News."),
    });
    await expect(down.hn.getComments(post, {})).rejects.toThrow(NetworkError);
  });

  it("opens a post by id from either API", async () => {
    const official = setup({ "/item/501.json": FIREBASE_STORY });
    expect((await official.hn.getPost(post)).commentCount).toBe(320);
    const search = setup({
      "/item/501.json": new NetworkError("down"),
      "/search?": page([HIT_LINK]),
    });
    expect((await search.hn.getPost(post)).commentCount).toBe(317);
  });
});

describe("HnAdapter: people, search and links", () => {
  it("shows a profile: one karma, and the about text", async () => {
    const { hn } = setup({
      "/user/ada.json": {
        id: "ada",
        created: 1_160_418_092,
        karma: 157_316,
        about: "Engines.<p>https:&#x2F;&#x2F;example.com",
      },
      "/user/nobody.json": null,
    });
    expect(await hn.getUser(hnId("user", "ada"))).toMatchObject({
      username: "ada",
      postScore: 157_316,
      createdAt: 1_160_418_092_000,
      bio: { text: "Engines.\n\nhttps://example.com" },
    });
    await expect(hn.getUser(hnId("user", "nobody"))).rejects.toThrow(
      NotFoundError,
    );
  });

  it("pages through what someone wrote, newest first", async () => {
    const { hn, asked } = setup({
      "search_by_date?": page([HIT_LINK, HIT_COMMENT], 0, 3),
    });
    const ada = hnId("user", "ada");
    const res = await hn.getUserContent(ada, "overview", {});
    expect(res.nextCursor).toBe(1);
    const comment = res.items[1] as Comment;
    expect(comment).toMatchObject({
      id: hnId("comment", 610),
      postId: hnId("post", 501),
      parentId: hnId("comment", 605),
      body: { text: "It's the *second* fence that matters." },
      context: {
        postTitle: "A lock-free queue, explained slowly",
        community: { handle: "Hacker News" },
      },
    });
    await hn.getUserContent(ada, "comments", { cursor: 1 });
    expect(asked[0]).toContain("tags=(story,poll,comment),author_ada");
    expect(asked[1]).toContain("tags=comment,author_ada");
    expect(asked[1]).toContain("page=1");
    expect((await hn.getUserContent(ada, "saved", {})).items).toEqual([]);
    expect(asked).toHaveLength(2);
  });

  it("searches posts and comments, by relevance or date", async () => {
    const { hn, asked } = setup({ "/search": page([HIT_LINK]) });
    const found = await hn.search("queue", "posts", {});
    expect((found.items[0] as Post).title).toBe(HIT_LINK.title);
    await hn.search("queue", "comments", { sort: "new" });
    await hn.search("queue", "posts", section("ask"));
    expect(asked[0]).toContain("/search?tags=(story,poll)&query=queue");
    expect(asked[1]).toContain("/search_by_date?tags=comment&query=queue");
    expect(asked[2]).toContain("tags=ask_hn");
  });

  it("finds its own sections, and a person by their exact name", async () => {
    const { hn, asked } = setup({
      "/user/Ada.json": { id: "Ada", created: 1, karma: 2 },
      "/user/": null,
    });
    const names = async (q: string) =>
      (await hn.searchCommunities(q)).items.map((c) => c.handle);
    expect(await names("hacker")).toHaveLength(6);
    expect(await names("ask")).toEqual(["Ask HN"]);
    expect(await names("cooking")).toEqual([]);
    const { items } = await hn.search("Ada", "users", {});
    expect((items as User[]).map((u) => u.username)).toEqual(["Ada"]);
    expect((await hn.search("zz", "users", {})).items).toEqual([]);
    asked.length = 0;
    expect((await hn.search("two words", "users", {})).items).toEqual([]);
    expect(asked).toEqual([]);
  });

  it("resolves links, looking up which post a comment is on", async () => {
    const { hn } = setup({
      "/item/501.json": FIREBASE_STORY,
      "/item/607.json": { id: 607, type: "comment", text: "x", parent: 604 },
      "/items/607": { id: 607, type: "comment", story_id: 501 },
      "/item/604.json": { id: 604, type: "comment", text: "x", parent: 501 },
      // 609 isn't indexed, so its parents are climbed instead.
      "/item/609.json": { ...FIREBASE_FRESH, parent: 604 },
    });
    const at = (path: string) =>
      hn.resolveRemoteUrl(`https://news.ycombinator.com/${path}`);
    expect(await at("item?id=501")).toEqual({
      kind: "post",
      id: hnId("post", 501),
    });
    for (const id of [607, 609])
      expect(await at(`item?id=${id}`)).toEqual({
        kind: "comment",
        id: hnId("comment", id),
        postId: hnId("post", 501),
      });
    expect(await at("item?id=501#607")).toMatchObject({ kind: "comment" });
    expect(await at("user?id=ada")).toMatchObject({ kind: "user" });
    expect(await at("show")).toEqual({
      kind: "community",
      id: hnId("community", "show"),
    });
    await expect(at("login")).rejects.toThrow(NotFoundError);
  });

  it("looks a link up by its address alone", async () => {
    const { hn, asked } = setup({ "/search?": page([HIT_LINK]) });
    const posts = await hn.findByUrl("example.com/papers/queue.pdf");
    expect(posts).toHaveLength(1);
    expect(asked[0]).toContain("restrictSearchableAttributes=url");
    expect(asked[0]).toContain("query=example.com/papers/queue.pdf&");
    // Stories nobody answered would crowd out the one that was discussed.
    expect(asked[0]).toContain("numericFilters=num_comments>0");
    expect(asked[0]).toContain("hitsPerPage=50");
  });
});

describe("HnAdapter: what there is no account for", () => {
  it("starts as a guest, and says what it can't do for anyone", async () => {
    const { hn, asked } = setup({});
    expect(hn.account.isGuest).toBe(true);
    for (const action of ["account", "post", "edit"] as const)
      expect(sourceCan(hn.capabilities, action)).toBe(false);
    for (const action of ["vote", "comment"] as const)
      expect(sourceCan(hn.capabilities, action)).toBe(true);
    expect(isAccountSource(hn.source)).toBe(false);
    const post = hnId("post", 1);
    await expect(hn.vote(post, Vote.Up)).rejects.toThrow(NotAuthenticatedError);
    await expect(hn.vote(post, Vote.Down)).rejects.toThrow(CapabilityError);
    await expect(
      hn.submitComment({ parentId: post, postId: post, markdown: "hi" }),
    ).rejects.toThrow(NotAuthenticatedError);
    await expect(hn.save()).rejects.toThrow(CapabilityError);
    // Asked by code that asks everyone: nothing, rather than an error.
    expect(await hn.getUnreadCount()).toBe(0);
    expect((await hn.getInbox()).items).toEqual([]);
    expect(await hn.getSubscriptions()).toEqual([]);
    expect(asked).toEqual([]);
  });

  it("passes a background caller's priority on to every request", async () => {
    const { hn, inits } = setup({
      "topstories.json": [501],
      "/search?": page([HIT_LINK]),
    });
    await hn.withPriority("background").getFeed(section("top"), {});
    expect(inits.map((i) => i?.priority)).toEqual(["background", "background"]);
    await hn.getFeed(section("top"), {});
    expect(inits[2]?.priority).toBeUndefined();
  });
});
