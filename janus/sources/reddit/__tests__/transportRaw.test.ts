import { readFileSync } from "fs";
import { join } from "path";

import {
  NetworkError,
  NotAuthenticatedError,
  ParseError,
  RateLimitError,
} from "../../../core/errors";
import type { RateLimitHeaders } from "../../../core/requestBudget";
import { loadGqlFixture } from "../gql/testing/fixtures";
import { isPreflight, isRedirected } from "../routeMarks";
import { writeMayFallThrough } from "../routes";
import {
  RedditTransport,
  type HttpRequest,
  type HttpResponse,
  type LowLevelFetch,
  type RawResponse,
} from "../transport";

/**
 * The transport's raw mode and the options Reddit's app API needs: a 400,
 * 401 or 403 comes back with its body, the app API's rate headers go to
 * their own window, a write that creates something is never resent, and a
 * per-request timeout reaches the low-level fetch.
 */

interface TransportCase {
  case: string;
  host: string;
  status: number;
  headers: Record<string, string | string[]>;
  body: string;
}

const CASES: TransportCase[] = JSON.parse(
  loadGqlFixture("_transport-cases.json"),
).cases;
const GQL_CASES = CASES.filter((c) => c.host.includes("gql-fed"));

const GQL = "https://cf.gql-fed.reddit.com/";
const WWW = "https://www.reddit.com/r/pics/hot.json";

function res(
  status: number,
  body: string,
  headers: Record<string, string> = {},
  url = GQL,
): HttpResponse {
  const lower: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) lower[k.toLowerCase()] = v;
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: String(status),
    url,
    headers: { get: (n) => lower[n.toLowerCase()] ?? null },
    text: async () => body,
    json: async () => JSON.parse(body),
  };
}

function scripted(responses: (HttpResponse | Error)[]) {
  const calls: HttpRequest[] = [];
  const fetchImpl: LowLevelFetch = async (_url, req) => {
    calls.push(req);
    const r = responses[Math.min(calls.length - 1, responses.length - 1)];
    if (r instanceof Error) throw r;
    return r;
  };
  return { fetchImpl, calls };
}

function transport(responses: (HttpResponse | Error)[]) {
  const s = scripted(responses);
  const t = new RedditTransport({
    fetchImpl: s.fetchImpl,
    userAgent: "test-ua",
    delay: async () => {},
    now: () => 0,
  });
  return { t, calls: s.calls };
}

const rateHeaders = {
  "x-ratelimit-used": "128",
  "x-ratelimit-remaining": "472.0",
  "x-ratelimit-reset": "38",
};

describe("raw mode", () => {
  it.each(GQL_CASES.map((c) => [c.case, c] as const))(
    "%s comes back as Reddit sent it",
    async (_name, c) => {
      const headers = c.headers as Record<string, string>;
      const body = loadGqlFixture(c.body);
      const { t, calls } = transport([res(c.status, body, headers)]);
      const raw = await t.request<RawResponse>(GQL, {
        method: "POST",
        parse: "raw",
      });
      expect(raw.status).toBe(c.status);
      expect(raw.text).toBe(body);
      expect(raw.url).toBe(GQL);
      expect(raw.headers["content-type"]).toBe(headers["content-type"]);
      expect(calls).toHaveLength(1);
    },
  );

  it("covers the 400, 401 and 403 cases", () => {
    const statuses = new Set(GQL_CASES.map((c) => c.status));
    expect([...statuses].sort()).toEqual([200, 400, 401, 403]);
  });

  it("snapshots every header a Headers object lists, names lower-cased", async () => {
    const headers = new Map([
      ["Content-Type", "text/plain"],
      ["X-Reddit-Loid", "000000000abc.2.1.sig"],
      ["Server", "cloudflare"],
    ]);
    const r: HttpResponse = {
      ...res(401, "{}"),
      headers: {
        get: (n) =>
          [...headers].find(([k]) => k.toLowerCase() === n)?.[1] ?? null,
        forEach: (fn: (v: string, k: string) => void) =>
          headers.forEach((v, k) => fn(v, k)),
      } as HttpResponse["headers"],
    };
    const { t } = transport([r]);
    const raw = await t.request<RawResponse>(GQL, { parse: "raw" });
    expect(raw.headers).toEqual({
      "content-type": "text/plain",
      "x-reddit-loid": "000000000abc.2.1.sig",
      server: "cloudflare",
    });
  });

  it("still throws RateLimitError on a 429", async () => {
    const { t, calls } = transport([res(429, "{}", { "Retry-After": "600" })]);
    await expect(
      t.request(GQL, { method: "POST", parse: "raw" }),
    ).rejects.toBeInstanceOf(RateLimitError);
    expect(calls).toHaveLength(1);
  });

  it("retries a 5xx while it can, then hands the last one back", async () => {
    const { t, calls } = transport([
      res(502, "bad gateway"),
      res(200, '{"data":{}}'),
    ]);
    const ok = await t.request<RawResponse>(GQL, { parse: "raw" });
    expect(ok.status).toBe(200);
    expect(calls).toHaveLength(2);

    const down = transport([res(503, "down")]);
    const last = await down.t.request<RawResponse>(GQL, { parse: "raw" });
    expect(last).toMatchObject({ status: 503, text: "down" });
    expect(down.calls).toHaveLength(4); // the first try + 3 retries
  });
});

