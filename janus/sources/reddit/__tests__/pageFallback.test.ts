import { readFileSync } from "fs";
import { join } from "path";

import type { JanusId } from "../../../core/ids";
import {
  ForbiddenError,
  NotFoundError,
  RateLimitError,
} from "../../../core/errors";
import { RedditAdapter } from "../reddit-adapter";
import { __resetRoutesForTests, setRouteOverrides } from "../routes";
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

  it("home, r/all and multis have no feed page: the JSON error stands", async () => {
    for (const query of [
      { listingType: "home" },
      { communityId: rid("community", "all") as JanusId },
    ]) {
      const { adapter, urls } = adapterWith(jsonBlocked(listingHtml));
      await expect(adapter.getFeed(query, {})).rejects.toBeInstanceOf(
        ForbiddenError,
      );
      expect(urls.every((u) => u.includes(".json"))).toBe(true);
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
