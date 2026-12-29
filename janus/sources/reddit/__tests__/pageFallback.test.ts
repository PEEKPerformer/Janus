import { readFileSync } from "fs";
import { join } from "path";

import type { JanusId } from "../../../core/ids";
import { buildCommentTree, flattenVisible } from "../../../core/comment-tree";
import type { Comment } from "../../../core/model";
import {
  ForbiddenError,
  NotFoundError,
  RateLimitError,
} from "../../../core/errors";
import { RedditAdapter } from "../reddit-adapter";
import { parseCommentsPartial } from "../shredditPage";
import { postCommentsFixture } from "../__fixtures__/redditSamples";
import {
  __resetRoutesForTests,
  clearRouteHealth,
  pagesFirst,
  readPreference,
  setPagesFirst,
  setReadPreference,
  setRouteOverrides,
} from "../routes";
import { REDDIT_INSTANCE, rid } from "../mappers/shared";
import type { AccountRef } from "../../../core/adapter";
import type { RedditTransport } from "../transport";

const fixture = (name: string) =>
  readFileSync(join(__dirname, "../__fixtures__", name), "utf8");
const listingHtml = fixture("shredditListing.html");
const commentsHtml = fixture("shredditComments.html");

/**
 * Signed in, the JSON hosts come first and the web pages last, which is
 * what most of these tests walk through. Signed out the app API and the
 * web pages lead (see "signed out" below).
 */
const ME: AccountRef = {
  id: rid("user", "me"),
  source: "reddit",
  instance: REDDIT_INSTANCE,
  username: "me",
  isGuest: false,
};

function adapterWith(
  respond: (url: string) => unknown,
  opts: { guest?: boolean } = {},
) {
  const urls: string[] = [];
  const transport = {
    request: async (url: string) => {
      urls.push(url);
      const r = respond(url);
      if (r instanceof Error) throw r;
      return r;
    },
  } as unknown as RedditTransport;
  const account = opts.guest ? undefined : ME;
  return { adapter: new RedditAdapter({ transport, account }), urls };
}

const jsonBlocked = (page: string) => (u: string) =>
  u.includes(".json") ? new ForbiddenError() : page;

beforeEach(() => __resetRoutesForTests());

