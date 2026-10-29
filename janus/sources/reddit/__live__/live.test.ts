/**
 * LIVE checks of the Reddit web-page readers against reddit.com itself,
 * signed out. Skipped unless REDDIT_LIVE=1 (they hit the network):
 *
 *   REDDIT_LIVE=1 npx jest janus/sources/reddit/__live__
 *
 * A signed-out guest gets 403 on every .json, so each read below goes
 * through the real fallback path: the route table, the JS-check answer,
 * the partials, the parsers. ~25 polite requests.
 *
 * "gql route" reads the same through Reddit's app API alone (~25 requests,
 * the token mint included):
 *
 *   REDDIT_LIVE=1 npx jest janus/sources/reddit/__live__/live.test.ts -t "gql route"
 */
import type { JanusId } from "../../../core/ids";
import { RedditAdapter } from "../reddit-adapter";
import { rid } from "../mappers/shared";
import {
  RedditTransport,
  type HttpRequest,
  type HttpResponse,
} from "../transport";
import { safariUserAgent } from "../userAgent";
import { __resetRoutesForTests, setRouteOverrides } from "../routes";

const live = process.env.REDDIT_LIVE === "1" ? describe : describe.skip;

/**
 * Node fetch with a cookie jar (Reddit's JS check sets cookies), 1.5 s
 * between requests. Every URL asked goes into `urls`. After a 429 nothing
 * more is sent: the rest of the run fails rather than push on.
 */
function jarFetch(
  jar = new Map<string, string>(),
  urls: string[] = [],
  limited = { hit: false },
) {
  return async (url: string, req: HttpRequest): Promise<HttpResponse> => {
    if (limited.hit) throw new Error("Stopped: Reddit answered 429.");
    urls.push(url);
    const headers: Record<string, string> = { ...req.headers };
    if (jar.size)
      headers.Cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
    await new Promise((r) => setTimeout(r, 1500));
    const res = await fetch(url, {
      method: req.method,
      headers,
      body: req.body ?? undefined,
    });
    for (const c of (res.headers as any).getSetCookie?.() ?? []) {
      const [kv] = c.split(";");
      const i = kv.indexOf("=");
      jar.set(kv.slice(0, i), kv.slice(i + 1));
    }
    if (res.status === 429) {
      limited.hit = true;
      console.log("429 from", url, "- stopping the live run");
    }
    const text = await res.text();
    return {
      ok: res.ok,
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
      url: res.url,
      text: async () => text,
      json: async () => JSON.parse(text),
    };
  };
}

live("Reddit web pages, live (signed out)", () => {
  jest.setTimeout(180_000);
  let adapter: RedditAdapter;
  beforeAll(() => {
    __resetRoutesForTests();
    const transport = new RedditTransport({
      fetchImpl: jarFetch(),
      userAgent: safariUserAgent("26.0"),
    });
    adapter = new RedditAdapter({ transport });
  });

  it("a community feed, then its next page", async () => {
    const page = await adapter.getFeed(
      { communityId: rid("community", "pics") as JanusId, sort: "hot" },
      {},
    );
    console.log(
      "r/pics",
      page.items.length,
      String(page.nextCursor).slice(0, 40),
    );
    expect(page.items.length).toBeGreaterThan(10);
    expect(page.items[0].title).toBeTruthy();
    const next = await adapter.getFeed(
      { communityId: rid("community", "pics") as JanusId, sort: "hot" },
      { cursor: page.nextCursor },
    );
    expect(next.items.length).toBeGreaterThan(5);
    expect(next.items[0].id).not.toBe(page.items[0].id);
  });

  it("home / popular through the full page and Reddit's JS check", async () => {
    const page = await adapter.getFeed({ listingType: "home" }, {});
    console.log(
      "home",
      page.items.length,
      String(page.nextCursor).slice(0, 60),
    );
    expect(page.items.length).toBeGreaterThan(0);
  });

  it("a thread: post, comments, more replies", async () => {
    const feed = await adapter.getFeed(
      { communityId: rid("community", "AskReddit") as JanusId, sort: "hot" },
      {},
    );
    const post = feed.items.find((p) => p.commentCount > 200)!;
    const full = await adapter.getPost(post.id);
    expect(full.title).toBe(post.title);
    const comments = await adapter.getComments(post.id, {});
    console.log("thread", post.title, comments.items.length);
    expect(comments.items.length).toBeGreaterThan(20);
    const withMore = comments.items.find(
      (c) => c.loadMore?.kind === "reddit-page",
    );
    if (withMore) {
      const more = await adapter.loadMoreComments(post.id, withMore.loadMore!);
      console.log("more replies", more.length);
      expect(more.length).toBeGreaterThan(0);
    }
  });

  it("search", async () => {
    const page = await adapter.search("killshot 2", "posts", {});
    console.log(
      "search",
      page.items.length,
      String(page.nextCursor).slice(0, 20),
    );
    expect(page.items.length).toBeGreaterThan(0);
  });

  it("a profile's posts and comments", async () => {
    const user = rid("user", "spez") as JanusId;
    const overview = await adapter.getUserContent(user, "overview", {});
    const comments = await adapter.getUserContent(user, "comments", {});
    console.log("spez", overview.items.length, comments.items.length);
    expect(overview.items.length).toBeGreaterThan(0);
    expect(comments.items.length).toBeGreaterThan(0);
  });
});

/**
 * The app API alone, signed out, through the real adapter: guestOps make
 * gql the only route for every read below, so nothing falls back quietly.
 * ~20 requests, the token mint included.
 */
