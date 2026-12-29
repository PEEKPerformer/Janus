import { buildId } from "../../core/ids";
import {
  __resetGqlRegistryForTests,
  gqlHosts,
  gqlOpOff,
  gqlOperation,
} from "../../sources/reddit/gql/operations";
import {
  ROUTES_URL,
  __resetRedditRoutesRemote,
  applyRoutesFile,
  applyStoredRedditRoutes,
  refreshRedditRoutes,
  type RemoteFetch,
} from "../redditRoutesRemote";
import {
  __resetRoutesForTests,
  ROUTE_OPS,
  routeOrder,
  setRouteOverrides,
} from "../../sources/reddit/routes";

const GUEST = buildId({
  source: "reddit",
  instance: "www.reddit.com",
  kind: "user",
  nativeId: "__guest__",
});
const HASH = "a".repeat(64);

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
  __resetGqlRegistryForTests();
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
      "oauth",
      "gql",
      "www",
      "old",
      "page",
    ]);
    applyStoredRedditRoutes();
    expect(routeOrder("listing")).toEqual(["oauth", "www"]);
  });

  it("hands the file's app API section to the registry, fetched or stored", async () => {
    const withGql = JSON.stringify({
      version: 1,
      ops: { listing: ["oauth", "www"] },
      gql: {
        hashes: { SearchPosts: HASH },
        off: ["ReportPost"],
        hosts: ["fastly"],
      },
    });
    await refreshRedditRoutes({
      fetch: () => reply(200, withGql),
      force: true,
    });
    expect(gqlOperation("SearchPosts").hash).toBe(HASH);
    expect(gqlOpOff("ReportPost")).toBe(true);
    expect(gqlHosts()).toEqual(["fastly"]);

    // A cold launch: nothing installed until the stored copy is applied.
    __resetGqlRegistryForTests();
    setRouteOverrides({});
    expect(gqlOpOff("ReportPost")).toBe(false);
    applyStoredRedditRoutes();
    expect(gqlOperation("SearchPosts").hash).toBe(HASH);
    expect(gqlOpOff("ReportPost")).toBe(true);
    expect(routeOrder("listing")).toEqual(["oauth", "www"]);
  });

  it("a file without an app API section restores the built-in documents", () => {
    applyRoutesFile({ version: 1, ops: {}, gql: { off: ["ReportPost"] } });
    expect(gqlOpOff("ReportPost")).toBe(true);
    applyRoutesFile({ version: 1, ops: {} });
    expect(gqlOpOff("ReportPost")).toBe(false);
    applyRoutesFile(null);
    expect(gqlOpOff("ReportPost")).toBe(false);
  });

  describe("the repo's own route file", () => {
    const raw: string = jest
      .requireActual<typeof import("fs")>("fs")
      .readFileSync(
        require.resolve("../../../config/reddit-routes.json"),
        "utf8",
      );
    const repoFile = JSON.parse(raw);

    it("is a valid version 1 file under the 16 KB cap", () => {
      expect(repoFile.version).toBe(1);
      expect(Buffer.byteLength(raw, "utf8")).toBeLessThanOrEqual(16 * 1024);
      expect(typeof repoFile.note).toBe("string");
    });

    it("leaves the app API in search and icons on this build", () => {
      applyRoutesFile(repoFile);
      for (const account of [undefined, GUEST]) {
        expect(routeOrder("search", account)).toContain("gql");
        expect(routeOrder("info", account)).toContain("gql");
      }
      // Signed out, the app API answers first.
      expect(routeOrder("listing", GUEST)[0]).toBe("gql");
    });

    it("gives a build without the app API a route for every op it names", () => {
      // Such a build reads `ops` only and drops "gql" from each list.
      const ops: Record<string, unknown> = repoFile.ops ?? {};
      for (const [op, routes] of Object.entries(ops)) {
        expect(Array.isArray(routes)).toBe(true);
        const left = (routes as string[]).filter((r) => r !== "gql");
        expect({ op, left: left.length > 0 }).toEqual({ op, left: true });
        if (!op.startsWith("write:"))
          expect(ROUTE_OPS as readonly string[]).toContain(op);
      }
    });
  });
});
