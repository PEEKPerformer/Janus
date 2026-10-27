import { readFileSync } from "fs";
import { join } from "path";

import { RedditAdapter, __resetOldRedditForTests } from "../reddit-adapter";
import type { RedditTransport } from "../transport";
import { rid } from "../mappers/shared";
import {
  ForbiddenError,
  NetworkError,
  RateLimitError,
} from "../../../core/errors";

function searchAdapter() {
  const urls: string[] = [];
  const transport = {
    request: async (url: string) => {
      urls.push(url);
      return { data: { children: [], after: null } };
    },
  } as unknown as RedditTransport;
  return { adapter: new RedditAdapter({ transport }), urls };
}

describe("RedditAdapter.search posts", () => {
  it("global post search hits /search with sort + time window", async () => {
    const { adapter, urls } = searchAdapter();
    await adapter.search("cats", "posts", { sort: "top", timeWindow: "week" });
    expect(urls[0]).toContain("/search");
    expect(urls[0]).not.toContain("restrict_sr");
    expect(urls[0]).toContain("sort=top");
    expect(urls[0]).toContain("t=week");
  });

  it("in-community search restricts to the subreddit", async () => {
    const { adapter, urls } = searchAdapter();
    await adapter.search("cats", "posts", {
      sort: "new",
      communityId: rid("community", "aww"),
    });
    expect(urls[0]).toContain("/r/aww/search");
    expect(urls[0]).toContain("restrict_sr=on");
  });
});

describe("RedditAdapter.search: old.reddit.com JSON, then Reddit's search page", () => {
  const listing = {
    data: {
      children: [{ kind: "t3", data: { name: "t3_p1" } }],
      after: "t3_p1",
    },
  };
  const partialHtml = readFileSync(
    join(__dirname, "../__fixtures__/searchPartial.html"),
    "utf8",
  );
  const adapterWith = (respond: (url: string) => Error | string | object) => {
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
  };
  beforeEach(() => __resetOldRedditForTests());

  it("asks old.reddit.com's JSON first, and pages on it", async () => {
    const { adapter, urls } = adapterWith(() => listing);
    const page = await adapter.search("killshot 2", "posts", {});
    expect(urls[0]).toMatch(/^https:\/\/old\.reddit\.com\/search\.json\?/);
    expect(page.nextCursor).toBe("j:t3_p1");
    await adapter.search("killshot 2", "posts", { cursor: page.nextCursor });
    expect(urls[1]).toContain("after=t3_p1");
  });

  it("falls back to Reddit's search page, and skips old.reddit.com after that", async () => {
    const { adapter, urls } = adapterWith((u) =>
      u.includes("old.reddit.com") ? new ForbiddenError() : partialHtml,
    );
    const page = await adapter.search("killshot 2", "posts", { sort: "new" });
    expect(urls[1]).toBe(
      "https://www.reddit.com/svc/shreddit/search/?q=killshot+2&type=posts&sort=new",
    );
    expect(page.items).toHaveLength(3);
    expect(page.nextCursor).toMatch(/^p:eyJ/);
    // The next page stays on the search page; old.reddit.com isn't retried.
    await adapter.search("killshot 2", "posts", { cursor: page.nextCursor });
    await adapter.search("other", "posts", {});
    expect(urls.slice(2).every((u) => u.includes("/svc/shreddit/"))).toBe(true);
    expect(urls[2]).toContain("cursor=eyJ");
  });

  it("searches a community on its own search page", async () => {
    const { adapter, urls } = adapterWith((u) =>
      u.includes("old.reddit.com") ? new ForbiddenError() : partialHtml,
    );
    await adapter.search("killshot", "posts", {
      communityId: rid("community", "Sneakers"),
    });
    expect(urls[1]).toMatch(
      /^https:\/\/www\.reddit\.com\/svc\/shreddit\/r\/Sneakers\/search\/\?q=killshot/,
    );
  });

  it("a blocked search page is a FORBIDDEN, not an empty result", async () => {
    const { adapter } = adapterWith((u) =>
      u.includes("old.reddit.com")
        ? new ForbiddenError()
        : "<html>You've been blocked by network security.</html>",
    );
    await expect(adapter.search("x y", "posts", {})).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });

  it("doesn't double up on a rate limit or lost signal", async () => {
    for (const err of [new RateLimitError(30), new NetworkError("offline")]) {
      const { adapter, urls } = adapterWith(() => err);
      await expect(adapter.search("x y", "posts", {})).rejects.toBe(err);
      expect(urls).toHaveLength(1);
    }
  });
});