live("gql route, live (signed out)", () => {
  jest.setTimeout(240_000);
  const jar = new Map<string, string>();
  const urls: string[] = [];
  const limited = { hit: false };
  let adapter: RedditAdapter;
  const pics = rid("community", "pics") as JanusId;
  const POST_ID = /^reddit:www\.reddit\.com:post:t3_/;

  beforeAll(() => {
    __resetRoutesForTests();
    setRouteOverrides({
      version: 1,
      guestOps: {
        listing: ["gql"],
        comments: ["gql"],
        search: ["gql"],
        user: ["gql"],
        community: ["gql"],
        subreddits: ["gql"],
      },
    });
    const transport = new RedditTransport({
      fetchImpl: jarFetch(jar, urls, limited),
      userAgent: safariUserAgent("26.0"),
    });
    adapter = new RedditAdapter({
      transport,
      webCookie: async (name) => jar.get(name),
      gql: {
        clearWebCookie: async (name) => {
          jar.delete(name);
        },
      },
    });
  });

  afterAll(() => {
    const json = urls.filter((u) => /\.json(\?|$)/.test(u));
    console.log(
      `gql live: ${urls.length} requests, ${json.length} .json`,
      urls.map((u) => u.replace(/\?.*$/, "")).join("\n"),
    );
    __resetRoutesForTests();
  });

  afterEach(() => {
    expect(limited.hit).toBe(false);
    expect(urls.filter((u) => /\.json(\?|$)/.test(u))).toEqual([]);
  });

  it("r/pics hot, then its next page by a neutral cursor", async () => {
    const page = await adapter.getFeed({ communityId: pics, sort: "hot" }, {});
    console.log("r/pics", page.items.length, page.nextCursor);
    expect(page.items.length).toBeGreaterThan(5);
    expect(page.nextCursor).toMatch(/^t3_/);
    for (const p of page.items) {
      expect(p.id).toMatch(POST_ID);
      expect(p.permalinkRoute).toBeTruthy();
      expect(p.community.handle).toMatch(/^r\//);
    }
    expect(page.items.some((p) => p.media.length > 0)).toBe(true);
    const next = await adapter.getFeed(
      { communityId: pics, sort: "hot" },
      { cursor: page.nextCursor },
    );
    console.log("r/pics page 2", next.items.length);
    expect(next.items.length).toBeGreaterThan(0);
    const first = new Set(page.items.map((p) => p.id));
    expect(next.items.some((p) => !first.has(p.id))).toBe(true);
    expect(adapter.gqlStatus()?.tokenKind).toBe("guest");
  });

  it("home, as a guest", async () => {
    const page = await adapter.getFeed({ listingType: "home" }, {});
    console.log("home", page.items.length);
    expect(page.items.length).toBeGreaterThan(0);
    expect(page.items[0].id).toMatch(POST_ID);
  });

  it("an AskReddit thread: the post, its comments, one load-more", async () => {
    const feed = await adapter.getFeed(
      { communityId: rid("community", "AskReddit") as JanusId, sort: "hot" },
      {},
    );
    const post = feed.items.find((p) => p.commentCount > 200)!;
    expect(post).toBeTruthy();
    const full = await adapter.getPost(post.id);
    expect(full.title).toBe(post.title);
    const comments = await adapter.getComments(post.id, {});
    const depth = Math.max(...comments.items.map((c) => c.depth));
    console.log("thread", comments.items.length, "comments, depth", depth);
    expect(comments.items.length).toBeGreaterThan(20);
    // Replies come inline. How deep depends on the thread: Reddit spreads
    // the page's 200 comments over many roots on a busy one, and stubs the
    // rest (seen: depth 1 on a 1,100-comment thread, 2 on others).
    expect(depth).toBeGreaterThanOrEqual(1);
    const withMore = comments.items.find(
      (c) => c.loadMore?.kind === "reddit-gql",
    );
    expect(withMore).toBeTruthy();
    console.log("load-more", withMore?.loadMore?.kind ?? "none");
    if (withMore) {
      const more = await adapter.loadMoreComments(post.id, withMore.loadMore!);
      console.log("more replies", more.length);
      expect(more.length).toBeGreaterThan(0);
    }
  });

  it("search, page 1 and page 2 by its g: cursor", async () => {
    const page = await adapter.search("killshot 2", "posts", {});
    console.log("search", page.items.length, page.nextCursor);
    expect(page.items.length).toBeGreaterThan(0);
    expect(page.nextCursor).toMatch(/^g:/);
    const next = await adapter.search("killshot 2", "posts", {
      cursor: page.nextCursor,
    });
    console.log("search page 2", next.items.length);
    expect(next.items.length).toBeGreaterThan(0);
  });

  it("r/pics and its rules", async () => {
    const community = await adapter.getCommunity(pics);
    const rules = await adapter.getCommunityRules(pics);
    console.log("community", community.handle, rules.length, "rules");
    expect(community.handle).toBe("r/pics");
    expect(rules.length).toBeGreaterThan(0);
  });

  it("u/spez, its posts and its comments", async () => {
    const id = rid("user", "spez") as JanusId;
    const user = await adapter.getUser(id);
    const posts = await adapter.getUserContent(id, "posts", {});
    const comments = await adapter.getUserContent(id, "comments", {});
    console.log("spez", user.handle, posts.items.length, comments.items.length);
    expect(user.handle).toBe("u/spez");
    expect(posts.items.length).toBeGreaterThan(0);
    expect(comments.items.length).toBeGreaterThan(0);
  });

  it("trending communities", async () => {
    const trending = await adapter.getTrendingCommunities();
    console.log("trending", trending.length);
    expect(trending.length).toBeGreaterThan(0);
    expect(trending[0].handle).toMatch(/^r\//);
    expect(adapter.gqlStatus()?.tokenKind).toBe("guest");
  });
});
