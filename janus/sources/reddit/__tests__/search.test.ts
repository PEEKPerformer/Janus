import { RedditAdapter } from "../reddit-adapter";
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

describe("RedditAdapter.search: old.reddit.com first (www 403s /search.json since Oct 2026)", () => {
  const listing = {
    data: { children: [{ kind: "t3", data: { id: "p1" } }], after: null },
  };
  const adapterWith = (fails: (url: string) => Error | null) => {
    const urls: string[] = [];
    const transport = {
      request: async (url: string) => {
        urls.push(url);
        const e = fails(url);
        if (e) throw e;
        return listing;
      },
    } as unknown as RedditTransport;
    return { adapter: new RedditAdapter({ transport }), urls };
  };

  it("asks old.reddit.com", async () => {
    const { adapter, urls } = adapterWith(() => null);
    await adapter.search("killshot 2", "posts", {});
    expect(urls).toHaveLength(1);
    expect(urls[0]).toMatch(/^https:\/\/old\.reddit\.com\/search\.json\?/);
  });

  it("falls back to www when old.reddit.com refuses", async () => {
    const { adapter, urls } = adapterWith((u) =>
      u.includes("old.reddit.com") ? new ForbiddenError() : null,
    );
    const page = await adapter.search("killshot 2", "posts", {});
    expect(urls[1]).toMatch(/^https:\/\/www\.reddit\.com\/search\.json\?/);
    expect(page.items).toHaveLength(1);
  });

  it("doesn't double up on a rate limit or lost signal", async () => {
    for (const err of [new RateLimitError(30), new NetworkError("offline")]) {
      const { adapter, urls } = adapterWith(() => err);
      await expect(adapter.search("x y", "posts", {})).rejects.toBe(err);
      expect(urls).toHaveLength(1);
    }
  });
});
