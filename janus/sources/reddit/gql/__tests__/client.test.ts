import {
  isConnectivityError,
  NetworkError,
  SessionSwitchError,
} from "../../../../core/errors";
import { RequestDeferredError } from "../../../../core/requestBudget";
import { rid } from "../../mappers/shared";
import { isPreflight, isRefused, isUpstream } from "../../routeMarks";
import {
  RedditTransport,
  type HttpRequest,
  type HttpResponse,
} from "../../transport";
import { GqlClient } from "../client";
import type { GqlEvent } from "../context";
import {
  GqlAuthError,
  GqlForbiddenError,
  GqlHashError,
  GqlSchemaError,
} from "../errors";
import {
  __resetGqlRegistryForTests,
  gqlOperation,
  gqlRegistryStatus,
  markHashDead,
  setGqlOverrides,
} from "../operations";
import { GqlRateWindow } from "../rateWindow";
import { loadGqlFixture } from "../testing/fixtures";
import { testJwt } from "../testing/jwt";
import { WebTokenManager, type WebToken } from "../token";

beforeEach(() => __resetGqlRegistryForTests());

const NOW = 1_793_207_600_000;
const jwt = (claims: Record<string, unknown>) =>
  testJwt({ exp: NOW / 1000 + 86_400, iat: NOW / 1000, ...claims });
const GUEST_TOKEN = jwt({ sub: "loid", lid: "t2_1abc2def3g" });
const LOID = "0000000001abc2def3g.2.1793207000000.sig";
const USER_TOKEN = jwt({ sub: "user", lid: "t2_me" });
const SESSION = testJwt({ sub: "t2_me" });
const MINTED = JSON.parse(loadGqlFixture("SvcShredditToken-guest")).token;

const GUEST = { id: rid("user", "__guest__"), isGuest: true };
const ME = { id: rid("user", "me"), isGuest: false };

type Reply = {
  file?: string;
  body?: unknown;
  status?: number;
  headers?: Record<string, string>;
  /** The low-level fetch fails with this instead of answering. */
  error?: Error;
};
type GqlBody = { operationName: string; variables: any; extensions: any };

/**
 * gql-fed and www's token mint over a cookie jar, behind a real transport,
 * token manager and window: only the network is fake.
 */
