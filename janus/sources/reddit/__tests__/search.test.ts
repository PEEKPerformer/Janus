import { readFileSync } from "fs";
import { join } from "path";

import { RedditAdapter } from "../reddit-adapter";
import { __resetRoutesForTests } from "../routes";
import type { RedditTransport } from "../transport";
import { REDDIT_INSTANCE, rid } from "../mappers/shared";
import type { AccountRef } from "../../../core/adapter";
import {
  ForbiddenError,
  NetworkError,
  RateLimitError,
} from "../../../core/errors";

/**
 * Signed in, search asks the JSON hosts (oauth first) before the app API
 * and the search page. Signed out the app API leads (gqlAdapter.test.ts).
 */
const ME: AccountRef = {
  id: rid("user", "me"),
  source: "reddit",
  instance: REDDIT_INSTANCE,
  username: "me",
  isGuest: false,
};

function searchAdapter() {
  const urls: string[] = [];
  const transport = {
    request: async (url: string) => {
      urls.push(url);
      return { data: { children: [], after: null } };
    },
  } as unknown as RedditTransport;
  return { adapter: new RedditAdapter({ transport, account: ME }), urls };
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

  it("a multireddit's search names all its communities, or finds nothing", async () => {
    const { adapter, urls } = searchAdapter();
    await adapter.search("cats", "posts", {
      communityIds: [rid("community", "aww"), rid("community", "u_spez")],
    });
    expect(urls[0]).toContain("/r/aww+u_spez/search");
    expect(urls[0]).toContain("restrict_sr=on");
    // An empty one mustn't turn into a search of all of Reddit.
    const asked = urls.length;
    expect(await adapter.search("cats", "posts", { communityIds: [] })).toEqual(
      { items: [] },
    );
    expect(urls).toHaveLength(asked);
  });
});

describe("RedditAdapter.search: oauth, then old.reddit.com JSON, then Reddit's search page", () => {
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
    return { adapter: new RedditAdapter({ transport, account: ME }), urls };
  };
  beforeEach(() => __resetRoutesForTests());

  it("asks oauth.reddit.com's JSON first (www blocks search), and pages on it", async () => {
    const { adapter, urls } = adapterWith(() => listing);
    const page = await adapter.search("killshot 2", "posts", {});
    expect(urls[0]).toMatch(/^https:\/\/oauth\.reddit\.com\/search\.json\?/);
    expect(page.nextCursor).toBe("j:t3_p1");
    await adapter.search("killshot 2", "posts", { cursor: page.nextCursor });
    expect(urls[1]).toContain("after=t3_p1");
  });

  it("falls back host by host to Reddit's search page", async () => {
    const { adapter, urls } = adapterWith((u) =>
      u.includes(".json") ? new ForbiddenError() : partialHtml,
    );
    const page = await adapter.search("killshot 2", "posts", { sort: "new" });
    expect(urls[0]).toMatch(/^https:\/\/oauth\.reddit\.com\/search\.json/);
    expect(urls[1]).toMatch(/^https:\/\/old\.reddit\.com\/search\.json/);
    expect(urls[2]).toBe(
      "https://www.reddit.com/svc/shreddit/search/?q=killshot+2&type=posts&sort=new",
    );
    expect(page.items).toHaveLength(3);
    expect(page.nextCursor).toMatch(/^p:eyJ/);
    // The next page stays on the search page.
    await adapter.search("killshot 2", "posts", { cursor: page.nextCursor });
    expect(urls[3]).toContain("/svc/shreddit/");
    expect(urls[3]).toContain("cursor=eyJ");
  });

  it("stops paying for dead hosts once they've cooled down", async () => {
    const { adapter, urls } = adapterWith((u) =>
      u.includes(".json") ? new ForbiddenError() : partialHtml,
    );
    for (let i = 0; i < 3; i++) await adapter.search("x y", "posts", {});
    const before = urls.length;
    await adapter.search("x y", "posts", {});
    // Both JSON hosts are cooling: the page answers alone. Their probe
    // waits behind it and goes out only if the page fails too.
    expect(urls.slice(before)).toEqual([
      "https://www.reddit.com/svc/shreddit/search/?q=x+y&type=posts",
    ]);
  });

  it("searches a community on its own search page", async () => {
    const { adapter, urls } = adapterWith((u) =>
      u.includes(".json") ? new ForbiddenError() : partialHtml,
    );
    await adapter.search("killshot", "posts", {
      communityId: rid("community", "Sneakers"),
    });
    expect(urls[2]).toMatch(
      /^https:\/\/www\.reddit\.com\/svc\/shreddit\/r\/Sneakers\/search\/\?q=killshot/,
    );
  });

  it("a blocked search page is a FORBIDDEN, not an empty result", async () => {
    const { adapter } = adapterWith((u) =>
      u.includes(".json")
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
