import { makeLemmyFetchJson, LemmyAdapter } from "../index";
import { sendMayHaveLanded } from "../../../app/outbox";
import {
  RequestBudget,
  RequestDeferredError,
  peekBudget,
  type RequestPriority,
} from "../../../core/requestBudget";
import type { FetchJson, FetchJsonInit } from "../lemmy-adapter";

/**
 * Lemmy through the per-instance request budget: one budget per instance,
 * coalesced GETs (per user), writes never shared, and a write's 429 (its own
 * Lemmy bucket) never stalls reading.
 */

const flush = () => new Promise<void>((r) => setImmediate(r));

function mockFetch(
  respond: (
    url: string,
    init: RequestInit,
  ) => { status: number; body?: unknown },
) {
  const calls: { url: string; init: RequestInit }[] = [];
  global.fetch = jest.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    await flush();
    const { status, body = {} } = respond(url, init);
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: () => null },
      json: async () => body,
      clone: () => ({ json: async () => body }),
    };
  }) as unknown as typeof fetch;
  return calls;
}

const realFetch = global.fetch;
afterEach(() => {
  global.fetch = realFetch;
});

describe("Lemmy request budget", () => {
  it("coalesces identical GETs as the same user, not across users", async () => {
    const calls = mockFetch(() => ({ status: 200, body: { posts: [] } }));
    const f = makeLemmyFetchJson();
    const url = "https://lemmy.world/api/v3/post/list?sort=Hot";
    const auth = { headers: { Authorization: "Bearer A" } };
    await Promise.all([
      f(url, auth),
      f(url, auth),
      f(url, { headers: { Authorization: "Bearer B" } }),
    ]);
    expect(calls).toHaveLength(2);
    expect(peekBudget("lemmy:lemmy.world")?.status().coalesced).toBe(1);
  });

  it("never shares a write", async () => {
    const calls = mockFetch(() => ({ status: 200 }));
    const f = makeLemmyFetchJson();
    const post: FetchJsonInit = { method: "POST", body: "{}" };
    await Promise.all([
      f("https://lemmy.world/api/v3/post/like", post),
      f("https://lemmy.world/api/v3/post/like", post),
    ]);
    expect(calls).toHaveLength(2);
  });

  it("a write's 429 doesn't pause reads; a read's 429 holds background work", async () => {
    let limited = true;
    mockFetch(() => ({ status: limited ? 429 : 200 }));
    const f = makeLemmyFetchJson();
    await expect(
      f("https://lemmy.world/api/v3/comment", { method: "POST", body: "{}" }),
    ).rejects.toMatchObject({ code: "RATE_LIMITED" });
    expect(peekBudget("lemmy:lemmy.world")!.pausedForSeconds()).toBe(0);

    await expect(
      f("https://lemmy.world/api/v3/post/list"),
    ).rejects.toMatchObject({ code: "RATE_LIMITED" });
    expect(peekBudget("lemmy:lemmy.world")!.pausedForSeconds()).toBe(30);
    await expect(
      f("https://lemmy.world/api/v3/community/list", {
        priority: "background",
      }),
    ).rejects.toBeInstanceOf(RequestDeferredError);
    // Interactive reads still probe straight away; success lifts the pause.
    limited = false;
    await expect(f("https://lemmy.world/api/v3/site")).resolves.toEqual({});
    expect(peekBudget("lemmy:lemmy.world")!.pausedForSeconds()).toBe(0);
  });

  it("a timeout reads as one, so a write knows it may have landed", async () => {
    const send = (message: string) => {
      global.fetch = jest.fn(async () => {
        throw new TypeError(message);
      }) as never;
      return makeLemmyFetchJson()("https://lemmy.world/api/v3/comment", {
        method: "POST",
        body: "{}",
      }).catch((e: unknown) => e);
    };
    const slow = await send("Network request timed out");
    expect(slow).toMatchObject({ code: "NETWORK" });
    expect(sendMayHaveLanded(slow)).toBe(true);
    expect(sendMayHaveLanded(await send("Network request failed"))).toBe(false);
  });

  it("one budget per instance: a pause on one leaves another alone", async () => {
    mockFetch((url) => ({ status: url.includes("lemmy.ml") ? 429 : 200 }));
    const f = makeLemmyFetchJson();
    await expect(f("https://lemmy.ml/api/v3/post/list")).rejects.toBeTruthy();
    expect(peekBudget("lemmy:lemmy.ml")!.pausedForSeconds()).toBeGreaterThan(0);
    await expect(
      f("https://lemmy.world/api/v3/post/list", { priority: "background" }),
    ).resolves.toEqual({});
  });

  it("0.19's own throttling, a 400 with a reason, is a rate limit too", async () => {
    mockFetch(() => ({ status: 400, body: { error: "rate_limit_error" } }));
    const f = makeLemmyFetchJson();
    await expect(
      f("https://lemmy.world/api/v3/user/validate_auth"),
    ).rejects.toMatchObject({ code: "RATE_LIMITED" });
    expect(peekBudget("lemmy:lemmy.world")!.pausedForSeconds()).toBe(30);
    // At launch that's no reason to sign anybody out.
    const adapter = new LemmyAdapter({ instance: "lemmy.world", fetchJson: f });
    await expect(
      adapter.restore({ source: "lemmy", jwt: "JWT" }),
    ).rejects.toMatchObject({ code: "RATE_LIMITED" });
  });

  it("an injected budget is used for its host", async () => {
    mockFetch(() => ({ status: 200 }));
    const mine = new RequestBudget({ label: "x", minSpacingMs: 0 });
    const f = makeLemmyFetchJson({ budgetFor: () => mine });
    await f("https://lemmy.world/api/v3/site");
    expect(mine.status().sent).toBe(1);
    expect(peekBudget("lemmy:lemmy.world")).toBeUndefined();
  });
});

describe("a post that's gone", () => {
  it.each([
    [400, "couldnt_find_post"],
    [400, "couldnt_find_object"],
    [404, "couldnt_find_community"],
  ])("is not found, whatever status says so (%s %s)", async (status, error) => {
    mockFetch(() => ({ status, body: { error } }));
    // Not "check your connection", which is what a bare 400 reads as.
    await expect(
      makeLemmyFetchJson()("https://lemmy.world/api/v3/post?id=9"),
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: `Lemmy: ${error}`, // writeErrors.ts words it from this
    });
  });

  it("any other 400 is still the request's", async () => {
    mockFetch(() => ({ status: 400, body: { error: "invalid_url" } }));
    await expect(
      makeLemmyFetchJson()("https://lemmy.world/api/v3/post?id=9"),
    ).rejects.toMatchObject({ code: "NETWORK", status: 400 });
  });
});

describe("LemmyAdapter.withPriority", () => {
  it("tags every request from the view and shares the adapter's state", async () => {
    const seen: (RequestPriority | undefined)[] = [];
    const fetchJson: FetchJson = jest.fn(async (_url, init) => {
      seen.push(init?.priority);
      return { posts: [] };
    });
    const adapter = new LemmyAdapter({ instance: "lemmy.world", fetchJson });
    const bg = adapter.withPriority("background");
    await bg.getFeed({}, { limit: 5 });
    await adapter.getFeed({}, { limit: 5 });
    expect(seen).toEqual(["background", undefined]);
    expect(bg.account).toBe(adapter.account);
  });
});
