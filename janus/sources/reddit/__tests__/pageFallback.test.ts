import { readFileSync } from "fs";
import { join } from "path";

import type { JanusId } from "../../../core/ids";
import {
  ForbiddenError,
  NotFoundError,
  RateLimitError,
} from "../../../core/errors";
import { RedditAdapter } from "../reddit-adapter";
import {
  __resetRoutesForTests,
  clearRouteHealth,
  pagesFirst,
  setPagesFirst,
  setRouteOverrides,
} from "../routes";
import { rid } from "../mappers/shared";
import type { RedditTransport } from "../transport";

const fixture = (name: string) =>
  readFileSync(join(__dirname, "../__fixtures__", name), "utf8");
const listingHtml = fixture("shredditListing.html");
const commentsHtml = fixture("shredditComments.html");

function adapterWith(respond: (url: string) => unknown) {
  const urls: string[] = [];
  const transport = {
    request: async (url: string) => {
      urls.push(url);
      const r = respond(url);
      if (r instanceof Error) throw r;
      return r;
    },
  } as unknown as RedditTransport;
  return { adapter: new RedditAdapter({ transport }), urls };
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
      "www.reddit.com",
      "oauth.reddit.com",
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

  it("a profile's posts come off its page; its comments tab doesn't", async () => {
    const { adapter, urls } = adapterWith((u) =>
      u.includes(".json") ? new ForbiddenError() : listingHtml,
    );
    const user = rid("user", "spez") as JanusId;
    const posts = await adapter.getUserContent(user, "posts", {});
    expect(urls.find((u) => !u.includes(".json"))).toBe(
      "https://www.reddit.com/user/spez/submitted/",
    );
    expect(posts.items.length).toBeGreaterThan(0);
    await expect(
      adapter.getUserContent(user, "comments", {}),
    ).rejects.toBeInstanceOf(ForbiddenError);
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
    // Reused from the page getPost read, not fetched again… after the JSON try.
    expect(urls.slice(before).every((u) => u.includes(".json"))).toBe(true);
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
});
