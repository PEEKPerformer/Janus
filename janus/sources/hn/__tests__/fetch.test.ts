import {
  HN_BUDGET,
  HN_SITE_BUDGET,
  HN_USER_AGENT,
  makeHnFetchJson,
  makeHnFetchSite,
} from "..";
import {
  NetworkError,
  NotFoundError,
  ParseError,
  RateLimitError,
} from "../../../core/errors";
import {
  RequestBudget,
  budgetOrigin,
  listBudgets,
  __resetBudgets,
} from "../../../core/requestBudget";

const URL_A = "https://hn.algolia.com/api/v1/items/1";
const realFetch = globalThis.fetch;
const answer = (status: number, json: unknown, headers = {}) => ({
  ok: status < 400,
  status,
  headers: new Headers(headers),
  json: async () => {
    if (json instanceof Error) throw json;
    return json;
  },
});

/** The adapter's fetch over a fake network, on a budget that never waits. */
function setup(respond: (url: string, init: RequestInit) => unknown) {
  const fetchMock = jest.fn(respond);
  globalThis.fetch = fetchMock as never;
  const onRateLimited = jest.fn();
  const budget = new RequestBudget({ ...HN_BUDGET, minSpacingMs: 0 });
  const get = makeHnFetchJson({ onRateLimited, budget: () => budget });
  return { get, fetchMock, onRateLimited, budget };
}

afterEach(() => {
  globalThis.fetch = realFetch;
  jest.useRealTimers();
});

describe("makeHnFetchJson", () => {
  it("says who's asking, never as CFNetwork", async () => {
    const { get, fetchMock } = setup(async () => answer(200, { id: 1 }));
    expect(await get(URL_A)).toEqual({ id: 1 });
    expect(fetchMock.mock.calls[0][1].headers).toMatchObject({
      "User-Agent": HN_USER_AGENT,
    });
    expect(HN_USER_AGENT).not.toMatch(/CFNetwork/i);
  });

  it("shares one request between two readers of the same page", async () => {
    const { get, fetchMock } = setup(async () => answer(200, { id: 1 }));
    const [a, b] = await Promise.all([get(URL_A), get(URL_A)]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(a).toEqual(b);
  });

  it("maps failures to typed errors", async () => {
    const fail = (status: number, json: unknown = {}) =>
      setup(async () => answer(status, json)).get(URL_A);
    await expect(fail(404)).rejects.toThrow(NotFoundError);
    await expect(fail(503)).rejects.toMatchObject({ status: 503 });
    await expect(fail(200, new SyntaxError("<html>"))).rejects.toThrow(
      ParseError,
    );
    const offline = setup(async () => {
      throw new TypeError("Network request failed");
    });
    const e = await offline.get(URL_A).catch((x: NetworkError) => x);
    expect(e).toBeInstanceOf(NetworkError);
    // No status: the network, not the site, so the caches step in.
    expect((e as NetworkError).status).toBeUndefined();
  });

  it("a 429 pauses background work and is reported once", async () => {
    const { get, onRateLimited, budget } = setup(async () =>
      answer(429, {}, { "Retry-After": "30" }),
    );
    await expect(get(URL_A)).rejects.toThrow(RateLimitError);
    expect(onRateLimited).toHaveBeenCalledTimes(1);
    expect(onRateLimited.mock.calls[0][0].retryAfterSeconds).toBe(30);
    expect(budget.isHealthy("background")).toBe(false);
  });

  it("gives up on a server that never answers", async () => {
    jest.useFakeTimers();
    const { get } = setup(
      (_url, init) =>
        new Promise((_resolve, reject) =>
          init.signal!.addEventListener("abort", () =>
            reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
          ),
        ),
    );
    const failed = expect(get(URL_A)).rejects.toThrow(NetworkError);
    await jest.advanceTimersByTimeAsync(12_000);
    await failed;
  });

  it("has one shared budget, under the name the rest of the app asks for", async () => {
    __resetBudgets();
    globalThis.fetch = (async () => answer(200, {})) as never;
    await makeHnFetchJson()(URL_A);
    expect(listBudgets().map((b) => b.origin)).toEqual([
      budgetOrigin("hn", "news.ycombinator.com"),
    ]);
  });
});

describe("makeHnFetchSite", () => {
  const site = (respond: (url: string, init: RequestInit) => unknown) => {
    const fetchMock = jest.fn(respond);
    globalThis.fetch = fetchMock as never;
    const budget = new RequestBudget({ ...HN_SITE_BUDGET, minSpacingMs: 0 });
    return {
      fetchMock,
      budget,
      ask: makeHnFetchSite({ siteBudget: () => budget }),
    };
  };
  const html = (status: number, body: string, url = "") => ({
    ok: status < 400,
    status,
    url,
    headers: new Headers(),
    text: async () => body,
  });

  it("sends the session by hand, never the shared cookies", async () => {
    const { ask, fetchMock } = site(async (url) => html(200, "<p>", url));
    expect(await ask("item?id=1", { cookie: "me&T0" })).toEqual({
      url: "https://news.ycombinator.com/item?id=1",
      body: "<p>",
    });
    expect(fetchMock.mock.calls[0]).toMatchObject([
      "https://news.ycombinator.com/item?id=1",
      {
        method: "GET",
        credentials: "omit",
        headers: { Cookie: "user=me&T0", "User-Agent": HN_USER_AGENT },
      },
    ]);
  });

  it("posts a form, and says where it ended up", async () => {
    const { ask, fetchMock } = site(async () =>
      html(200, "", "https://news.ycombinator.com/item?id=5"),
    );
    const { url } = await ask("comment", {
      cookie: "me&T0",
      form: { parent: "5", text: "a & b\n\n*c* = 100%" },
    });
    expect(url).toBe("https://news.ycombinator.com/item?id=5");
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      method: "POST",
      body: "parent=5&text=a%20%26%20b%0A%0A*c*%20%3D%20100%25",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    });
  });

  it("holds off when the site says it's asked too fast", async () => {
    const { ask, budget } = site(async () => html(503, "Sorry"));
    await expect(ask("news", { cookie: "me&T0" })).rejects.toThrow(
      RateLimitError,
    );
    expect(budget.status().pausedForSeconds).toBeGreaterThan(0);
    const other = site(async () => html(502, "Bad gateway"));
    await expect(other.ask("news", { cookie: "me&T0" })).rejects.toMatchObject({
      status: 502,
    });
  });
});