function fakeReddit(opts: {
  gql?: (body: GqlBody, n: number) => Reply;
  svc?: (n: number) => Reply;
  jar?: Record<string, string>;
  account?: { id: string; isGuest: boolean };
}) {
  const jar = new Map(
    Object.entries(opts.jar ?? { token_v2: GUEST_TOKEN, loid: LOID }),
  );
  const calls: { url: string; req: HttpRequest }[] = [];
  const events: GqlEvent[] = [];
  let clock = NOW;
  const svc = opts.svc ?? (() => ({ file: "SvcShredditToken-guest" }) as Reply);
  const gql = opts.gql ?? (() => ({ file: "GetSubredditRules-pics" }));

  const t = new RedditTransport({
    userAgent: "test-ua",
    delay: async () => {},
    now: () => clock,
    fetchImpl: async (url, req): Promise<HttpResponse> => {
      calls.push({ url, req });
      const n = calls.filter((c) => c.url === url).length - 1;
      const reply: Reply = url.includes("gql-fed")
        ? gql(JSON.parse(req.body!), n)
        : url.endsWith("/svc/shreddit/token")
          ? svc(n)
          : { status: 400, body: "Internal Server Error" };
      if (reply.error) throw reply.error;
      const status = reply.status ?? 200;
      const text =
        reply.file !== undefined
          ? loadGqlFixture(reply.file)
          : typeof reply.body === "string"
            ? reply.body
            : JSON.stringify(reply.body ?? {});
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(reply.headers ?? {}))
        headers[k.toLowerCase()] = v;
      return {
        ok: status >= 200 && status < 300,
        status,
        statusText: String(status),
        url,
        headers: { get: (n) => headers[n.toLowerCase()] ?? null },
        text: async () => text,
        json: async () => JSON.parse(text),
      };
    },
  });

  const account = opts.account ?? GUEST;
  const tokens = new WebTokenManager({
    webCookie: async (name) => jar.get(name),
    clearWebCookie: async (name) => {
      jar.delete(name);
    },
    account: () => account,
    now: () => clock,
  });
  const window = new GqlRateWindow(() => clock);
  const client = new GqlClient({
    tokens,
    window,
    loid: async () => jar.get("loid"),
    account: () => account,
    onEvent: (e) => events.push(e),
    now: () => clock,
  });
  const gqlCalls = () =>
    calls
      .filter((c) => c.url.includes("gql-fed"))
      .map((c) => ({
        ...(JSON.parse(c.req.body!) as GqlBody),
        headers: c.req.headers,
        timeoutMs: c.req.timeoutMs,
      }));
  return {
    t,
    client,
    window,
    jar,
    events,
    gqlCalls,
    mints: () => calls.filter((c) => c.url.includes("/svc/shreddit/")).length,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

const pics = { name: "pics" };

describe("GqlClient.run", () => {
  it("sends a persisted op the way gql-fed takes it", async () => {
    const r = fakeReddit({});
    const res = await r.client.run(r.t, "GetSubredditRules", pics);
    expect(res.errors).toEqual([]);
    expect(res.data.subredditInfoByName.__typename).toBe("Subreddit");
    const [call] = r.gqlCalls();
    expect(call).toMatchObject({
      operationName: "GetSubredditRules",
      variables: pics,
      extensions: {
        persistedQuery: {
          version: 1,
          sha256Hash: gqlOperation("GetSubredditRules").hash,
        },
      },
      timeoutMs: 25_000,
    });
    expect(call.headers).toMatchObject({
      Authorization: `Bearer ${GUEST_TOKEN}`,
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": "test-ua",
      // The jar's loid: this device's own rate bucket.
      "X-Reddit-Loid": LOID,
    });
    expect(r.mints()).toBe(0);
  });

  it("sends the backup's wire name and its own hash", async () => {
    const r = fakeReddit({});
    markHashDead(
      "SubredditInfoByName",
      gqlOperation("SubredditInfoByName").hash,
    );
    await r.client.run(r.t, "SubredditInfoByName", pics);
    expect(r.gqlCalls()[0]).toMatchObject({
      operationName: "SubredditInfoByName",
      extensions: {
        persistedQuery: {
          sha256Hash: gqlOperation("SubredditInfoByNameAmqx").hash,
        },
      },
    });
    expect(r.events).toEqual([
      {
        kind: "op",
        op: "SubredditInfoByName",
        outcome: "backup_used",
        code: "SubredditInfoByNameAmqx",
      },
    ]);
  });

  it("with no loid cookie, sends back the loid gql-fed named for this token", async () => {
    const lid = "t2_test";
    const r = fakeReddit({
      jar: { token_v2: jwt({ sub: "loid", lid }) },
      gql: () => ({
        file: "GetSubredditRules-pics",
        headers: { "x-reddit-loid": "00000000test.2.1793207000000.sig2" },
      }),
    });
    await r.client.run(r.t, "GetSubredditRules", pics);
    await r.client.run(r.t, "GetSubredditRules", pics);
    const [first, second] = r.gqlCalls();
    expect(first.headers["X-Reddit-Loid"]).toBeUndefined();
    expect(second.headers["X-Reddit-Loid"]).toBe(
      "00000000test.2.1793207000000.sig2",
    );
  });

  it("401 → a fresh token → one resend", async () => {
    const r = fakeReddit({
      gql: (_b, n) =>
        n === 0
          ? { status: 401, file: "GetSubredditRules-err-no-auth" }
          : { file: "GetSubredditRules-pics" },
    });
    const res = await r.client.run(r.t, "GetSubredditRules", pics);
    expect(res.data.subredditInfoByName).toBeTruthy();
    const calls = r.gqlCalls();
    expect(calls).toHaveLength(2);
    expect(calls[1].headers.Authorization).toBe(`Bearer ${MINTED}`);
    expect(r.mints()).toBe(1);
    // The jar's token was cleared so the mint couldn't hand it back.
    expect(r.jar.has("token_v2")).toBe(false);
  });

  it("403 edge page → a fresh token → one resend", async () => {
    const r = fakeReddit({
      gql: (_b, n) =>
        n === 0
          ? {
              status: 403,
              file: "GetSubredditRules-err-bad-token-cf.html",
              headers: { "content-type": "text/html; charset=utf-8" },
            }
          : { file: "GetSubredditRules-pics" },
    });
    await r.client.run(r.t, "GetSubredditRules", pics);
    expect(r.gqlCalls()).toHaveLength(2);
    expect(r.mints()).toBe(1);
  });

  it("a second refusal after the refresh is the answer (no loop)", async () => {
    const r = fakeReddit({
      gql: () => ({
        status: 403,
        file: "GetSubredditRules-err-bad-token-fastly.html",
      }),
    });
    const e = await r.client
      .run(r.t, "GetSubredditRules", pics)
      .catch((x) => x);
    expect(e).toBeInstanceOf(GqlForbiddenError);
    expect(e.reason).toBe("token_rejected");
    expect(isRefused(e)).toBe(true);
    expect(r.gqlCalls()).toHaveLength(2);
    expect(r.mints()).toBe(1);
  });

  it("403 for a token minted 10 s ago: edge_block after exactly one request", async () => {
    const r = fakeReddit({
      jar: {},
      gql: (_b, n) =>
        n === 0
          ? { file: "GetSubredditRules-pics" }
          : { status: 403, file: "GetSubredditRules-err-bad-token-cf.html" },
    });
    await r.client.run(r.t, "GetSubredditRules", pics);
    expect(r.mints()).toBe(1);
    r.advance(10_000);
    const e = await r.client
      .run(r.t, "GetSubredditRules", pics)
      .catch((x) => x);
    expect(e).toBeInstanceOf(GqlForbiddenError);
    expect(e.reason).toBe("edge_block");
    expect(isRefused(e)).toBe(true);
    expect(r.gqlCalls()).toHaveLength(2); // one per call
    expect(r.mints()).toBe(1);
    expect(r.events).toContainEqual({
      kind: "op",
      op: "GetSubredditRules",
      outcome: "edge_block",
    });
  });

  it("a 401 for a token minted just now is a refused GqlAuthError", async () => {
    const r = fakeReddit({
      jar: {},
      gql: () => ({ status: 401, file: "GetSubredditRules-err-no-auth" }),
    });
    const e = await r.client
      .run(r.t, "GetSubredditRules", pics)
      .catch((x) => x);
    expect(e).toBeInstanceOf(GqlAuthError);
    expect(isRefused(e)).toBe(true);
    expect(isPreflight(e)).toBe(false);
    expect(r.gqlCalls()).toHaveLength(1);
  });

  it("no new token to be had (mint failing): the 401 stands, as sent", async () => {
    const r = fakeReddit({
      svc: () => ({ status: 403, body: "<html>" }),
      gql: () => ({ status: 401, file: "GetSubredditRules-err-no-auth" }),
    });
    const e = await r.client
      .run(r.t, "GetSubredditRules", pics)
      .catch((x) => x);
    expect(e).toBeInstanceOf(GqlAuthError);
    expect(isRefused(e)).toBe(true);
    expect(isPreflight(e)).toBe(false);
    expect(r.gqlCalls()).toHaveLength(1);
  });

  it("Cloudflare's 1010 is a ua_block with no refresh", async () => {
    const r = fakeReddit({
      gql: () => ({
        status: 403,
        file: "GetSubredditRules-err-cf1010.excerpt",
      }),
    });
    const e = await r.client
      .run(r.t, "GetSubredditRules", pics)
      .catch((x) => x);
    expect(e).toBeInstanceOf(GqlForbiddenError);
    expect(e.reason).toBe("ua_block");
    expect(r.gqlCalls()).toHaveLength(1);
    expect(r.mints()).toBe(0);
    expect(r.events).toEqual([
      { kind: "op", op: "GetSubredditRules", outcome: "ua_block" },
    ]);
  });

  it("a retired hash is remembered: the next call sends nothing", async () => {
    const r = fakeReddit({
      gql: () => ({ file: "GetSubredditRules-err-unknown-hash" }),
    });
    const hash = gqlOperation("GetSubredditRules").hash;
    const e = await r.client
      .run(r.t, "GetSubredditRules", pics)
      .catch((x) => x);
    expect(e).toBeInstanceOf(GqlHashError);
    expect(isRefused(e)).toBe(true);
    expect(isPreflight(e)).toBe(false);
    expect(r.events).toEqual([
      {
        kind: "op",
        op: "GetSubredditRules",
        outcome: "hash_dead",
        code: hash.slice(0, 8),
      },
    ]);
    expect(gqlRegistryStatus().deadOps).toEqual([
      { op: "GetSubredditRules", hash8: hash.slice(0, 8) },
    ]);

    const again = await r.client
      .run(r.t, "GetSubredditRules", pics)
      .catch((x) => x);
    expect(again).toBeInstanceOf(GqlHashError);
    expect(isPreflight(again)).toBe(true);
    expect(r.gqlCalls()).toHaveLength(1);

    // A new hash from the remote file is live at once.
    const fresh = "a".repeat(64);
    setGqlOverrides({ hashes: { GetSubredditRules: fresh } });
    await r.client.run(r.t, "GetSubredditRules", pics).catch(() => undefined);
    expect(r.gqlCalls()[1].extensions.persistedQuery.sha256Hash).toBe(fresh);
  });

  it("a retired hash with a backup: exactly one backup request, then the backup only", async () => {
    const primary = gqlOperation("SubredditInfoByName").hash;
    const backup = gqlOperation("SubredditInfoByNameAmqx").hash;
    const r = fakeReddit({
      gql: (b) =>
        b.extensions.persistedQuery.sha256Hash === primary
          ? { file: "GetSubredditRules-err-unknown-hash" }
          : { file: "SubredditInfoByName-pics" },
    });
    const res = await r.client.run(r.t, "SubredditInfoByName", pics);
    expect(res.data.subredditInfoByName.name).toBe("pics");
    const hashes = () =>
      r.gqlCalls().map((c) => c.extensions.persistedQuery.sha256Hash);
    expect(hashes()).toEqual([primary, backup]);
    expect(r.events.map((e) => e.outcome)).toEqual([
      "hash_dead",
      "backup_used",
    ]);
    await r.client.run(r.t, "SubredditInfoByName", pics);
    expect(hashes()).toEqual([primary, backup, backup]);
  });

  it("tries the backup for a write too (a retired hash ran nothing)", async () => {
    const r = fakeReddit({
      account: ME,
      jar: { token_v2: USER_TOKEN, reddit_session: SESSION },
      gql: (b) =>
        b.extensions.persistedQuery.sha256Hash ===
        gqlOperation("CreateComment").hash
          ? { file: "GetSubredditRules-err-unknown-hash" }
          : { body: { data: { createComment: { ok: true } } } },
    });
    const res = await r.client.run(r.t, "CreateComment", { input: {} });
    expect(res.data.createComment.ok).toBe(true);
    expect(r.gqlCalls().map((c) => c.operationName)).toEqual([
      "CreateComment",
      "CreateComment",
    ]);
  });

  it("when the backup is retired too, both are remembered", async () => {
    const r = fakeReddit({
      gql: () => ({ file: "GetSubredditRules-err-unknown-hash" }),
    });
    const e = await r.client
      .run(r.t, "SubredditInfoByName", pics)
      .catch((x) => x);
    expect(e).toBeInstanceOf(GqlHashError);
    expect(r.gqlCalls()).toHaveLength(2);
    expect(
      gqlRegistryStatus()
        .deadOps.map((d) => d.op)
        .sort(),
    ).toEqual(["SubredditInfoByName", "SubredditInfoByNameAmqx"]);
  });

  it("an op switched off doesn't hand over to its backup: off means off", async () => {
    const r = fakeReddit({});
    setGqlOverrides({ off: ["SubredditInfoByName"] });
    const e = await r.client
      .run(r.t, "SubredditInfoByName", pics)
      .catch((x) => x);
    expect(e).toBeInstanceOf(GqlHashError);
    expect(isPreflight(e)).toBe(true);
    expect(r.gqlCalls()).toHaveLength(0);
    expect(r.events).toEqual([]);
    // The backup itself is still usable when asked for by name.
    await r.client.run(r.t, "SubredditInfoByNameAmqx", pics);
    expect(r.gqlCalls()).toHaveLength(1);
  });

  it("an op switched off sends nothing; noBackup keeps its backup out of it", async () => {
    const r = fakeReddit({});
    setGqlOverrides({ off: ["GetSubredditRules", "SubredditInfoByName"] });
    const off = await r.client
      .run(r.t, "GetSubredditRules", pics)
      .catch((x) => x);
    expect(off).toBeInstanceOf(GqlHashError);
    expect(isPreflight(off)).toBe(true);
    const e = await r.client
      .run(r.t, "SubredditInfoByName", pics, { noBackup: true })
      .catch((x) => x);
    expect(isPreflight(e)).toBe(true);
    expect(r.gqlCalls()).toHaveLength(0);
  });

  it("the window's floor: background is deferred before sending, interactive goes", async () => {
    const r = fakeReddit({});
    r.window.observe(
      "cf",
      { used: 500, remaining: 100, resetSeconds: 300 },
      200,
    );
    const e = await r.client
      .run(r.t.at("background"), "GetSubredditRules", pics)
      .catch((x) => x);
    expect(e).toBeInstanceOf(RequestDeferredError);
    expect(e.retryAfterSeconds).toBe(300);
    expect(isPreflight(e)).toBe(true);
    const asked = await r.client
      .run(r.t, "GetSubredditRules", pics, { priority: "background" })
      .catch((x) => x);
    expect(asked).toBeInstanceOf(RequestDeferredError);
    expect(r.gqlCalls()).toHaveLength(0);

    await r.client.run(r.t.at("visible"), "GetSubredditRules", pics);
    await r.client.run(r.t.at("interactive"), "GetSubredditRules", pics);
    await r.client.run(r.t, "GetSubredditRules", pics);
    expect(r.gqlCalls()).toHaveLength(3);
  });

  it("sends at the transport view's priority", async () => {
    const r = fakeReddit({});
    const spy = jest.spyOn(r.t, "request");
    await r.client.run(r.t.at("visible"), "GetSubredditRules", pics);
    const gql = spy.mock.calls.find(([url]) => url.includes("gql-fed"));
    expect(gql?.[1]?.priority).toBe("visible");
  });

  it("feeds gql-fed's rate headers to its window, not the shared budget", async () => {
    const r = fakeReddit({
      gql: () => ({
        file: "GetSubredditRules-pics",
        headers: {
          "x-ratelimit-used": "590",
          "x-ratelimit-remaining": "10.0",
          "x-ratelimit-reset": "120",
        },
      }),
    });
    await r.client.run(r.t, "GetSubredditRules", pics);
    expect(r.window.status()).toEqual([
      { host: "cf", limit: 600, remaining: 10, resetInSec: 120 },
    ]);
    expect(r.t.budget.status().fromHeaders).toBe(false);
    const e = await r.client
      .run(r.t.at("visible"), "GetSubredditRules", pics)
      .catch((x) => x);
    expect(e).toBeInstanceOf(RequestDeferredError);
  });

  it("never resends a write that creates something", async () => {
    const r = fakeReddit({
      account: ME,
      jar: { token_v2: USER_TOKEN, reddit_session: SESSION },
      gql: () => ({ status: 502, body: "bad gateway" }),
    });
    const e = await r.client
      .run(r.t, "CreateComment", { input: {} })
      .catch((x) => x);
    expect(e).toBeInstanceOf(NetworkError);
    expect(e.status).toBe(502);
    const calls = r.gqlCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0].timeoutMs).toBe(20_000);

    // A query (or an idempotent write) is resent as before.
    const q = fakeReddit({
      gql: (_b, n) =>
        n === 0 ? { status: 502 } : { file: "GetSubredditRules-pics" },
    });
    await q.client.run(q.t, "GetSubredditRules", pics);
    expect(q.gqlCalls()).toHaveLength(2);
  });

  it("a query that times out is a backend failure: the read moves on", async () => {
    const timedOut = new TypeError("Network request timed out");
    const r = fakeReddit({ gql: () => ({ error: timedOut }) });
    const e = await r.client
      .run(r.t, "GetSubredditRules", pics)
      .catch((x) => x);
    expect(e).toBeInstanceOf(NetworkError);
    expect(e.message).toBe("Reddit's app API timed out.");
    expect(e.status).toBe(504);
    expect(isUpstream(e)).toBe(true);
    expect(isConnectivityError(e)).toBe(false);

    // The token step of a query counts too.
    const mint = fakeReddit({ jar: {}, svc: () => ({ error: timedOut }) });
    const m = await mint.client
      .run(mint.t, "GetSubredditRules", pics)
      .catch((x) => x);
    expect(m.status).toBe(504);
    expect(isUpstream(m)).toBe(true);
  });

  it("a connection that failed outright stays a connectivity error", async () => {
    const r = fakeReddit({
      gql: () => ({ error: new TypeError("Network request failed") }),
    });
    const e = await r.client
      .run(r.t, "GetSubredditRules", pics)
      .catch((x) => x);
    expect(e).toBeInstanceOf(NetworkError);
    expect(e.status).toBeUndefined();
    expect(isUpstream(e)).toBe(false);
    expect(isConnectivityError(e)).toBe(true);
  });

  it("a write that times out stays as it was: it may have landed", async () => {
    const r = fakeReddit({
      account: ME,
      jar: { token_v2: USER_TOKEN, reddit_session: SESSION },
      gql: () => ({ error: new TypeError("Network request timed out") }),
    });
    const e = await r.client
      .run(r.t, "CreateComment", { input: {} })
      .catch((x) => x);
    expect(e).toBeInstanceOf(NetworkError);
    expect(e.message).toBe("Network request timed out");
    expect(e.status).toBeUndefined();
    expect(isUpstream(e)).toBe(false);
    expect(r.gqlCalls()).toHaveLength(1);
  });

  it("a vote that times out isn't held for three more: once, and on to www", async () => {
    const r = fakeReddit({
      account: ME,
      jar: { token_v2: USER_TOKEN, reddit_session: SESSION },
      gql: () => ({ error: new TypeError("Network request timed out") }),
    });
    const e = await r.client
      .run(r.t, "UpdatePostVoteState", { input: {} })
      .catch((x) => x);
    // Harmless to repeat, so the next route gets it. Should that refuse, it's
    // a lost connection to the vote's caller, which sends it later.
    expect(isUpstream(e)).toBe(true);
    expect(isConnectivityError(e)).toBe(true);
    expect(r.gqlCalls()).toHaveLength(1);
  });

  it("refuses a guest a signed-in op with nothing sent, token mint included", async () => {
    const r = fakeReddit({ jar: {} });
    const e = await r.client.run(r.t, "GetAccount", {}).catch((x) => x);
    expect(e).toBeInstanceOf(GqlAuthError);
    expect(isPreflight(e)).toBe(true);
    expect(r.gqlCalls()).toHaveLength(0);
    expect(r.mints()).toBe(0);
  });

  it("expectUser sends a signed-in op while the adapter is still the guest", async () => {
    const r = fakeReddit({
      jar: { reddit_session: SESSION },
      svc: () => ({ body: { token: USER_TOKEN } }),
      gql: () => ({
        body: { data: { identity: { redditor: { id: "t2_me", name: "me" } } } },
      }),
    });
    const res = await r.client.run(r.t, "GetAccount", {}, { expectUser: true });
    expect(res.data.identity.redditor.name).toBe("me");
    expect(r.gqlCalls()[0].headers.Authorization).toBe(`Bearer ${USER_TOKEN}`);
  });

  it("no identity for a token from the jar: a fresh token is asked before it's over", async () => {
    const stale = jwt({ sub: "user", lid: "t2_me", jti: "old" });
    const nobody = { file: "GetAccount-guest" };
    const me = {
      body: { data: { identity: { redditor: { id: "t2_me", name: "me" } } } },
    };
    const jar = {
      reddit_session: SESSION,
      token_v2: stale,
      loid: LOID,
      csrf_token: "c",
    };
    const svc = () => ({ body: { token: USER_TOKEN } });
    const run = (r: ReturnType<typeof fakeReddit>) =>
      r.client.run(r.t, "GetAccount", {}, { expectUser: true });

    const r = fakeReddit({ jar, svc, gql: (_b, n) => (n === 0 ? nobody : me) });
    expect((await run(r)).data.identity.redditor.name).toBe("me");
    expect(r.gqlCalls().map((c) => c.headers.Authorization)).toEqual([
      `Bearer ${stale}`,
      `Bearer ${USER_TOKEN}`,
    ]);

    // The same word on a new token is Reddit's last: no third request.
    const over = fakeReddit({ jar, svc, gql: () => nobody });
    await expect(run(over)).rejects.toBeInstanceOf(GqlAuthError);
    expect(over.gqlCalls()).toHaveLength(2);
    expect(over.mints()).toBe(1);
  });

  it("an account's request carries no loid: the jar's may be another's", async () => {
    const r = fakeReddit({
      jar: { reddit_session: SESSION, loid: LOID, csrf_token: "c" },
      svc: () => ({ body: { token: USER_TOKEN } }),
      gql: () => ({
        body: { data: { identity: { redditor: { id: "t2_me", name: "me" } } } },
      }),
    });
    await r.client.run(r.t, "GetAccount", {}, { expectUser: true });
    expect(r.gqlCalls()[0].headers["X-Reddit-Loid"]).toBeUndefined();
  });

  it("classifies the answer (a 400 for a bad variable)", async () => {
    const r = fakeReddit({
      gql: () => ({ status: 400, file: "GetSubredditRules-err-wrong-type" }),
    });
    const e = await r.client
      .run(r.t, "GetSubredditRules", { name: 123 })
      .catch((x) => x);
    expect(e).toBeInstanceOf(GqlSchemaError);
    expect(e.reason).toBe("bad_variables");
    expect(r.events).toEqual([
      {
        kind: "op",
        op: "GetSubredditRules",
        outcome: "schema_error",
        code: "bad_variables",
      },
    ]);
  });

  it("reports each op, outcome and code once", async () => {
    const r = fakeReddit({
      gql: () => ({
        body: {
          data: { subredditInfoByName: { __typename: "Subreddit" } },
          errors: [{ message: "one field failed" }],
        },
      }),
    });
    const res = await r.client.run(r.t, "GetSubredditRules", pics);
    expect(res.errors).toHaveLength(1);
    await r.client.run(r.t, "GetSubredditRules", pics);
    const seen: GqlEvent[] = [];
    await r.client.run(r.t, "GetSubredditRules", pics, {
      onEvent: (e) => seen.push(e),
    });
    expect(r.events).toEqual([
      { kind: "op", op: "GetSubredditRules", outcome: "partial_data" },
    ]);
    expect(seen).toEqual([]);
  });

  it("sends a call's events to its own sink", async () => {
    const r = fakeReddit({
      gql: () => ({ file: "GetSubredditRules-err-unknown-hash" }),
    });
    const seen: GqlEvent[] = [];
    await r.client
      .run(r.t, "GetSubredditRules", pics, { onEvent: (e) => seen.push(e) })
      .catch(() => undefined);
    expect(seen.map((e) => e.outcome)).toEqual(["hash_dead"]);
    expect(r.events).toEqual([]);
  });
});

