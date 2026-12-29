import type { AccountRef } from "../../../../core/adapter";
import {
  NotAuthenticatedError,
  NotFoundError,
  SessionSwitchError,
  isConnectivityError,
} from "../../../../core/errors";
import type { Post } from "../../../../core/model";
import { REDDIT_INSTANCE, rid } from "../../mappers/shared";
import { isFinal, isPreflight } from "../../routeMarks";
import {
  RedditTransport,
  isTimeoutError,
  type HttpRequest,
  type HttpResponse,
} from "../../transport";
import { GqlClient } from "../client";
import type { GqlEvent } from "../context";
import { __resetGqlRegistryForTests, setGqlOverrides } from "../operations";
import { GqlRateWindow } from "../rateWindow";
import { createGqlRuntime, type GqlCtxOptions } from "../runtime";
import { loadGqlFixture } from "../testing/fixtures";
import { testJwt } from "../testing/jwt";
import { WebTokenManager, type WebToken } from "../token";

beforeEach(() => __resetGqlRegistryForTests());

const NOW = 1_793_207_600_000;
const jwt = (claims: Record<string, unknown>) =>
  testJwt({ exp: NOW / 1000 + 86_400, iat: NOW / 1000, ...claims });
const GUEST_TOKEN = jwt({ sub: "loid", lid: "t2_test" });
const USER_TOKEN = jwt({ sub: "user", lid: "t2_me" });
const SESSION = testJwt({ sub: "t2_me" });

const GUEST: AccountRef = {
  id: rid("user", "__guest__"),
  source: "reddit",
  instance: REDDIT_INSTANCE,
  username: "Guest",
  isGuest: true,
};
const ME: AccountRef = {
  id: rid("user", "me"),
  source: "reddit",
  instance: REDDIT_INSTANCE,
  username: "me",
  isGuest: false,
};

type Reply = {
  file?: string;
  body?: unknown;
  status?: number;
  headers?: Record<string, string>;
};

const saved = { input: { postId: "t3_0", saveState: "SAVED" } };

