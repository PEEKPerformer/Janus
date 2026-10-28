import {
  RedditTransport,
  LowLevelFetch,
  HttpResponse,
  HttpRequest,
  isRetryableStatus,
  parseRetryAfter,
  errorForStatus,
} from "../transport";
import {
  NotAuthenticatedError,
  ParseError,
  RateLimitError,
  NotFoundError,
  ForbiddenError,
  NetworkError,
  type RateLimitInfo,
} from "../../../core/errors";

function res(
  status: number,
  jsonBody: unknown = {},
  headers: Record<string, string> = {},
): HttpResponse {
  const lower: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) lower[k.toLowerCase()] = v;
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: String(status),
    url: "https://www.reddit.com/x.json",
    headers: { get: (n) => lower[n.toLowerCase()] ?? null },
    text: async () => JSON.stringify(jsonBody),
    json: async () => jsonBody as never,
  };
}

function scripted(responses: HttpResponse[]) {
  const calls: HttpRequest[] = [];
  const fn: LowLevelFetch = async (_url, req) => {
    calls.push(req);
    return responses[Math.min(calls.length - 1, responses.length - 1)];
  };
  return { fn, calls };
}

function recordingDelay() {
  const delays: number[] = [];
  return { delays, delay: async (ms: number) => void delays.push(ms) };
}

const tick = () => new Promise<void>((r) => setImmediate(r));

describe("transport pure helpers", () => {
  it("classifies retryable statuses", () => {
    expect(isRetryableStatus(429)).toBe(true);
    expect(isRetryableStatus(500)).toBe(true);
    expect(isRetryableStatus(503)).toBe(true);
    expect(isRetryableStatus(404)).toBe(false);
    expect(isRetryableStatus(200)).toBe(false);
  });

  it("parses Retry-After seconds", () => {
    expect(parseRetryAfter("3")).toBe(3);
    expect(parseRetryAfter("0")).toBe(0);
    expect(parseRetryAfter(null)).toBeUndefined();
    expect(parseRetryAfter("garbage")).toBeUndefined();
  });

  it("maps statuses to typed errors", () => {
    expect(errorForStatus(401)).toBeInstanceOf(NotAuthenticatedError);
    expect(errorForStatus(403)).toBeInstanceOf(ForbiddenError);
    expect(errorForStatus(404)).toBeInstanceOf(NotFoundError);
    expect(errorForStatus(429, 5)).toMatchObject({ retryAfterSeconds: 5 });
    expect(errorForStatus(500)).toBeInstanceOf(NetworkError);
  });
});