describe("the token an op goes out with", () => {
  /**
   * A client whose token manager hands out `token` as if it had checked it,
   * and says whether it is from the current session.
   */
  function handing(
    token: Partial<WebToken>,
    opts: {
      current?: boolean;
      account?: { id: string; isGuest: boolean };
    } = {},
  ) {
    const r = fakeReddit({
      account: opts.account ?? ME,
      gql: (b) =>
        b.operationName === "GetSubredditRules"
          ? { file: "GetSubredditRules-pics" }
          : { body: { data: { updatePostSaveState: { ok: true } } } },
    });
    const handed: WebToken = {
      value: USER_TOKEN,
      kind: "user",
      lid: "t2_me",
      expiresAt: NOW + 86_400_000,
      accountId: ME.id,
      epoch: 0,
      ...token,
    };
    const tokens = {
      get: async () => handed,
      refresh: async () => handed,
      isCurrent: () => opts.current ?? true,
    } as unknown as WebTokenManager;
    const client = new GqlClient({
      tokens,
      window: new GqlRateWindow(() => NOW),
      loid: async () => undefined,
      account: () => opts.account ?? ME,
    });
    return { ...r, client };
  }
  const saved = { input: { postId: "t3_0", saveState: "SAVED" } };

  it("a guest token never carries a write or a signed-in read", async () => {
    const r = handing({ value: GUEST_TOKEN, kind: "guest" });
    for (const [op, vars] of [
      ["UpdatePostSaveState", saved],
      ["GetAccount", {}],
    ] as const) {
      const e = await r.client.run(r.t, op, vars).catch((x) => x);
      expect(e).toBeInstanceOf(GqlAuthError);
      expect(isPreflight(e)).toBe(true);
    }
    expect(r.gqlCalls()).toHaveLength(0);
    // A read anyone may make still goes out with it.
    await r.client.run(r.t, "GetSubredditRules", pics);
    expect(r.gqlCalls()).toHaveLength(1);
  });

  it("a token from before the account changed is never sent", async () => {
    const r = handing({}, { current: false });
    for (const [op, vars] of [
      ["UpdatePostSaveState", saved],
      ["GetSubredditRules", pics],
    ] as const) {
      const e = await r.client.run(r.t, op, vars).catch((x) => x);
      expect(e).toBeInstanceOf(SessionSwitchError);
    }
    expect(r.gqlCalls()).toHaveLength(0);
  });
});

describe("GqlClient.runRaw", () => {
  it("is the body as Reddit sent it, whatever it says", async () => {
    const r = fakeReddit({
      gql: () => ({ status: 400, file: "GetSubredditRules-err-missing-var" }),
    });
    expect(await r.client.runRaw(r.t, "GetSubredditRules", {})).toBe(
      loadGqlFixture("GetSubredditRules-err-missing-var"),
    );
  });
});