/** A runtime over a fake gql-fed + www mint and a cookie jar. */
function fakeRuntime(opts: {
  account?: AccountRef;
  jar?: Record<string, string>;
  gql?: (n: number) => Reply;
  svc?: () => Reply;
  client?: (deps: { account: () => AccountRef }) => GqlClient;
}) {
  const jar = new Map(Object.entries(opts.jar ?? {}));
  const calls: { url: string; req: HttpRequest }[] = [];
  const events: [GqlEvent, string][] = [];
  let clock = NOW;
  const account = opts.account ?? GUEST;
  const gql = opts.gql ?? (() => ({ file: "GetSubredditRules-pics" }));
  const svc = opts.svc ?? (() => ({ file: "SvcShredditToken-guest" }));

  const t = new RedditTransport({
    userAgent: "test-ua",
    delay: async () => {},
    now: () => clock,
    fetchImpl: async (url, req): Promise<HttpResponse> => {
      calls.push({ url, req });
      const n = calls.filter((c) => c.url === url).length - 1;
      const reply: Reply = url.includes("gql-fed")
        ? gql(n)
        : url.endsWith("/svc/shreddit/token")
          ? svc()
          : { status: 400 };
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
        headers: { get: (h) => headers[h.toLowerCase()] ?? null },
        text: async () => text,
        json: async () => JSON.parse(text),
      };
    },
  });

  const runtime = createGqlRuntime({
    webCookie: async (name) => jar.get(name),
    clearWebCookie: async (name) => {
      jar.delete(name);
    },
    account: () => account,
    onEvent: (e, routeOp) => events.push([e, routeOp]),
    now: () => clock,
    client: opts.client?.({ account: () => account }),
  });
  return {
    t,
    runtime,
    jar,
    events,
    calls,
    gqlCalls: () => calls.filter((c) => c.url.includes("gql-fed")),
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

const ctxOptions = (
  routeOp: string,
  extra: Partial<GqlCtxOptions> = {},
): GqlCtxOptions => ({
  routeOp,
  remember: (posts: Post[]) => posts,
  postMeta: () => undefined,
  ...extra,
});

/** A client whose token manager hands out `value` as if it checked it. */
function clientHanding(value: string) {
  return ({ account }: { account: () => AccountRef }) => {
    const token: WebToken = {
      value,
      kind: "user",
      lid: "t2_me",
      expiresAt: NOW + 86_400_000,
      accountId: ME.id,
      epoch: 0,
    };
    const tokens = {
      get: async () => token,
      refresh: async () => token,
      isCurrent: () => true,
      userBearer: async () => value,
      reset: () => {},
      snapshot: () => ({ mintFailures: 0 }),
    } as unknown as WebTokenManager;
    return new GqlClient({
      tokens,
      window: new GqlRateWindow(() => NOW),
      loid: async () => undefined,
      account,
    });
  };
}

describe("ctx.mutate: the signed-in check", () => {
  it("a guest sends nothing, even where Reddit would answer ok", async () => {
    const r = fakeRuntime({
      jar: { token_v2: GUEST_TOKEN },
      gql: () => ({ file: "UpdatePostSaveState-guest-silent-ok" }),
    });
    const ctx = r.runtime.ctx(r.t, ctxOptions("write:save"));
    const e = await ctx.mutate("UpdatePostSaveState", saved).catch((x) => x);
    expect(e).toBeInstanceOf(NotAuthenticatedError);
    expect(isPreflight(e)).toBe(true);
    expect(r.calls).toHaveLength(0);
  });

  it("a guest token (sub loid) for a signed-in account sends nothing", async () => {
    const r = fakeRuntime({
      account: ME,
      jar: { reddit_session: SESSION },
      gql: () => ({ file: "UpdatePostSaveState-guest-silent-ok" }),
      client: clientHanding(jwt({ sub: "loid", lid: "t2_me" })),
    });
    const ctx = r.runtime.ctx(r.t, ctxOptions("write:save"));
    const e = await ctx.mutate("UpdatePostSaveState", saved).catch((x) => x);
    expect(e).toBeInstanceOf(NotAuthenticatedError);
    expect(isPreflight(e)).toBe(true);
    expect(r.gqlCalls()).toHaveLength(0);
  });

  it("a token for another account than reddit_session's sends nothing", async () => {
    const r = fakeRuntime({
      account: ME,
      jar: { reddit_session: SESSION },
      gql: () => ({ file: "UpdatePostSaveState-guest-silent-ok" }),
      client: clientHanding(jwt({ sub: "user", lid: "t2_other" })),
    });
    const ctx = r.runtime.ctx(r.t, ctxOptions("write:save"));
    const e = await ctx.mutate("UpdatePostSaveState", saved).catch((x) => x);
    expect(e).toBeInstanceOf(NotAuthenticatedError);
    expect(isPreflight(e)).toBe(true);
    expect(r.gqlCalls()).toHaveLength(0);
  });

  it("assertSignedIn is the same check on its own, before any lookup", async () => {
    const lapsed = fakeRuntime({
      account: ME,
      jar: { reddit_session: SESSION },
      client: clientHanding(jwt({ sub: "loid", lid: "t2_me" })),
    });
    const ctx = lapsed.runtime.ctx(lapsed.t, ctxOptions("write:subscribe"));
    const e = await ctx
      .assertSignedIn("UpdateSubredditSubscriptions")
      .catch((x) => x);
    expect(e).toBeInstanceOf(NotAuthenticatedError);
    expect(isPreflight(e)).toBe(true);
    expect(lapsed.calls).toHaveLength(0);

    const ok = fakeRuntime({
      account: ME,
      jar: { reddit_session: SESSION },
      client: clientHanding(USER_TOKEN),
    });
    const fine = ok.runtime.ctx(ok.t, ctxOptions("write:subscribe"));
    await expect(
      fine.assertSignedIn("UpdateSubredditSubscriptions"),
    ).resolves.toBeUndefined();
    expect(ok.calls).toHaveLength(0);
  });

  it("an unreadable reddit_session can't be compared, so it doesn't block", async () => {
    const r = fakeRuntime({
      account: ME,
      jar: { reddit_session: "opaque-session-value" },
      gql: () => ({ body: { data: { updatePostSaveState: { ok: true } } } }),
      client: clientHanding(USER_TOKEN),
    });
    const ctx = r.runtime.ctx(r.t, ctxOptions("write:save"));
    expect(await ctx.mutate("UpdatePostSaveState", saved)).toEqual({
      ok: true,
    });
  });

  it("a signed-in token for this session: one request, the payload back", async () => {
    const r = fakeRuntime({
      account: ME,
      jar: { token_v2: USER_TOKEN, reddit_session: SESSION },
      gql: () => ({
        body: { data: { updatePostSaveState: { ok: true, errors: null } } },
      }),
    });
    const ctx = r.runtime.ctx(r.t, ctxOptions("write:save"));
    const payload = await ctx.mutate("UpdatePostSaveState", saved);
    expect(payload).toEqual({ ok: true, errors: null });
    const [call] = r.gqlCalls();
    expect(JSON.parse(call.req.body!).variables).toEqual(saved);
    expect(call.req.headers.Authorization).toBe(`Bearer ${USER_TOKEN}`);
  });

  it("a token that never came is nothing sent, not a write that may have landed", async () => {
    const t = new RedditTransport({
      userAgent: "test-ua",
      delay: async () => {},
      fetchImpl: async () => {
        throw new TypeError("Network request timed out");
      },
    });
    const { runtime } = fakeRuntime({
      account: ME,
      jar: { reddit_session: SESSION },
    });
    const e = await runtime
      .ctx(t, ctxOptions("write:comment"))
      .mutate("CreateComment", { input: {} })
      .catch((x) => x);
    // The next route may send it, and with none left it reads as offline.
    expect(isPreflight(e)).toBe(true);
    expect(isConnectivityError(e)).toBe(true);
    expect(isTimeoutError(e)).toBe(false);
  });

  it("a logout between the check and the send: nothing goes out (the race harness)", async () => {
    let account: AccountRef = ME;
    const jar = new Map([["reddit_session", SESSION]]);
    let onTokenRead: (() => void) | undefined;
    let svcFails = true;
    const bearers: string[] = [];
    const reply = (url: string, status: number, body: unknown) => {
      const text = JSON.stringify(body);
      return {
        ok: status >= 200 && status < 300,
        status,
        statusText: String(status),
        url,
        headers: { get: () => null },
        text: async () => text,
        json: async () => JSON.parse(text),
      };
    };
    const t = new RedditTransport({
      userAgent: "test-ua",
      delay: async () => {},
      now: () => NOW,
      fetchImpl: async (url, req) => {
        if (url.endsWith("/svc/shreddit/token"))
          return svcFails
            ? reply(url, 500, {})
            : reply(url, 200, { token: GUEST_TOKEN });
        if (url.endsWith("/svc/shreddit/graphql")) return reply(url, 400, {});
        bearers.push(req.headers.Authorization);
        return reply(url, 200, { data: { updatePostSaveState: { ok: true } } });
      },
    });
    const tokens = new WebTokenManager({
      webCookie: async (name) => {
        if (name === "token_v2" && onTokenRead) {
          const hook = onTokenRead;
          onTokenRead = undefined;
          hook();
        }
        return jar.get(name);
      },
      clearWebCookie: async (name) => {
        jar.delete(name);
      },
      account: () => account,
      now: () => NOW,
    });
    const runtime = createGqlRuntime({
      webCookie: async (name) => jar.get(name),
      clearWebCookie: async () => {},
      account: () => account,
      onEvent: () => {},
      now: () => NOW,
      client: new GqlClient({
        tokens,
        window: new GqlRateWindow(() => NOW),
        loid: async () => undefined,
        account: () => account,
        now: () => NOW,
      }),
    });
    // An earlier mint failed, so this account's mint is cooling down; then
    // a valid user token lands in the jar.
    await tokens.get(t).catch(() => undefined);
    jar.set("token_v2", USER_TOKEN);
    // mutate's check takes the jar's token. Before the send asks again,
    // another request's refresh drops it (its mint is cooling), and the
    // logout lands while the send reads the jar.
    const get = tokens.get.bind(tokens);
    let gets = 0;
    tokens.get = async (tt, o) => {
      if (++gets === 2) {
        await tokens.refresh(t, await get(tt, o)).catch(() => undefined);
        onTokenRead = () => {
          account = GUEST;
          jar.clear();
          svcFails = false;
          runtime.reset();
        };
      }
      return get(tt, o);
    };
    const ctx = runtime.ctx(t, ctxOptions("write:save"));
    const e = await ctx.mutate("UpdatePostSaveState", saved).catch((x) => x);
    expect(e).toBeInstanceOf(SessionSwitchError);
    expect(bearers).toEqual([]);
  });

  it("Reddit's rejection is final", async () => {
    const r = fakeRuntime({
      account: ME,
      jar: { token_v2: USER_TOKEN, reddit_session: SESSION },
      gql: () => ({
        body: {
          data: {
            updatePostSaveState: {
              ok: false,
              fieldErrors: [{ message: "This post is archived" }],
            },
          },
        },
      }),
    });
    const ctx = r.runtime.ctx(r.t, ctxOptions("write:save"));
    const e = await ctx.mutate("UpdatePostSaveState", saved).catch((x) => x);
    expect(e).toBeInstanceOf(NotFoundError);
    expect(e.message).toBe(
      "Reddit rejected UpdatePostSaveState: This post is archived",
    );
    expect(isFinal(e)).toBe(true);
  });
});

describe("ctx", () => {
  it("runs through the call's transport view and signal", async () => {
    const r = fakeRuntime({ jar: { token_v2: GUEST_TOKEN } });
    const ctl = new AbortController();
    const ctx = r.runtime.ctx(
      r.t.at("visible"),
      ctxOptions("community", { signal: ctl.signal }),
    );
    const res = await ctx.run("GetSubredditRules", { name: "pics" });
    expect(res.data.subredditInfoByName.__typename).toBe("Subreddit");
    expect(r.gqlCalls()[0].req.signal).toBe(ctl.signal);
    expect(ctx.signal).toBe(ctl.signal);
  });

  it("runs a shared request at interactive priority, without the call's signal", async () => {
    const r = fakeRuntime({ jar: { token_v2: GUEST_TOKEN } });
    const request = jest.spyOn(r.t, "request");
    const ctl = new AbortController();
    const ctx = r.runtime.ctx(
      r.t.at("background"),
      ctxOptions("info", { signal: ctl.signal }),
    );
    await ctx.run("GetSubredditRules", { name: "pics" }, { shared: true });
    const [, options] = request.mock.calls[0];
    expect(options).toMatchObject({ priority: "interactive" });
    expect(options?.signal).toBeUndefined();
  });

  it("sends shared work through the caller's own transport view (an account switch's hold rides on it)", async () => {
    const r = fakeRuntime({ jar: {} });
    // A view like the switch's lease-bound one: every request it is asked
    // for goes through its own request(), whatever the options.
    const view = Object.create(r.t) as RedditTransport;
    const seen: { url: string; priority?: string; signal?: unknown }[] = [];
    view.request = <T>(
      url: string,
      o: Parameters<RedditTransport["request"]>[1] = {},
    ) => {
      seen.push({ url, priority: o.priority, signal: o.signal });
      return r.t.request<T>(url, o);
    };
    const ctl = new AbortController();
    const ctx = r.runtime.ctx(view, ctxOptions("info", { signal: ctl.signal }));
    await ctx.run("GetSubredditRules", { name: "pics" }, { shared: true });
    // The token's mint and the request both went through the view.
    expect(seen.map((c) => c.url)).toEqual([
      "https://www.reddit.com/svc/shreddit/token",
      expect.stringContaining("gql-fed"),
    ]);
    for (const c of seen) {
      expect(c.priority).toBe("interactive");
      expect(c.signal).toBeUndefined();
    }
    expect(r.calls).toHaveLength(2);
  });

  it("tags op events with the call's route op, token events with 'token'", async () => {
    const r = fakeRuntime({
      gql: () => ({ file: "GetSubredditRules-err-unknown-hash" }),
    });
    const ctx = r.runtime.ctx(r.t, ctxOptions("community"));
    await ctx.run("GetSubredditRules", { name: "pics" }).catch(() => undefined);
    ctx.event({
      kind: "op",
      op: "PostComments",
      outcome: "schema_error",
      code: "crafted",
    });
    expect(r.events.map(([e, op]) => [e.outcome, op])).toEqual([
      ["token_minted", "token"],
      ["hash_dead", "community"],
      ["schema_error", "community"],
    ]);
  });

  it("passes the adapter's account, memory and session cache through", async () => {
    const r = fakeRuntime({ account: ME });
    const remember = jest.fn((posts: Post[]) => posts);
    const postMeta = jest.fn(() => ({ sub: "pics" }));
    const ctx = r.runtime.ctx(
      r.t,
      ctxOptions("listing", { remember, postMeta }),
    );
    expect(ctx.account()).toBe(ME);
    ctx.remember([]);
    expect(remember).toHaveBeenCalledWith([]);
    expect(ctx.postMeta("x" as never)).toEqual({ sub: "pics" });
    // Every ctx shares the runtime's session cache.
    const other = r.runtime.ctx(r.t, ctxOptions("info"));
    expect(other.cache).toBe(ctx.cache);
    expect(ctx.now()).toBe(NOW);
  });

  it("is low on budget when gql-fed's window is", async () => {
    const r = fakeRuntime({
      jar: { token_v2: GUEST_TOKEN },
      gql: () => ({
        file: "GetSubredditRules-pics",
        headers: {
          "x-ratelimit-used": "400",
          "x-ratelimit-remaining": "200.0",
          "x-ratelimit-reset": "300",
        },
      }),
    });
    const ctx = r.runtime.ctx(r.t, ctxOptions("community"));
    expect(ctx.budgetLow()).toBe(false);
    await ctx.run("GetSubredditRules", { name: "pics" });
    expect(ctx.budgetLow()).toBe(true);
  });
});

describe("runtime", () => {
  it("status() shows the token's kind, the window and the registry, never a token", async () => {
    const r = fakeRuntime({
      gql: () => ({
        file: "GetSubredditRules-err-unknown-hash",
        headers: {
          "x-ratelimit-used": "5",
          "x-ratelimit-remaining": "495.0",
          "x-ratelimit-reset": "354",
        },
      }),
    });
    setGqlOverrides({ off: ["GetRules"] });
    const ctx = r.runtime.ctx(r.t, ctxOptions("community"));
    await ctx.run("GetSubredditRules", { name: "pics" }).catch(() => undefined);
    const status = r.runtime.status();
    expect(status).toMatchObject({
      tokenKind: "guest",
      tokenExpiresInSec: 86_400,
      mintFailures: 0,
      window: [{ host: "cf", limit: 500, remaining: 495, resetInSec: 354 }],
      deadOps: [{ op: "GetSubredditRules", hash8: "31711128" }],
      offOps: ["GetRules"],
    });
    expect(JSON.stringify(status)).not.toMatch(/eyJ/);
  });

  it("status() after a failed mint says why, still without a token", async () => {
    const r = fakeRuntime({ svc: () => ({ status: 403, body: "<html>" }) });
    const ctx = r.runtime.ctx(r.t, ctxOptions("community"));
    await ctx.run("GetSubredditRules", { name: "pics" }).catch(() => undefined);
    const status = r.runtime.status();
    expect(status).toMatchObject({
      mintFailures: 1,
      lastError: "Reddit didn't issue a web token.",
    });
    expect(JSON.stringify(status)).not.toMatch(/eyJ/);
  });

  it("reset() drops the token and the session caches, keeps the window", async () => {
    const r = fakeRuntime({
      gql: () => ({
        file: "GetSubredditRules-pics",
        headers: { "x-ratelimit-remaining": "499.0", "x-ratelimit-used": "1" },
      }),
    });
    const ctx = r.runtime.ctx(r.t, ctxOptions("community"));
    await ctx.run("GetSubredditRules", { name: "pics" });
    ctx.cache.subredditInfo.set("pics", {
      at: NOW,
      value: Promise.resolve(null),
    });
    r.runtime.reset();
    expect(r.runtime.status().tokenKind).toBeUndefined();
    expect(r.runtime.status().window).toHaveLength(1);
    expect(ctx.cache.subredditInfo.size).toBe(0);
    // The next call gets a token of its own again (the jar's is reused).
    await ctx.run("GetSubredditRules", { name: "pics" });
    expect(r.runtime.status().tokenKind).toBe("guest");
  });

  it("userBearer() is undefined for a guest, with nothing sent", async () => {
    const r = fakeRuntime({});
    expect(await r.runtime.userBearer(r.t)).toBeUndefined();
    expect(r.calls).toHaveLength(0);

    const me = fakeRuntime({
      account: ME,
      jar: { token_v2: USER_TOKEN, reddit_session: SESSION },
    });
    expect(await me.runtime.userBearer(me.t)).toBe(USER_TOKEN);
  });

  it("diagnostics() is the response body, with no token in it", async () => {
    const r = fakeRuntime({
      account: ME,
      jar: { token_v2: USER_TOKEN, reddit_session: SESSION },
      gql: () => ({
        body: { data: { identity: { echoed: USER_TOKEN } }, errors: [] },
      }),
    });
    const text = await r.runtime.diagnostics(r.t, "GetAccount", {});
    expect(JSON.parse(text)).toEqual({
      data: { identity: { echoed: "<token>" } },
      errors: [],
    });
    expect(text).not.toMatch(/eyJ/);
  });

  it("diagnostics() hands back an error body too, and reports what it saw", async () => {
    const r = fakeRuntime({
      account: ME,
      jar: { token_v2: USER_TOKEN, reddit_session: SESSION },
      gql: () => ({ file: "GetSubredditRules-err-unknown-hash" }),
    });
    const text = await r.runtime.diagnostics(r.t, "GetAccount", {});
    expect(text).toBe(loadGqlFixture("GetSubredditRules-err-unknown-hash"));
    expect(r.events.map(([e, op]) => [e.outcome, op])).toEqual([
      ["hash_dead", "other"],
    ]);
  });
});
