import { makeLemmyFetchJson, LemmyAdapter } from "../index";
import { lid } from "../mappers";
import {
  drainOutbox,
  enqueueComment,
  listOutbox,
  MAY_HAVE_POSTED,
  sendMayHaveLanded,
} from "../../../app/outbox";

/**
 * A Lemmy server that is slow, silent or briefly gone: how long Janus waits,
 * what it asks again, and what it must never send twice.
 */

type Answer = { status: number; body?: unknown } | "never";

function mockFetch(respond: (url: string, nth: number) => Answer) {
  const calls: { url: string; signal?: AbortSignal | null }[] = [];
  global.fetch = jest.fn((url: string, init: RequestInit) => {
    calls.push({ url, signal: init.signal });
    const answer = respond(url, calls.length);
    return new Promise((resolve, reject) => {
      init.signal?.addEventListener("abort", () => {
        const e = new Error("Aborted");
        e.name = "AbortError";
        reject(e);
      });
      if (answer === "never") return;
      const { status, body = {} } = answer;
      resolve({
        ok: status < 300,
        status,
        headers: { get: () => null },
        json: async () => body,
        clone: () => ({ json: async () => body }),
      });
    });
  }) as unknown as typeof fetch;
  return calls;
}

const API = "https://lemmy.world/api/v3";
/** The error, or undefined while it's still waiting. */
function outcome(p: Promise<unknown>) {
  const seen: { error?: unknown; value?: unknown } = {};
  p.then(
    (v) => (seen.value = v),
    (e) => (seen.error = e),
  );
  return seen;
}

const realFetch = global.fetch;
beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  jest.useRealTimers();
  global.fetch = realFetch;
});

describe("Lemmy requests give up", () => {
  it("a read after 15 s, saying which server and that it timed out", async () => {
    const calls = mockFetch(() => "never");
    const got = outcome(makeLemmyFetchJson()(`${API}/post/list?sort=Hot`));
    await jest.advanceTimersByTimeAsync(14_000);
    expect(got.error).toBeUndefined();
    await jest.advanceTimersByTimeAsync(1_500);
    expect(got.error).toMatchObject({
      code: "NETWORK",
      message: "lemmy.world timed out.",
    });
    // The request itself is dropped too, freeing its connection.
    expect(calls[0].signal?.aborted).toBe(true);
  });

  it.each(["comment/list?post_id=1", "site"])(
    "%s gets a minute: it can be megabytes",
    async (path) => {
      mockFetch(() => "never");
      const got = outcome(makeLemmyFetchJson()(`${API}/${path}`));
      await jest.advanceTimersByTimeAsync(55_000);
      expect(got.error).toBeUndefined();
      await jest.advanceTimersByTimeAsync(6_000);
      expect(got.error).toMatchObject({ message: "lemmy.world timed out." });
    },
  );

  it("time spent waiting for a turn doesn't count", async () => {
    // Six at a time per instance: the seventh starts when they give up.
    mockFetch(() => "never");
    const f = makeLemmyFetchJson();
    for (let i = 0; i < 6; i++) outcome(f(`${API}/community?id=${i}`));
    const seventh = outcome(f(`${API}/community?id=7`));
    await jest.advanceTimersByTimeAsync(20_000);
    expect(global.fetch).toHaveBeenCalledTimes(7);
    expect(seventh.error).toBeUndefined();
    await jest.advanceTimersByTimeAsync(12_000);
    expect(seventh.error).toMatchObject({ message: "lemmy.world timed out." });
  });

  it("the caller cancelling still reads as that", async () => {
    mockFetch(() => "never");
    const ctrl = new AbortController();
    const got = outcome(
      makeLemmyFetchJson()(`${API}/post/list`, { signal: ctrl.signal }),
    );
    await jest.advanceTimersByTimeAsync(1_000);
    ctrl.abort();
    await jest.advanceTimersByTimeAsync(0);
    expect(got.error).toMatchObject({ name: "AbortError" });
  });

  it("a slow body counts as well as a slow start", async () => {
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: () => new Promise(() => {}),
    })) as unknown as typeof fetch;
    const got = outcome(makeLemmyFetchJson()(`${API}/post/list`));
    await jest.advanceTimersByTimeAsync(16_000);
    expect(got.error).toMatchObject({ message: "lemmy.world timed out." });
  });
});

describe("a gateway error (502, 503, 504)", () => {
  it("on a read is asked once more", async () => {
    const calls = mockFetch((_url, nth) =>
      nth === 1 ? { status: 502 } : { status: 200, body: { posts: [] } },
    );
    const got = outcome(makeLemmyFetchJson()(`${API}/post/list`));
    await jest.advanceTimersByTimeAsync(1_000);
    expect(got.value).toEqual({ posts: [] });
    expect(calls).toHaveLength(2);
  });

  it("twice in a row is the answer", async () => {
    const calls = mockFetch(() => ({ status: 503 }));
    const got = outcome(makeLemmyFetchJson()(`${API}/post/list`));
    await jest.advanceTimersByTimeAsync(5_000);
    expect(got.error).toMatchObject({ code: "NETWORK", status: 503 });
    expect(calls).toHaveLength(2);
  });

  it("on a write is never sent again", async () => {
    const calls = mockFetch(() => ({ status: 504 }));
    const got = outcome(
      makeLemmyFetchJson()(`${API}/comment`, { method: "POST", body: "{}" }),
    );
    await jest.advanceTimersByTimeAsync(5_000);
    expect(got.error).toMatchObject({ code: "NETWORK", status: 504 });
    expect(calls).toHaveLength(1);
  });
});

describe("a reply the server was too slow to answer", () => {
  it("may have landed", async () => {
    mockFetch(() => "never");
    const got = outcome(
      makeLemmyFetchJson()(`${API}/comment`, { method: "POST", body: "{}" }),
    );
    await jest.advanceTimersByTimeAsync(25_000);
    expect(got.error).toBeUndefined();
    await jest.advanceTimersByTimeAsync(6_000);
    expect(sendMayHaveLanded(got.error)).toBe(true);
  });

  it("isn't posted again by the outbox on its own", async () => {
    const calls = mockFetch(() => "never");
    const adapter = new LemmyAdapter({
      instance: "lemmy.world",
      fetchJson: makeLemmyFetchJson(),
      jwt: "JWT",
    });
    const postId = lid("lemmy.world", "post", 1);
    enqueueComment({ postId, parentId: postId, markdown: "hi", postTitle: "" });
    const first = drainOutbox(() => adapter);
    await jest.advanceTimersByTimeAsync(31_000);
    await expect(first).resolves.toMatchObject({ sent: 0, failed: 1 });
    expect(listOutbox()[0].error).toBe(MAY_HAVE_POSTED);

    const later = drainOutbox(() => adapter, "auto", Date.now() + 86_400_000);
    await jest.advanceTimersByTimeAsync(31_000);
    await later;
    expect(calls).toHaveLength(1);
  });
});