describe("rateLimitSink", () => {
  it("gets the x-ratelimit-* headers; the shared budget's window doesn't", async () => {
    const seen: [RateLimitHeaders | null, number][] = [];
    const { t } = transport([res(200, "{}", rateHeaders)]);
    const before = t.budget.status();
    await t.request(GQL, {
      parse: "raw",
      rateLimitSink: (h, status) => seen.push([h, status]),
    });
    expect(seen).toEqual([
      [{ used: 128, remaining: 472, resetSeconds: 38 }, 200],
    ]);
    const after = t.budget.status();
    expect(after.fromHeaders).toBe(false);
    expect(after.limit).toBe(before.limit);
  });

  it("is told about responses without headers too", async () => {
    const seen: [RateLimitHeaders | null, number][] = [];
    const { t } = transport([res(403, "<html>")]);
    await t.request(GQL, {
      parse: "raw",
      rateLimitSink: (h, status) => seen.push([h, status]),
    });
    expect(seen).toEqual([[null, 403]]);
  });

  it("a 429 goes to the sink alone: the shared budget isn't paused or resized", async () => {
    const seen: [RateLimitHeaders | null, number][] = [];
    const { t } = transport([
      res(429, "{}", {
        "x-ratelimit-used": "600",
        "x-ratelimit-remaining": "0",
        "x-ratelimit-reset": "42",
      }),
    ]);
    const before = t.budget.status();
    const e: any = await t
      .request(GQL, {
        parse: "raw",
        priority: "background",
        rateLimitSink: (h, status) => seen.push([h, status]),
      })
      .catch((x) => x);
    // The request itself still fails as a rate limit, with gql-fed's reset.
    expect(e).toBeInstanceOf(RateLimitError);
    expect(e.retryAfterSeconds).toBe(42);
    expect(seen).toEqual([
      [{ used: 600, remaining: 0, resetSeconds: 42 }, 429],
    ]);
    expect(t.rateLimitedForSeconds()).toBe(0);
    expect(t.budget.status().limit).toBe(before.limit);
  });

  it("a 429 without a sink still pauses the shared budget", async () => {
    const { t } = transport([
      res(429, "{}", { "x-ratelimit-reset": "42" }, WWW),
    ]);
    await expect(
      t.request(WWW, { priority: "background" }),
    ).rejects.toBeInstanceOf(RateLimitError);
    expect(t.rateLimitedForSeconds()).toBe(42);
  });

  it("www keeps going at every priority after the app API's 429", async () => {
    const s = scripted([
      res(429, "{}", {
        "x-ratelimit-used": "600",
        "x-ratelimit-remaining": "0",
        "x-ratelimit-reset": "540",
      }),
      res(200, "{}", rateHeaders, WWW),
    ]);
    // No pacing between starts: the clock here doesn't move.
    const t = new RedditTransport(
      { fetchImpl: s.fetchImpl, delay: async () => {}, now: () => 0 },
      { budget: { visibleSpacingMs: 0, backgroundSpacingMs: 0 } },
    );
    await t
      .request(GQL, {
        method: "POST",
        parse: "raw",
        priority: "background",
        rateLimitSink: () => {},
      })
      .catch(() => undefined);
    for (const priority of ["interactive", "visible", "background"] as const)
      await expect(t.request(WWW, { priority })).resolves.toEqual({});
    expect(s.calls).toHaveLength(4);
  });

  it("a sink that throws changes nothing", async () => {
    const { t } = transport([res(200, '{"data":{}}')]);
    const raw = await t.request<RawResponse>(GQL, {
      parse: "raw",
      rateLimitSink: () => {
        throw new Error("boom");
      },
    });
    expect(raw.status).toBe(200);
  });
});

