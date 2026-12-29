import { RedditAdapter } from "../reddit-adapter";
import {
  RedditTransport,
  type HttpResponse,
  type LowLevelFetch,
} from "../transport";
import { NotAuthenticatedError } from "../../../core/errors";
import type { AccountRef } from "../../../core/adapter";

function jsonRes(body: unknown): HttpResponse {
  return {
    ok: true,
    status: 200,
    statusText: "OK",
    url: "https://www.reddit.com",
    headers: { get: () => null },
    text: async () => JSON.stringify(body),
    json: async () => body as never,
  };
}

const me: AccountRef = {
  id: "reddit:www.reddit.com:user:alice" as AccountRef["id"],
  source: "reddit",
  instance: "www.reddit.com",
  username: "alice",
  isGuest: false,
};

function adapterWith(body: unknown, account?: AccountRef) {
  const urls: string[] = [];
  const fetchImpl: LowLevelFetch = async (url) => {
    urls.push(url);
    return jsonRes(body);
  };
  const transport = new RedditTransport({ fetchImpl, userAgent: "test-ua" });
  return {
    adapter: new RedditAdapter({ transport, account, auth: { modhash: "MH" } }),
    urls,
  };
}

const listing = {
  kind: "Listing",
  data: {
    after: "t3_next",
    children: [
      {
        kind: "t3",
        data: {
          name: "t3_a",
          title: "Liked post",
          author: "bob",
          subreddit: "rust",
          created: 1_700_000_000,
          ups: 5,
          likes: true,
          sr_detail: { over18: false, icon_img: "" },
        },
      },
      // Anything that isn't a link is skipped.
      { kind: "t1", data: { name: "t1_x", body: "c", link_id: "t3_a" } },
    ],
  },
};

describe("RedditAdapter.getUpvotedPosts", () => {
  it("reads /user/<me>/upvoted with sr_detail and pages by `after`", async () => {
    const { adapter, urls } = adapterWith(listing, me);
    const page = await adapter.getUpvotedPosts({
      limit: 100,
      cursor: "t3_prev",
    });
    expect(urls[0]).toContain("/user/alice/upvoted.json");
    expect(urls[0]).toContain("limit=100");
    expect(urls[0]).toContain("after=t3_prev");
    expect(urls[0]).toContain("sr_detail=true");
    expect(page.items).toHaveLength(1);
    expect(page.items[0].community.name).toBe("rust");
    expect(page.items[0].community.nsfw).toBe(false);
    expect(page.nextCursor).toBe("t3_next");
  });

  it("is private to a signed-in account", async () => {
    const { adapter, urls } = adapterWith(listing);
    await expect(adapter.getUpvotedPosts({})).rejects.toBeInstanceOf(
      NotAuthenticatedError,
    );
    expect(urls).toHaveLength(0);
  });
});

describe("RedditAdapter.getOwnPosts", () => {
  it.each(["downvoted", "hidden"] as const)(
    "reads /user/<me>/%s and pages by `after`",
    async (list) => {
      const { adapter, urls } = adapterWith(listing, me);
      const page = await adapter.getOwnPosts(list, { cursor: "t3_prev" });
      expect(urls[0]).toContain(`/user/alice/${list}.json`);
      expect(urls[0]).toContain("after=t3_prev");
      expect(page.items).toHaveLength(1);
      expect(page.nextCursor).toBe("t3_next");
    },
  );

  it("asks nobody as a guest", async () => {
    const { adapter, urls } = adapterWith(listing);
    await expect(adapter.getOwnPosts("hidden", {})).rejects.toThrow(
      "Sign in to Reddit to see your hidden posts.",
    );
    expect(urls).toHaveLength(0);
  });
});
