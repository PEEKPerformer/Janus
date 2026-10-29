import { readFileSync } from "fs";
import { join } from "path";

import { isConnectivityError, NetworkError } from "../../../core/errors";
import type { JanusId } from "../../../core/ids";
import { __resetGqlRegistryForTests } from "../gql/operations";
import { rid } from "../mappers/shared";
import { RedditAdapter } from "../reddit-adapter";
import { __resetRoutesForTests } from "../routes";
import { harnessToken } from "../testing/gqlHarness";
import { RedditTransport, type HttpResponse } from "../transport";

/**
 * A guest's feed when Reddit's app API is slow or failing, through the real
 * transport (its retries, its timeout error), runner and client: a 5xx the
 * retries didn't get past, or a query that timed out, hands the read to the
 * web page route. A connection that failed outright is the network, and
 * ends the read as it always has.
 */

const listingHtml = readFileSync(
  join(__dirname, "../__fixtures__", "shredditListing.html"),
  "utf8",
);
const pics = rid("community", "pics") as JanusId;

const mem = () => {
  const m = new Map<string, string>();
  return {
    get: (k: string) => m.get(k),
    set: (k: string, v: string) => void m.set(k, v),
    clear: () => m.clear(),
  };
};

beforeEach(() => {
  __resetRoutesForTests({ store: mem() });
  __resetGqlRegistryForTests({ store: mem() });
});

function response(url: string, status: number, text: string): HttpResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: String(status),
    url,
    headers: { get: () => null },
    text: async () => text,
    json: async () => JSON.parse(text),
  };
}

/** A guest adapter whose gql-fed answers with `gql` (a status or an error). */
function guestAdapter(gql: () => number | Error) {
  const urls: string[] = [];
  const jar = new Map<string, string>([
    ["loid", "000000000guestloid.2.1793207000000.sig"],
    ["csrf_token", "csrf"],
  ]);
  const transport = new RedditTransport({
    userAgent: "test-ua",
    delay: async () => {},
    fetchImpl: async (url) => {
      urls.push(url);
      if (url.endsWith("/svc/shreddit/token"))
        return response(
          url,
          200,
          JSON.stringify({ token: harnessToken("guest") }),
        );
      if (url.includes("gql-fed")) {
        const answer = gql();
        if (answer instanceof Error) throw answer;
        return response(url, answer, "upstream");
      }
      if (url.includes("/svc/shreddit/community-more-posts/"))
        return response(url, 200, listingHtml);
      return response(url, 403, "");
    },
  });
  const adapter = new RedditAdapter({
    transport,
    webCookie: async (n) => jar.get(n),
    gql: { clearWebCookie: async (n) => void jar.delete(n) },
  });
  return {
    adapter,
    gqlRequests: () => urls.filter((u) => u.includes("gql-fed")).length,
    pageRequests: () =>
      urls.filter((u) => u.includes("/svc/shreddit/community-more-posts/"))
        .length,
  };
}

it("a 5xx the transport's retries didn't get past hands the read to the next route", async () => {
  const r = guestAdapter(() => 503);
  const page = await r.adapter.getFeed({ communityId: pics }, {});
  expect(page.items.length).toBeGreaterThan(0);
  // The first try and three retries, then the web page.
  expect(r.gqlRequests()).toBe(4);
  expect(r.pageRequests()).toBe(1);
});

it("a query that timed out hands the read to the next route", async () => {
  const r = guestAdapter(() => new TypeError("Network request timed out"));
  const page = await r.adapter.getFeed({ communityId: pics }, {});
  expect(page.items.length).toBeGreaterThan(0);
  // One wait of the timeout, not four: the web page is the retry.
  expect(r.gqlRequests()).toBe(1);
  expect(r.pageRequests()).toBe(1);
});

it("a connection that failed outright ends the read as offline", async () => {
  const r = guestAdapter(() => new TypeError("Network request failed"));
  const e = await r.adapter
    .getFeed({ communityId: pics }, {})
    .catch((x: unknown) => x);
  expect(e).toBeInstanceOf(NetworkError);
  expect(isConnectivityError(e)).toBe(true);
  expect(r.pageRequests()).toBe(0);
});
