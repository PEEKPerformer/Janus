/**
 * LIVE checks of the Reddit web-page readers against reddit.com itself,
 * signed out. Skipped unless REDDIT_LIVE=1 (they hit the network):
 *
 *   REDDIT_LIVE=1 npx jest janus/sources/reddit/__live__
 *
 * A signed-out guest gets 403 on every .json, so each read below goes
 * through the real fallback path: the route table, the JS-check answer,
 * the partials, the parsers. ~25 polite requests.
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
import { __resetRoutesForTests } from "../routes";

const live = process.env.REDDIT_LIVE === "1" ? describe : describe.skip;

/** Node fetch with a cookie jar (Reddit's JS check sets cookies). */
function jarFetch() {
  const jar = new Map<string, string>();
  return async (url: string, req: HttpRequest): Promise<HttpResponse> => {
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
