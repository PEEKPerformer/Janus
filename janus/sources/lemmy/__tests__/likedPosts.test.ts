import { LemmyAdapter, type FetchJson } from "../lemmy-adapter";
import { lemmyListFixture } from "../__fixtures__/lemmySamples";
import { NotAuthenticatedError } from "../../../core/errors";

const [liked, notLiked] = lemmyListFixture.posts as any[];

function adapterWith(
  responses: unknown[],
  jwt: string | null = "JWT",
): { adapter: LemmyAdapter; calls: { url: string; auth?: string }[] } {
  const calls: { url: string; auth?: string }[] = [];
  const fetchJson: FetchJson = async (url, init) => {
    calls.push({
      url,
      auth: (init?.headers as Record<string, string> | undefined)
        ?.Authorization,
    });
    return responses.shift() ?? { posts: [] };
  };
  return {
    adapter: new LemmyAdapter({
      instance: "lemmy.world",
      fetchJson,
      jwt: jwt ?? undefined,
    }),
    calls,
  };
}

describe("LemmyAdapter.getUpvotedPosts (liked posts)", () => {
  it("asks /post/list for liked_only with auth and threads next_page", async () => {
    const { adapter, calls } = adapterWith([
      {
        posts: [liked, { ...liked, post: { ...liked.post, id: 77 } }],
        next_page: "NEXT",
      },
    ]);
    const page = await adapter.getUpvotedPosts({ limit: 50 });
    const url = new URL(calls[0].url);
    expect(url.pathname).toBe("/api/v3/post/list");
    expect(url.searchParams.get("liked_only")).toBe("true");
    expect(url.searchParams.get("type_")).toBe("All");
    expect(url.searchParams.get("limit")).toBe("50");
    expect(calls[0].auth).toBe("Bearer JWT");
    expect(page.items).toHaveLength(2);
    expect(page.items[0].community.name).toBeTruthy();
    expect(page.nextCursor).toBe("NEXT");

    await adapter.getUpvotedPosts({ cursor: "NEXT", limit: 50 });
    expect(new URL(calls[1].url).searchParams.get("page_cursor")).toBe("NEXT");
  });

  it("an older server that ignores liked_only: only my_vote 1 rows, and the listing ends", async () => {
    const { adapter } = adapterWith([
      { posts: [liked, notLiked], next_page: "NEXT" },
    ]);
    const page = await adapter.getUpvotedPosts({ limit: 50 });
    expect(page.items).toHaveLength(1);
    expect(page.nextCursor).toBeUndefined();
  });

  it("an empty page ends the listing", async () => {
    const { adapter } = adapterWith([{ posts: [], next_page: "NEXT" }]);
    const page = await adapter.getUpvotedPosts({});
    expect(page.items).toEqual([]);
    expect(page.nextCursor).toBeUndefined();
  });

  it("needs a signed-in account", async () => {
    const { adapter, calls } = adapterWith([], null);
    await expect(adapter.getUpvotedPosts({})).rejects.toBeInstanceOf(
      NotAuthenticatedError,
    );
    expect(calls).toHaveLength(0);
  });
});