describe("community feeds: Reddit's feed page when every JSON host refuses", () => {
  const pics = rid("community", "pics") as JanusId;

  it("falls back to the feed page and pages on it", async () => {
    const { adapter, urls } = adapterWith(jsonBlocked(listingHtml));
    const page = await adapter.getFeed(
      { communityId: pics, sort: "top", timeWindow: "week" },
      { limit: 25 },
    );
    expect(urls.slice(0, 3).map((u) => new URL(u).host)).toEqual([
      "oauth.reddit.com",
      "www.reddit.com",
      "old.reddit.com",
    ]);
    expect(urls[3]).toBe(
      "https://www.reddit.com/svc/shreddit/community-more-posts/top/?name=pics&t=WEEK",
    );
    expect(page.items.length).toBeGreaterThan(3);
    expect(page.nextCursor).toMatch(/^p:/);

    await adapter.getFeed(
      { communityId: pics, sort: "top", timeWindow: "week" },
      { cursor: page.nextCursor },
    );
    expect(urls[4]).toContain("/svc/shreddit/community-more-posts/top/");
    expect(urls[4]).toContain("after=");
  });

  it("home and r/all read their own web page, not a community feed page", async () => {
    for (const [query, path] of [
      [{ listingType: "home", sort: "hot" }, "/hot/"],
      [
        {
          communityId: rid("community", "all") as JanusId,
          sort: "top",
          timeWindow: "day",
        },
        "/r/all/top/?t=day",
      ],
    ] as const) {
      const { adapter, urls } = adapterWith(jsonBlocked(listingHtml));
      await adapter.getFeed(query, {});
      const web = urls.filter((u) => !u.includes(".json"));
      expect(web).toEqual([`https://www.reddit.com${path}`]);
    }
  });

  it("a rate limit or a missing community never reaches the feed page", async () => {
    for (const err of [new RateLimitError(5), new NotFoundError()]) {
      const { adapter, urls } = adapterWith(() => err);
      await expect(adapter.getFeed({ communityId: pics }, {})).rejects.toBe(
        err,
      );
      expect(urls).toHaveLength(1);
    }
  });

  it("a remote route file can take the page route away", async () => {
    setRouteOverrides({ version: 1, ops: { listing: ["www"] } });
    const { adapter, urls } = adapterWith(jsonBlocked(listingHtml));
    await expect(
      adapter.getFeed({ communityId: pics }, {}),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(urls).toHaveLength(1);
  });

  it("a feed JSON stops serving mid-scroll starts over on the feed page", async () => {
    const { adapter, urls } = adapterWith(jsonBlocked(listingHtml));
    const page = await adapter.getFeed(
      { communityId: pics },
      { cursor: "t3_seen" },
    );
    expect(urls.slice(0, 3).every((u) => u.includes("after=t3_seen"))).toBe(
      true,
    );
    expect(urls[3]).toBe(
      "https://www.reddit.com/svc/shreddit/community-more-posts/hot/?name=pics",
    );
    expect(page.nextCursor).toMatch(/^p:/);
  });

  it("the page route keeps its cooldowns: three blocked pages and it rests", async () => {
    const { adapter, urls } = adapterWith((u) =>
      u.includes(".json")
        ? new ForbiddenError()
        : "<html>You've been blocked by network security.</html>",
    );
    for (let i = 0; i < 3; i++)
      await expect(
        adapter.getFeed({ communityId: pics }, {}),
      ).rejects.toBeInstanceOf(ForbiddenError);
    urls.length = 0;
    await expect(
      adapter.getFeed({ communityId: pics }, {}),
    ).rejects.toBeInstanceOf(ForbiddenError);
    // Every JSON host is cooling too: one probe of the first, no page.
    expect(urls).toEqual([
      "https://oauth.reddit.com/r/pics/hot.json?raw_json=1&limit=25&sr_detail=true",
    ]);
  });
});

describe("signed out: the web pages before the JSON hosts", () => {
  const pics = rid("community", "pics") as JanusId;

  it("a guest's feed reads the feed page first, and asks no JSON", async () => {
    // The app API leads a guest's order; without it (no deps.gql) the feed
    // page does, and the JSON hosts that refuse guests are never asked.
    const { adapter, urls } = adapterWith(jsonBlocked(listingHtml), {
      guest: true,
    });
    const page = await adapter.getFeed({ communityId: pics }, {});
    expect(urls).toEqual([
      "https://www.reddit.com/svc/shreddit/community-more-posts/hot/?name=pics",
    ]);
    expect(page.items.length).toBeGreaterThan(3);
  });
});

describe("with 'Web pages' first, a page that parses to nothing hands over", () => {
  // Reddit changing its markup reads as an empty page. That is a route
  // block (ParseError), not "not found" or an empty list, so the next
  // route still answers.
  beforeEach(() => setReadPreference("page"));
  const blank = `<html>${"x".repeat(60_000)}</html>`;

  it("a feed page with no posts", async () => {
    const { adapter, urls } = adapterWith((u) =>
      u.includes(".json") ? { data: { children: [], after: null } } : blank,
    );
    await adapter.getFeed({ communityId: rid("community", "pics") }, {});
    expect(urls[0]).toContain("/svc/shreddit/community-more-posts/");
    expect(urls[1]).toBe(
      "https://oauth.reddit.com/r/pics/hot.json?raw_json=1&limit=25&sr_detail=true",
    );
  });

  it("a profile page with no posts or comments", async () => {
    const { adapter, urls } = adapterWith((u) =>
      u.includes(".json") ? { data: { children: [], after: null } } : blank,
    );
    await adapter.getUserContent(rid("user", "spez"), "comments", {});
    expect(urls.filter((u) => u.includes(".json"))).toHaveLength(1);
  });

  it("a post page with no post", async () => {
    const { adapter, urls } = adapterWith((u) =>
      u.includes(".json") ? postCommentsFixture : blank,
    );
    const post = await adapter.getPost(rid("post", "t3_abc100") as JanusId);
    expect(post.title).toBeTruthy();
    expect(urls[0]).toBe("https://www.reddit.com/comments/abc100/");
    expect(urls[1]).toMatch(/\/comments\/abc100\.json/);
  });

  it("a thread page with no comments, for a post that has some", async () => {
    const { adapter, urls } = adapterWith((u) =>
      u.includes("community-more-posts")
        ? listingHtml
        : u.includes(".json")
          ? postCommentsFixture
          : blank,
    );
    const feed = await adapter.getFeed(
      { communityId: rid("community", "tifu") as JanusId },
      {},
    );
    const post = feed.items.find((p) => p.commentCount > 0)!;
    const before = urls.length;
    const comments = await adapter.getComments(post.id, {});
    expect(comments.items.length).toBeGreaterThan(0);
    const asked = urls.slice(before);
    expect(asked[0]).toContain("/svc/shreddit/comments/");
    expect(asked[1]).toMatch(/\.json/);
  });

  it("a thread page with no comments is just empty when nothing says otherwise", async () => {
    const { adapter, urls } = adapterWith((u) =>
      u.includes(".json") ? new ForbiddenError() : blank,
    );
    // A post no feed has shown: its comment count is unknown.
    expect(
      await adapter.getComments(rid("post", "t3_quiet") as JanusId, {}),
    ).toEqual({ items: [] });
    expect(urls).toEqual([
      "https://www.reddit.com/svc/shreddit/comments/r/all/t3_quiet",
    ]);
  });

  it("a later page that's empty is the end of the list, not a block", async () => {
    const { adapter, urls } = adapterWith((u) =>
      u.includes(".json") ? new ForbiddenError() : blank,
    );
    const page = await adapter.getFeed(
      { listingType: "home" },
      { cursor: "w:/svc/shreddit/feeds/home-feed?after=x" },
    );
    expect(page).toEqual({ items: [], nextCursor: undefined });
    expect(urls).toEqual([
      "https://www.reddit.com/svc/shreddit/feeds/home-feed?after=x",
    ]);
  });
});

describe("threads: Reddit's thread page when every JSON host refuses", () => {
  it("uses the subreddit it learned from the feed", async () => {
    const { adapter, urls } = adapterWith((u) =>
      u.includes("/comments/") && u.includes(".json")
        ? new ForbiddenError()
        : u.includes("community-more-posts")
          ? listingHtml
          : u.includes("/svc/shreddit/comments/")
            ? commentsHtml
            : new ForbiddenError(),
    );
    const feed = await adapter.getFeed(
      { communityId: rid("community", "tifu") as JanusId },
      {},
    );
    const post = feed.items[0];
    const comments = await adapter.getComments(post.id, { sort: "new" });
    const pageUrl = urls.find((u) => u.includes("/svc/shreddit/comments/"))!;
    expect(pageUrl).toContain(
      `/svc/shreddit/comments/r/${post.community.name}/t3_`,
    );
    expect(pageUrl).toContain("sort=NEW");
    expect(comments.items.length).toBeGreaterThan(0);
  });

  it("without the subreddit, the JSON error stands", async () => {
    const { adapter } = adapterWith(() => new ForbiddenError());
    await expect(
      adapter.getComments(rid("post", "t3_abc") as JanusId, {}),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("everything else: the reddit.com page at the same path as the JSON", () => {
  const challenge = fixture("jsChallenge.html");

  it("home answers Reddit's JS check, reads the page, then pages by partial", async () => {
    let checked = false;
    const { adapter, urls } = adapterWith((u) => {
      if (u.includes(".json")) return new ForbiddenError();
      if (u.includes("js_challenge=1")) {
        checked = true;
        return listingHtml;
      }
      if (u.includes("/svc/shreddit/")) return listingHtml;
      return checked ? listingHtml : challenge;
    });
    const page = await adapter.getFeed(
      { listingType: "home", sort: "best" },
      {},
    );
    const web = urls.filter((u) => !u.includes(".json"));
    expect(web[0]).toBe("https://www.reddit.com/best/");
    expect(web[1]).toContain("solution=");
    expect(page.items.length).toBeGreaterThan(3);
    expect(page.nextCursor).toMatch(/^w:\/svc\/shreddit\//);

    await adapter.getFeed(
      { listingType: "home", sort: "best" },
      { cursor: page.nextCursor },
    );
    expect(urls[urls.length - 1]).toMatch(
      /^https:\/\/www\.reddit\.com\/svc\/shreddit\//,
    );
  });

  it("a profile's posts and comments come off its pages", async () => {
    const profile = fixture("shredditProfileComments.html");
    const { adapter, urls } = adapterWith((u) =>
      u.includes(".json") ? new ForbiddenError() : profile,
    );
    const user = rid("user", "spez") as JanusId;
    const comments = await adapter.getUserContent(user, "comments", {});
    expect(urls.find((u) => !u.includes(".json"))).toBe(
      "https://www.reddit.com/user/spez/comments/",
    );
    expect(comments.items.length).toBeGreaterThan(0);
    expect(comments.items.every((c) => "postId" in c)).toBe(true);
    expect(comments.nextCursor).toMatch(/^w:\/svc\/shreddit\//);
  });

  it("a deep-linked post comes off its own page, comments and all", async () => {
    const postPage = listingHtml + commentsHtml;
    const { adapter, urls } = adapterWith((u) =>
      u.includes(".json") ? new ForbiddenError() : postPage,
    );
    const id = rid("post", "t3_zzz") as JanusId;
    const post = await adapter.getPost(id);
    expect(urls.find((u) => !u.includes(".json"))).toBe(
      "https://www.reddit.com/comments/zzz/",
    );
    expect(post.title).toBeTruthy();
    const before = urls.length;
    const comments = await adapter.getComments(id, {});
    expect(comments.items.length).toBeGreaterThan(0);
    // Reused from the page getPost read (no second page load); only the
    // JSON try and the "more comments" follow-ons go out.
    expect(
      urls
        .slice(before)
        .every((u) => u.includes(".json") || u.includes("/more-comments/")),
    ).toBe(true);
  });

  it("a page Reddit blocks, or a check it changed, is a FORBIDDEN", async () => {
    for (const html of [
      "<html>You've been blocked by network security.</html>",
      challenge.replace(/e=>e\+e/, "e=>sha256(e)"),
    ]) {
      const { adapter } = adapterWith((u) =>
        u.includes(".json") ? new ForbiddenError() : html,
      );
      await expect(
        adapter.getFeed({ listingType: "home" }, {}),
      ).rejects.toBeInstanceOf(ForbiddenError);
    }
  });
});

describe("'Read web pages first'", () => {
  beforeEach(() => setPagesFirst(true));

  it("feeds read the page before any JSON host", async () => {
    const { adapter, urls } = adapterWith(() => listingHtml);
    await adapter.getFeed(
      { communityId: rid("community", "pics") as JanusId },
      {},
    );
    await adapter.getFeed({ listingType: "home", sort: "best" }, {});
    expect(urls).toEqual(
      [
        "https://www.reddit.com/svc/shreddit/community-more-posts/hot/?name=pics",
        "https://www.reddit.com/best/",
      ].map((u) => u),
    );
  });

  it("falls back to the JSON when the page is blocked", async () => {
    const { adapter, urls } = adapterWith((u) =>
      u.includes(".json")
        ? { data: { children: [], after: null } }
        : "<html>You've been blocked by network security.</html>",
    );
    await adapter.getFeed({ listingType: "home" }, {});
    expect(urls[0]).toBe("https://www.reddit.com/hot/");
    expect(urls[1]).toMatch(/\.json/);
  });

  it("is remembered, and Retry all hosts keeps it", () => {
    expect(pagesFirst()).toBe(true);
    clearRouteHealth();
    expect(pagesFirst()).toBe(true);
    setPagesFirst(false);
    expect(pagesFirst()).toBe(false);
  });

  it("'App API' is remembered too, and Retry all hosts keeps it", () => {
    setReadPreference("gql");
    expect(pagesFirst()).toBe(false);
    clearRouteHealth();
    expect(readPreference()).toBe("gql");
  });
});

describe("more replies and more comments, the way reddit.com asks", () => {
  const nested = fixture("shredditMoreNested.html");
  const topLevel = fixture("shredditMoreTopLevel.html");

  function postingAdapter(respond: (url: string) => unknown) {
    const calls: { url: string; opts: any }[] = [];
    const transport = {
      request: async (url: string, opts: any = {}) => {
        calls.push({ url, opts });
        const r = respond(url);
        if (r instanceof Error) throw r;
        return r;
      },
    } as unknown as RedditTransport;
    const adapter = new RedditAdapter({
      transport,
      webCookie: async (name) => (name === "csrf_token" ? "tok123" : undefined),
    });
    return { adapter, calls };
  }

  it("a page thread follows Reddit's 'more comments' stub for a deeper read", async () => {
    const { adapter, calls } = postingAdapter((u) =>
      u.includes(".json")
        ? new ForbiddenError()
        : u.includes("/more-comments/")
          ? topLevel
          : commentsHtml,
    );
    const first = parseCommentsPartialCount(commentsHtml);
    const page = await adapter.getComments(
      rid("post", "t3_1xguawq") as JanusId,
      {},
    );
    const posts = calls.filter((c) => c.opts.method === "POST");
    expect(posts.length).toBeGreaterThan(0);
    expect(posts.length).toBeLessThanOrEqual(3);
    expect(posts[0].opts.rawBody).toContain("csrf_token=tok123");
    expect(posts[0].opts.headers.Origin).toBe("https://www.reddit.com");
    expect(page.items.length).toBeGreaterThan(first);
  });

  /** The rows the thread screen shows, with `collapsed` folded. */
  const rowsOf = (items: Comment[], collapsed: Comment[] = []) =>
    flattenVisible(
      buildCommentTree(items),
      new Set(collapsed.map((c) => c.id)),
    );

  /** Each more-comments answer's comments under fresh ids, as Reddit's would be. */
  const renamed = (html: string, n: number) =>
    html.replace(/t1_19r/g, `t1_${n}x19r`);

  it("a page thread keeps the stub it didn't follow as the last root's continuation", async () => {
    let posted = 0;
    const { adapter, calls } = postingAdapter((u) =>
      u.includes(".json")
        ? new ForbiddenError()
        : u.includes("/more-comments/")
          ? renamed(topLevel, ++posted)
          : commentsHtml,
    );
    const { items } = await adapter.getComments(
      rid("post", "t3_1xguawq") as JanusId,
      {},
    );
    expect(calls.filter((c) => c.opts.method === "POST")).toHaveLength(3);
    // The third answer's next stub, on its last root, which has a reply
    // stub of its own.
    const roots = items.filter((c) => c.depth === 0);
    const last = roots[roots.length - 1];
    expect(last.dedupKey).toBe("t1_3x19rqy5otp457m");
    expect(last.loadMore).toMatchObject({ kind: "reddit-page", depth: 1 });
    expect(last.continuation).toMatchObject({
      kind: "reddit-page",
      topLevel: true,
      depth: 0,
      src: expect.stringContaining("rootCommentOffset=8"),
    });
    expect(items.filter((c) => c.continuation)).toEqual([last]);
    for (const collapsed of [[], [last]]) {
      const rows = rowsOf(items, collapsed);
      expect(rows.filter((v) => v.continuation)).toHaveLength(1);
      expect(rows[rows.length - 1]).toMatchObject({
        comment: { id: last.id },
        depth: 0,
        continuation: true,
      });
    }
  });

  it("a page thread whose follow fails keeps that stub to tap", async () => {
    const { adapter } = postingAdapter((u) =>
      u.includes(".json") || u.includes("/more-comments/")
        ? new ForbiddenError()
        : commentsHtml,
    );
    const { items } = await adapter.getComments(
      rid("post", "t3_1xguawq") as JanusId,
      {},
    );
    const roots = items.filter((c) => c.depth === 0);
    expect(roots[roots.length - 1].continuation).toMatchObject({
      kind: "reddit-page",
      topLevel: true,
      missingCount: 75,
    });
  });

  it("'Load more comments' hangs the next top-level stub on the last root", async () => {
    const { adapter } = postingAdapter(() => topLevel);
    const items = await adapter.loadMoreComments(
      rid("post", "t3_1xh2sk9") as JanusId,
      {
        kind: "reddit-page",
        src: "/svc/shreddit/more-comments/AskReddit/t3_1xh2sk9?sort=CONFIDENCE&top-level=1&comments-remaining=90",
        cursor: "abc",
        missingCount: 90,
        depth: 0,
        topLevel: true,
      },
    );
    // Every root here has a reply stub; the old rule (the last root with
    // none) dropped the next page of roots.
    const last = items.filter((c) => c.depth === 0).pop()!;
    expect(last.dedupKey).toBe("t1_19rqy5otp457m");
    expect(last.loadMore).toBeDefined();
    expect(last.continuation).toMatchObject({ topLevel: true, depth: 0 });
    expect(items.filter((c) => c.continuation)).toEqual([last]);
  });

  it("'Load N more replies' hangs the rest of those replies on the last of them", async () => {
    const stub =
      '<faceplate-partial loading="action" src="/svc/shreddit/more-comments/AskReddit/t3_1xh2sk9?sort=CONFIDENCE&amp;startingDepth=1&amp;commentPositionOffset=4&amp;commentParentPositions=5" method="post" slot="children"><input type="hidden" name="cursor" value="Y3Vyc29y"><faceplate-number number="6"></faceplate-number> more replies</faceplate-partial>';
    const { adapter } = postingAdapter(() => nested + stub);
    const items = await adapter.loadMoreComments(
      rid("post", "t3_1xh2sk9") as JanusId,
      {
        kind: "reddit-page",
        src: "/svc/shreddit/more-comments/AskReddit/t3_1xh2sk9?sort=CONFIDENCE&startingDepth=1",
        cursor: "abc",
        missingCount: 21,
        depth: 1,
      },
    );
    expect(items.filter((c) => c.continuation)).toEqual([
      expect.objectContaining({
        dedupKey: "t1_19rrayywcmxr6",
        depth: 1,
        continuation: expect.objectContaining({
          cursor: "Y3Vyc29y",
          missingCount: 6,
          depth: 1,
        }),
      }),
    ]);
  });

  it("'Load N more replies' POSTs the stub and returns the replies", async () => {
    const { adapter, calls } = postingAdapter(() => nested);
    const replies = await adapter.loadMoreComments(
      rid("post", "t3_1xh2sk9") as JanusId,
      {
        kind: "reddit-page",
        src: "/svc/shreddit/more-comments/AskReddit/t3_1xh2sk9?sort=CONFIDENCE&startingDepth=1",
        cursor: "abc",
        missingCount: 21,
        depth: 1,
      },
    );
    expect(calls[0].url).toBe(
      "https://www.reddit.com/svc/shreddit/more-comments/AskReddit/t3_1xh2sk9?sort=CONFIDENCE&startingDepth=1",
    );
    expect(calls[0].opts.method).toBe("POST");
    expect(calls[0].opts.rawBody).toBe("cursor=abc&csrf_token=tok123");
    expect(calls[0].opts.headers.Referer).toBe(
      "https://www.reddit.com/r/AskReddit/comments/1xh2sk9/",
    );
    expect(replies.length).toBeGreaterThan(0);
  });
});

describe("'Load N more replies' on a JSON thread", () => {
  const ref = {
    kind: "reddit" as const,
    childIds: ["c1", "c2"],
    depth: 1,
  };
  const reply = (id: string) => [
    {},
    {
      data: {
        children: [
          {
            kind: "t1",
            data: { name: `t1_${id}`, id, body: "hi", author: "a", created: 1 },
          },
        ],
      },
    },
  ];

  it("a host refusing every reply is an error, not an empty answer", async () => {
    const { adapter } = adapterWith(() => new ForbiddenError());
    await expect(
      adapter.loadMoreComments(rid("post", "t3_p") as JanusId, ref),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("returns the replies that loaded", async () => {
    const { adapter } = adapterWith((u) =>
      u.includes("/comment/c1") ? reply("c1") : new ForbiddenError(),
    );
    const replies = await adapter.loadMoreComments(
      rid("post", "t3_p") as JanusId,
      ref,
    );
    expect(replies.map((c) => c.dedupKey)).toEqual(["t1_c1"]);
  });
});

function parseCommentsPartialCount(html: string): number {
  return parseCommentsPartial(
    html,
    "reddit:www.reddit.com:post:t3_x" as JanusId,
  ).items.length;
}
