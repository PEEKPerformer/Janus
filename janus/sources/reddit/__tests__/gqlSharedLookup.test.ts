import type { JanusId } from "../../../core/ids";
import { __resetGqlRegistryForTests } from "../gql/operations";
import { rid } from "../mappers/shared";
import { RedditAdapter } from "../reddit-adapter";
import { __resetRoutesForTests } from "../routes";
import { harnessToken } from "../testing/gqlHarness";
import { RedditTransport, type HttpResponse } from "../transport";

/**
 * A community's info is one SubredditInfoByName for every caller that
 * wants it at once. When the caller that started it (a background icon
 * batch) is cancelled, the others still get the answer.
 */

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

const respond = (url: string, body: unknown): HttpResponse => {
  const text = JSON.stringify(body);
  return {
    ok: true,
    status: 200,
    statusText: "200",
    url,
    headers: { get: () => null },
    text: async () => text,
    json: async () => JSON.parse(text),
  };
};

it("an icon batch cancelled mid-lookup doesn't fail the community read that joined it", async () => {
  const jar = new Map([
    ["loid", "000000000guestloid.2.1793207000000.sig"],
    ["csrf_token", "csrf"],
  ]);
  const urls: string[] = [];
  // Every answer takes a moment, and stops when its request is aborted.
  const transport = new RedditTransport({
    userAgent: "test-ua",
    delay: async () => {},
    fetchImpl: (url, req) =>
      new Promise((resolve, reject) => {
        urls.push(url);
        const timer = setTimeout(() => {
          if (url.endsWith("/svc/shreddit/token"))
            return resolve(respond(url, { token: harnessToken("guest") }));
          resolve(
            respond(url, {
              data: {
                subredditInfoByName: {
                  __typename: "Subreddit",
                  id: "t5_2qh0u",
                  name: "pics",
                  title: "pics",
                },
              },
            }),
          );
        }, 30);
        req.signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          const e = new Error("aborted");
          e.name = "AbortError";
          reject(e);
        });
      }),
  });
  const adapter = new RedditAdapter({
    transport,
    webCookie: async (n) => jar.get(n),
    gql: { clearWebCookie: async (n) => void jar.delete(n) },
  });
  const pics = rid("community", "pics") as JanusId;
  const ctl = new AbortController();
  const icons = adapter
    .getCommunityIcons([pics], { signal: ctl.signal })
    .catch((e: Error) => e);
  await new Promise((r) => setTimeout(r, 5));
  const community = adapter.getCommunity(pics);
  await new Promise((r) => setTimeout(r, 5));
  ctl.abort();
  expect(await icons).toMatchObject({ name: "AbortError" });
  expect(await community).toMatchObject({ name: "pics" });
  // One token, one lookup: the community read joined both.
  expect(urls.filter((u) => u.includes("gql-fed"))).toHaveLength(1);
  expect(urls.filter((u) => u.endsWith("/svc/shreddit/token"))).toHaveLength(1);
});