describe("RedditTransport", () => {
  it("throws NotAuthenticatedError before fetching when auth is required but missing", async () => {
    const { fn, calls } = scripted([res(200)]);
    const t = new RedditTransport({ fetchImpl: fn, userAgent: "test-ua" });
    await expect(
      t.request("/x.json", { requireAuth: true }),
    ).rejects.toBeInstanceOf(NotAuthenticatedError);
    expect(calls).toHaveLength(0);
  });

  it("returns parsed json and sets User-Agent + X-Modhash headers", async () => {
    const { fn, calls } = scripted([res(200, { hello: "world" })]);
    const t = new RedditTransport({ fetchImpl: fn, userAgent: "test-ua" });
    const out = await t.request<{ hello: string }>("/x.json", {
      auth: { modhash: "MH" },
    });
    expect(out).toEqual({ hello: "world" });
    expect(calls[0].headers["User-Agent"]).toBe("test-ua");
    expect(calls[0].headers["X-Modhash"]).toBe("MH");
    expect(calls[0].headers["Cache-Control"]).toBe("no-cache");
  });

  it("a 200 web page where JSON was expected is a ParseError (a route block)", async () => {
    const page: HttpResponse = {
      ...res(200),
      json: async () => JSON.parse("<!DOCTYPE html><html>log in</html>"),
    };
    const { fn } = scripted([page]);
    const t = new RedditTransport({ fetchImpl: fn, userAgent: "test-ua" });
    await expect(t.request("/x.json")).rejects.toBeInstanceOf(ParseError);
  });

  it("asks for Reddit's partial format on /svc/shreddit pages", async () => {
    const { fn, calls } = scripted([{ ...res(200), text: async () => "<p/>" }]);
    const t = new RedditTransport({ fetchImpl: fn, userAgent: "test-ua" });
    await t.request("https://www.reddit.com/svc/shreddit/search/?q=x", {
      parse: "text",
    });
    expect(calls[0].headers.Accept).toBe(
      "text/vnd.reddit.partial+html, text/html;q=0.9",
    );
  });

  it("retries on 429 then succeeds, with exponential backoff", async () => {
    const { fn, calls } = scripted([res(429), res(200, { ok: true })]);
    const { delays, delay } = recordingDelay();
    const t = new RedditTransport(
      { fetchImpl: fn, delay, userAgent: "test-ua" },
      { baseBackoffMs: 500 },
    );
    const out = await t.request("/x.json");
    expect(out).toEqual({ ok: true });
    expect(calls).toHaveLength(2);
    expect(delays).toEqual([500]); // base * 2^0
  });

  it("honors Retry-After over exponential backoff", async () => {
    const { fn } = scripted([res(429, {}, { "Retry-After": "2" }), res(200)]);
    const { delays, delay } = recordingDelay();
    const t = new RedditTransport({
      fetchImpl: fn,
      delay,
      userAgent: "test-ua",
    });
    await t.request("/x.json");
    expect(delays).toEqual([2000]);
  });

  it("throws RateLimitError after exhausting retries on persistent 429", async () => {
    const { fn, calls } = scripted([res(429)]);
    const { delays, delay } = recordingDelay();
    const t = new RedditTransport(
      { fetchImpl: fn, delay, userAgent: "test-ua" },
      { maxRetries: 2, baseBackoffMs: 100 },
    );
    await expect(t.request("/x.json")).rejects.toBeInstanceOf(RateLimitError);
    expect(calls).toHaveLength(3); // initial + 2 retries
    expect(delays).toEqual([100, 200]);
  });

  it("retries on 5xx then succeeds", async () => {
    const { fn, calls } = scripted([res(503), res(200, { ok: 1 })]);
    const { delay } = recordingDelay();
    const t = new RedditTransport({
      fetchImpl: fn,
      delay,
      userAgent: "test-ua",
    });
    expect(await t.request("/x.json")).toEqual({ ok: 1 });
    expect(calls).toHaveLength(2);
  });

  it("does NOT retry a 404 and throws NotFoundError", async () => {
    const { fn, calls } = scripted([res(404)]);
    const { delays, delay } = recordingDelay();
    const t = new RedditTransport({
      fetchImpl: fn,
      delay,
      userAgent: "test-ua",
    });
    await expect(t.request("/x.json")).rejects.toBeInstanceOf(NotFoundError);
    expect(calls).toHaveLength(1);
    expect(delays).toEqual([]);
  });

  it("urlencodes a form body and sets Content-Type", async () => {
    const { fn, calls } = scripted([res(200)]);
    const t = new RedditTransport({ fetchImpl: fn, userAgent: "test-ua" });
    await t.request("/api/vote", {
      method: "POST",
      body: { id: "t3_abc", dir: 1, skip: undefined },
    });
    expect(calls[0].method).toBe("POST");
    expect(calls[0].headers["Content-Type"]).toBe(
      "application/x-www-form-urlencoded",
    );
    expect(calls[0].body).toBe("id=t3_abc&dir=1"); // undefined skipped
  });

  it("fails fast (no inline wait) when Retry-After exceeds the cap", async () => {
    const { fn, calls } = scripted([
      res(429, {}, { "Retry-After": "600" }),
      res(200),
    ]);
    const { delays, delay } = recordingDelay();
    const t = new RedditTransport(
      { fetchImpl: fn, delay, userAgent: "test-ua", now: () => 1_000_000 },
      { maxRetryAfterMs: 15_000 },
    );
    await expect(t.request("/x.json")).rejects.toMatchObject({
      code: "RATE_LIMITED",
      retryAfterSeconds: 600,
    });
    expect(calls).toHaveLength(1); // no retry attempted
    expect(delays).toEqual([]); // and crucially: no 600s sleep
  });

  it("cooldown: after a hard 429, requests fail fast until the window passes", async () => {
    let clock = 0;
    const limited: (number | undefined)[] = [];
    const { fn, calls } = scripted([
      res(429, {}, { "Retry-After": "120" }),
      res(200, { ok: true }),
    ]);
    const { delay } = recordingDelay();
    const t = new RedditTransport(
      {
        fetchImpl: fn,
        delay,
        userAgent: "test-ua",
        now: () => clock,
        onRateLimited: (i) => limited.push(i.retryAfterSeconds),
      },
      { maxRetryAfterMs: 15_000 },
    );

    await expect(t.request("/x.json")).rejects.toBeInstanceOf(RateLimitError);
    expect(limited).toEqual([120]); // telemetry fired once

    // 5s in: still limited — fails fast WITHOUT touching the network.
    clock = 5_000;
    await expect(t.request("/x.json")).rejects.toMatchObject({
      code: "RATE_LIMITED",
      retryAfterSeconds: 115,
    });
    // Deferrable work waits for the window, never probes: dropped outright.
    await expect(
      t.request("/bg.json", { priority: "background" }),
    ).rejects.toMatchObject({ code: "RATE_LIMITED", deferred: true });
    expect(calls).toHaveLength(1);
    expect(t.rateLimitedForSeconds()).toBe(115);

    // 60s in: one interactive PROBE goes out; it succeeds, lifting the pause.
    clock = 60_000;
    expect(await t.request("/x.json")).toEqual({ ok: true });
    expect(calls).toHaveLength(2);
    expect(t.rateLimitedForSeconds()).toBe(0);
    expect(limited).toEqual([120]); // no duplicate telemetry
  });

  it("a probe that's 429'd again re-arms the pause (no inline retries)", async () => {
    let clock = 0;
    const { fn, calls } = scripted([
      res(429, {}, { "Retry-After": "120" }),
      res(429, {}, { "Retry-After": "120" }),
      res(200, { ok: true }),
    ]);
    const { delays, delay } = recordingDelay();
    const t = new RedditTransport(
      { fetchImpl: fn, delay, userAgent: "test-ua", now: () => clock },
      { maxRetryAfterMs: 15_000 },
    );
    await expect(t.request("/x.json")).rejects.toBeInstanceOf(RateLimitError);
    clock = 20_000;
    await expect(t.request("/x.json")).rejects.toBeInstanceOf(RateLimitError);
    expect(calls).toHaveLength(2); // the probe: one request, no retry
    expect(delays).toEqual([]);
    expect(t.rateLimitedForSeconds()).toBe(120); // re-armed from the probe
    clock = 25_000; // within the next probe interval: fail fast again
    await expect(t.request("/x.json")).rejects.toBeInstanceOf(RateLimitError);
    expect(calls).toHaveLength(2);
  });

  it("a background request never waits a 429 out inline", async () => {
    const { fn, calls } = scripted([res(429, {}, { "Retry-After": "2" })]);
    const { delays, delay } = recordingDelay();
    const t = new RedditTransport({ fetchImpl: fn, delay, userAgent: "u" });
    await expect(
      t.request("/x.json", { priority: "background" }),
    ).rejects.toBeInstanceOf(RateLimitError);
    expect(calls).toHaveLength(1);
    expect(delays).toEqual([]);
  });

  it("enters a default cooldown when exhausted 429s carry no Retry-After", async () => {
    let clock = 0;
    const { fn } = scripted([res(429)]);
    const { delay } = recordingDelay();
    const infos: RateLimitInfo[] = [];
    const t = new RedditTransport(
      {
        fetchImpl: fn,
        delay,
        userAgent: "test-ua",
        now: () => clock,
        onRateLimited: (i) => infos.push(i),
      },
      { maxRetries: 1, defaultCooldownMs: 60_000 },
    );
    await expect(t.request("/x.json")).rejects.toMatchObject({
      retryAfterSeconds: 60,
    });
    // Telemetry reports the cooldown actually entered, and that the server
    // gave no Retry-After (the 06-19/07-14 events had neither).
    expect(infos).toEqual([
      { retryAfterSeconds: undefined, cooldownSeconds: 60 },
    ]);
    expect(t.rateLimitedForSeconds()).toBe(60);
    clock = 61_000;
    expect(t.rateLimitedForSeconds()).toBe(0);
  });

  it("still waits out a SHORT Retry-After inline (under the cap)", async () => {
    const { fn, calls } = scripted([
      res(429, {}, { "Retry-After": "2" }),
      res(200, { ok: 1 }),
    ]);
    const { delays, delay } = recordingDelay();
    const t = new RedditTransport({
      fetchImpl: fn,
      delay,
      userAgent: "test-ua",
    });
    expect(await t.request("/x.json")).toEqual({ ok: 1 });
    expect(calls).toHaveLength(2);
    expect(delays).toEqual([2000]);
  });

  it("never exceeds the concurrency cap", async () => {
    let inFlight = 0;
    let maxObserved = 0;
    const gates: (() => void)[] = [];
    const fn: LowLevelFetch = async () => {
      inFlight++;
      maxObserved = Math.max(maxObserved, inFlight);
      await new Promise<void>((r) => gates.push(r));
      inFlight--;
      return res(200, { done: true });
    };
    const t = new RedditTransport(
      { fetchImpl: fn, userAgent: "test-ua" },
      { maxConcurrency: 2 },
    );

    // Distinct URLs (identical GETs would coalesce into one request).
    const all = [0, 1, 2, 3].map((i) => t.request(`/x${i}.json`));
    await tick();
    await tick();
    expect(maxObserved).toBe(2); // only 2 reached fetch
    expect(gates).toHaveLength(2);

    // release the first two; the queued two then proceed
    gates.forEach((g) => g());
    await tick();
    await tick();
    gates.slice(2).forEach((g) => g());
    await Promise.all(all);
    expect(maxObserved).toBe(2); // cap never exceeded
  });

  it("coalesces identical in-flight GETs into one request (each caller gets its own copy)", async () => {
    const gates: (() => void)[] = [];
    const urls: string[] = [];
    const fn: LowLevelFetch = async (url) => {
      urls.push(url);
      await new Promise<void>((r) => gates.push(r));
      return res(200, { list: [1, 2] });
    };
    const t = new RedditTransport({ fetchImpl: fn, userAgent: "u" });
    const a = t.request<{ list: number[] }>("/same.json");
    const b = t.request<{ list: number[] }>("/same.json", {
      priority: "background",
    });
    const c = t.request("/other.json");
    await tick();
    gates.forEach((g) => g());
    const [ra, rb] = await Promise.all([a, b, c]);
    expect(urls).toEqual(["/same.json", "/other.json"]);
    expect(ra).toEqual(rb);
    ra.list.push(3); // the owner mutating its body…
    expect(rb.list).toEqual([1, 2]); // …never reaches the joiner
    expect(t.budget.status().coalesced).toBe(1);
  });

  it("never coalesces writes or requests carrying their own abort signal", async () => {
    const { fn, calls } = scripted([res(200, { ok: 1 })]);
    const t = new RedditTransport({ fetchImpl: fn, userAgent: "u" });
    const ctl = new AbortController();
    await Promise.all([
      t.request("/api/vote", { method: "POST", body: { id: "t3_a" } }),
      t.request("/api/vote", { method: "POST", body: { id: "t3_a" } }),
      t.request("/x.json", { signal: ctl.signal }),
      t.request("/x.json", { signal: ctl.signal }),
    ]);
    expect(calls).toHaveLength(4);
  });

  it("reads x-ratelimit-* headers into the budget", async () => {
    const clock = 0;
    const { fn } = scripted([
      res(
        200,
        { ok: 1 },
        {
          "x-ratelimit-used": "58",
          "x-ratelimit-remaining": "542.0",
          "x-ratelimit-reset": "300",
        },
      ),
    ]);
    const t = new RedditTransport({
      fetchImpl: fn,
      userAgent: "u",
      now: () => clock,
    });
    await t.request("/x.json");
    const s = t.budget.status();
    expect(s).toMatchObject({
      limit: 600,
      remaining: 542,
      used: 58,
      resetInSeconds: 300,
      fromHeaders: true,
    });
  });

  it("a 429's x-ratelimit-reset sets the pause when there's no Retry-After", async () => {
    const clock = 0;
    const infos: RateLimitInfo[] = [];
    const { fn } = scripted([
      res(429, {}, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "42" }),
    ]);
    const t = new RedditTransport(
      {
        fetchImpl: fn,
        userAgent: "u",
        now: () => clock,
        onRateLimited: (i) => infos.push(i),
        delay: async () => {},
      },
      { maxRetries: 0 },
    );
    await expect(t.request("/x.json")).rejects.toBeInstanceOf(RateLimitError);
    expect(t.rateLimitedForSeconds()).toBe(42);
    expect(infos).toEqual([
      { retryAfterSeconds: undefined, cooldownSeconds: 42 },
    ]);
  });

  it("at(priority) tags every request from the view", async () => {
    const { fn, calls } = scripted([res(200, { ok: 1 })]);
    const t = new RedditTransport({ fetchImpl: fn, userAgent: "u" });
    // Drain the budget below the background floor: background is refused,
    // interactive still goes.
    t.budget.observe({ remaining: 5, used: 95, resetSeconds: 60 });
    await expect(t.at("background").request("/a.json")).rejects.toMatchObject({
      deferred: true,
    });
    expect(calls).toHaveLength(0);
    expect(await t.at("interactive").request("/a.json")).toEqual({ ok: 1 });
    expect(calls).toHaveLength(1);
  });
});