describe("idempotent: false", () => {
  it("never resends after a network error", async () => {
    const { t, calls } = transport([
      new Error("timeout"),
      res(200, '{"data":{}}'),
    ]);
    await expect(
      t.request(GQL, { method: "POST", parse: "raw", idempotent: false }),
    ).rejects.toBeInstanceOf(NetworkError);
    expect(calls).toHaveLength(1);
  });

  it("never resends after a 5xx", async () => {
    const raw = transport([res(502, "bad gateway"), res(200, "{}")]);
    const r = await raw.t.request<RawResponse>(GQL, {
      method: "POST",
      parse: "raw",
      idempotent: false,
    });
    expect(r.status).toBe(502);
    expect(raw.calls).toHaveLength(1);

    const json = transport([res(503, "{}"), res(200, "{}")]);
    await expect(
      json.t.request("/api/comment", { method: "POST", idempotent: false }),
    ).rejects.toMatchObject({ status: 503 });
    expect(json.calls).toHaveLength(1);
  });

  it("still retries a 429, which Reddit never ran", async () => {
    const { t, calls } = transport([
      res(429, "{}", { "Retry-After": "1" }),
      res(200, '{"data":{}}'),
    ]);
    const r = await t.request<RawResponse>(GQL, {
      method: "POST",
      parse: "raw",
      idempotent: false,
    });
    expect(r.status).toBe(200);
    expect(calls).toHaveLength(2);
  });

  it("is a resend by default (true)", async () => {
    const { t, calls } = transport([new Error("timeout"), res(200, "{}")]);
    await t.request(GQL, { method: "POST", parse: "raw" });
    expect(calls).toHaveLength(2);
  });
});

describe("resendOnTimeout: false", () => {
  it("fails a timeout at once, so the next route gets its turn", async () => {
    const { t, calls } = transport([
      new Error("Network request timed out"),
      res(200, "{}"),
    ]);
    await expect(
      t.request(GQL, { method: "POST", parse: "raw", resendOnTimeout: false }),
    ).rejects.toBeInstanceOf(NetworkError);
    expect(calls).toHaveLength(1);
  });

  it("still resends a connection that never got through", async () => {
    const { t, calls } = transport([
      new Error("Network request failed"),
      res(200, "{}"),
    ]);
    await t.request(GQL, {
      method: "POST",
      parse: "raw",
      resendOnTimeout: false,
    });
    expect(calls).toHaveLength(2);
  });
});

describe("other request options", () => {
  it("passes timeoutMs to the low-level fetch, and only when set", async () => {
    const { t, calls } = transport([res(200, "{}")]);
    await t.request(GQL, { parse: "raw", timeoutMs: 25_000 });
    await t.request("/x.json");
    expect(calls[0].timeoutMs).toBe(25_000);
    expect("timeoutMs" in calls[1]).toBe(false);
  });

  it("a write that needs a modhash and has none is a preflight: nothing sent", async () => {
    const { t, calls } = transport([res(200, "{}")]);
    const e = await t
      .request("https://www.reddit.com/api/vote", {
        method: "POST",
        requireAuth: true,
      })
      .catch((x) => x);
    expect(e).toBeInstanceOf(NotAuthenticatedError);
    expect(isPreflight(e)).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("a web page reached through a redirect is a redirected ParseError", async () => {
    const url = "https://old.reddit.com/r/pics/.json?limit=25";
    const { t } = transport([
      res(200, "<html>log in</html>", {}, "https://old.reddit.com/login/"),
    ]);
    const e = await t.request(url).catch((x) => x);
    expect(e).toBeInstanceOf(ParseError);
    expect(isRedirected(e)).toBe(true);
  });

  it("a web page at the URL asked for is not redirected (query aside)", async () => {
    const url = "https://www.reddit.com/api/vote?raw_json=1";
    const { t } = transport([
      res(200, "<html>blocked</html>", {}, "https://www.reddit.com/api/vote"),
    ]);
    const e = await t.request(url, { method: "POST" }).catch((x) => x);
    expect(e).toBeInstanceOf(ParseError);
    expect(isRedirected(e)).toBe(false);
  });

  it("Reddit's JS check in place of an answer is a refusal: nothing ran", async () => {
    const url = "https://www.reddit.com/api/comment";
    const stub = readFileSync(
      join(__dirname, "../__fixtures__/jsChallenge.html"),
      "utf8",
    );
    for (const [html, ran] of [
      [stub, false],
      ["<html>something else</html>", true],
    ] as const) {
      const { t } = transport([res(200, html, {}, url)]);
      const e = await t.request(url, { method: "POST" }).catch((x) => x);
      expect(e).toBeInstanceOf(ParseError);
      expect(writeMayFallThrough(e, false)).toBe(!ran);
    }
  });

  it("an at() view says its priority; the transport itself has none", () => {
    const { t } = transport([res(200, "{}")]);
    expect(t.priority).toBeUndefined();
    expect(t.at("background").priority).toBe("background");
    expect(t.at("visible").at("interactive").priority).toBe("interactive");
  });
});
