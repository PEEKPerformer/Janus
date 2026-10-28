import {
  ROUTES_URL,
  __resetRedditRoutesRemote,
  applyStoredRedditRoutes,
  refreshRedditRoutes,
  type RemoteFetch,
} from "../redditRoutesRemote";
import {
  __resetRoutesForTests,
  routeOrder,
  setRouteOverrides,
} from "../../sources/reddit/routes";

const reply = (
  status: number,
  body = "",
  etag?: string,
): ReturnType<RemoteFetch> =>
  Promise.resolve({
    status,
    headers: { get: (n: string) => (n === "ETag" ? (etag ?? null) : null) },
    text: async () => body,
  });

beforeEach(() => {
  __resetRedditRoutesRemote();
  __resetRoutesForTests();
});

const file = JSON.stringify({
  version: 1,
  ops: { listing: ["oauth", "www"], search: ["page"] },
});

describe("remote Reddit routes", () => {
  it("applies a fetched file, then asks conditionally with its ETag", async () => {
    const fetch = jest.fn<ReturnType<RemoteFetch>, Parameters<RemoteFetch>>(
      () => reply(200, file, '"v1"'),
    );
    expect(await refreshRedditRoutes({ fetch, now: 0, force: true })).toBe(
      "updated",
    );
    expect(fetch).toHaveBeenCalledWith(ROUTES_URL, { headers: {} });
    expect(routeOrder("listing")).toEqual(["oauth", "www"]);
    expect(routeOrder("search")).toEqual(["page"]);

    fetch.mockImplementation(() => reply(304));
    expect(await refreshRedditRoutes({ fetch, now: 1, force: true })).toBe(
      "unchanged",
    );
    expect(fetch.mock.calls[1][1]).toEqual({
      headers: { "If-None-Match": '"v1"' },
    });
  });

  it("checks at most every 3 hours unless forced", async () => {
    const fetch = jest.fn(() => reply(304));
    await refreshRedditRoutes({ fetch, now: 1_000 });
    expect(await refreshRedditRoutes({ fetch, now: 2_000 })).toBe("skipped");
    expect(
      await refreshRedditRoutes({ fetch, now: 1_000 + 3 * 3600_000 }),
    ).toBe("unchanged");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("ignores a bad file and keeps the routes it had", async () => {
    await refreshRedditRoutes({
      fetch: () => reply(200, file),
      force: true,
    });
    for (const body of [
      "not json",
      JSON.stringify({ version: 2, ops: { listing: ["old"] } }),
      " ".repeat(17 * 1024),
    ])
      expect(
        await refreshRedditRoutes({
          fetch: () => reply(200, body),
          force: true,
        }),
      ).not.toBe("updated");
    expect(
      await refreshRedditRoutes({ fetch: () => reply(500), force: true }),
    ).toBe("failed");
    expect(routeOrder("listing")).toEqual(["oauth", "www"]);
  });

  it("an offline launch routes the way the last online one did", async () => {
    await refreshRedditRoutes({ fetch: () => reply(200, file), force: true });
    // The built-in order (signed in), the app API in it since the gql route.
    setRouteOverrides({});
    expect(routeOrder("listing")).toEqual([
      "www",
      "oauth",
      "gql",
      "old",
      "page",
    ]);
    applyStoredRedditRoutes();
    expect(routeOrder("listing")).toEqual(["oauth", "www"]);
  });

  it("the repo's own route file is valid and matches the built-in order", () => {
    const repoFile = require("../../../config/reddit-routes.json");
    setRouteOverrides(repoFile);
    expect(repoFile.version).toBe(1);
    expect(routeOrder("search")).toEqual(["oauth", "old", "page"]);
    expect(routeOrder("info")).toEqual(["oauth", "old", "www"]);
  });
});
