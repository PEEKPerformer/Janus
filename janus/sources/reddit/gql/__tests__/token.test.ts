import { SessionSwitchError } from "../../../../core/errors";
import { rid } from "../../mappers/shared";
import { isPreflight } from "../../routeMarks";
import {
  RedditTransport,
  type HttpRequest,
  type HttpResponse,
} from "../../transport";
import type { GqlEvent } from "../context";
import { GqlAuthError, GqlForbiddenError } from "../errors";
import { loadGqlFixture } from "../testing/fixtures";
import { testJwt } from "../testing/jwt";
import {
  EXPIRY_MARGIN_MS,
  loidAccountId,
  MINT_COOLDOWN_MS,
  sessionAccountId,
  tokenClaims,
  tokenKind,
  TokenRejectedRecentlyError,
  WebTokenManager,
  type WebTokenDeps,
} from "../token";

const NOW = 1_793_207_600_000;
const HOME = "https://www.reddit.com/";
const jwt = (claims: Record<string, unknown>) =>
  testJwt({ exp: NOW / 1000 + 86_400, iat: NOW / 1000, ...claims });
const GUEST_TOKEN = jwt({ sub: "loid", lid: "t2_test" });
const USER_TOKEN = jwt({ sub: "user", lid: "t2_me" });
const SESSION = testJwt({ sub: "t2_me" });

const GUEST = { id: rid("user", "__guest__"), isGuest: true };
const ME = { id: rid("user", "me"), isGuest: false };

type Reply = {
  status?: number;
  text?: string;
  cookies?: Record<string, string>;
};

/**
 * www.reddit.com's two mint endpoints over a cookie jar. A reply's
 * `cookies` land in the jar the way Set-Cookie would.
 */
function fakeWww(opts: {
  jar?: Record<string, string>;
  account?: { id: string; isGuest: boolean };
  svc?: (n: number, body: any) => Reply;
  graphql?: (n: number) => Reply;
  /** The front page's HEAD; a block by default. */
  head?: () => Reply;
  browserMint?: () => Promise<string | undefined>;
}) {
  const jar = new Map(Object.entries(opts.jar ?? {}));
  const calls: { url: string; req: HttpRequest }[] = [];
  const cleared: string[] = [];
  const events: GqlEvent[] = [];
  let clock = NOW;
  let account = opts.account ?? GUEST;
  let gate: Promise<void> | undefined;

  const svc: (n: number, body: any) => Reply =
    opts.svc ?? (() => ({ text: loadGqlFixture("SvcShredditToken-guest") }));
  const graphql: (n: number) => Reply =
    opts.graphql ??
    (() => ({
      status: 400,
      text: loadGqlFixture("SvcShredditGraphql-mint-empty-body.txt"),
    }));

  const t = new RedditTransport({
    userAgent: "test-ua",
    delay: async () => {},
    now: () => clock,
    fetchImpl: async (url, req): Promise<HttpResponse> => {
      calls.push({ url, req });
      if (gate) await gate;
      const n = calls.filter((c) => c.url === url).length - 1;
      const reply: Reply = url.endsWith("/svc/shreddit/token")
        ? svc(n, JSON.parse(req.body ?? "{}"))
        : url.endsWith("/svc/shreddit/graphql")
          ? graphql(n)
          : req.method === "HEAD" && url === HOME
            ? (opts.head?.() ?? { status: 403 })
            : { status: 404, text: "" };
      for (const [k, v] of Object.entries(reply.cookies ?? {})) jar.set(k, v);
      const status = reply.status ?? 200;
      return {
        ok: status >= 200 && status < 300,
        status,
        statusText: String(status),
        url,
        headers: { get: () => null },
        text: async () => reply.text ?? "",
        json: async () => JSON.parse(reply.text ?? ""),
      };
    },
  });

  const deps: WebTokenDeps = {
    webCookie: async (name) => jar.get(name),
    clearWebCookie: async (name) => {
      cleared.push(name);
      jar.delete(name);
    },
    account: () => account,
    browserMint: opts.browserMint,
    now: () => clock,
    onEvent: (e) => events.push(e),
  };
  const tokens = new WebTokenManager(deps);
  return {
    t,
    tokens,
    jar,
    calls,
    cleared,
    events,
    mints: () =>
      calls.filter((c) => c.url.includes("/svc/shreddit/")).map((c) => c.url),
    advance: (ms: number) => {
      clock += ms;
    },
    setAccount: (a: { id: string; isGuest: boolean }) => {
      account = a;
    },
    hold: () => {
      let release!: () => void;
      gate = new Promise<void>((r) => (release = r));
      return () => {
        gate = undefined;
        release();
      };
    },
  };
}

const tick = () => new Promise<void>((r) => setImmediate(r));
const SVC = "https://www.reddit.com/svc/shreddit/token";
const GRAPHQL = "https://www.reddit.com/svc/shreddit/graphql";

describe("claims", () => {
  const fixture = JSON.parse(loadGqlFixture("_token-claims-guest"));

  it("reads a token's claims, fractional exp included", () => {
    for (const k of ["guest_with_loid_cookie", "guest_from_empty_jar"]) {
      const claims = fixture[k].claims;
      const read = tokenClaims(testJwt(claims));
      expect(read).toEqual({
        sub: "loid",
        lid: claims.lid,
        exp: claims.exp,
        iat: claims.iat,
        jti: claims.jti,
        cid: claims.cid,
        lca: claims.lca,
      });
      expect(read!.exp! % 1).not.toBe(0);
      expect(tokenKind(read!)).toBe("guest");
    }
  });

  it("is null for anything that isn't a JWT", () => {
    expect(tokenClaims(undefined)).toBeNull();
    expect(tokenClaims("")).toBeNull();
    expect(tokenClaims("garbage")).toBeNull();
    expect(tokenClaims("a.%%%.c")).toBeNull();
    expect(tokenClaims(`x.${Buffer.from("[1]").toString("base64")}.y`)).toBe(
      null,
    );
  });

  it("drops claims of the wrong type", () => {
    expect(tokenClaims(testJwt({ sub: 5, exp: "soon", lid: "t2_a" }))).toEqual({
      lid: "t2_a",
    });
  });

  it("tells a guest token from a user's", () => {
    expect(tokenKind({ sub: "loid" })).toBe("guest");
    expect(tokenKind({ sub: "user" })).toBe("user");
    expect(tokenKind({ sub: "t2_me" })).toBe("user");
  });

  it("maps a loid cookie to the lid its guest token carries", () => {
    const withLoid = fixture.guest_with_loid_cookie;
    expect(loidAccountId(withLoid.loid_cookie)).toBe(withLoid.claims.lid);
    expect(loidAccountId("000000002pt8jnxg7n.2.1793207097430.x")).toBe(
      "t2_2pt8jnxg7n",
    );
    expect(loidAccountId(undefined)).toBeUndefined();
    expect(loidAccountId("")).toBeUndefined();
    expect(loidAccountId("0000.2.1.x")).toBeUndefined();
    expect(loidAccountId("00ab$c.2.1.x")).toBeUndefined();
  });

  it("reads reddit_session's account when it is a JWT", () => {
    expect(sessionAccountId(SESSION)).toBe("t2_me");
    expect(sessionAccountId("12345%2C2026-10-28T00%3A00%3A00%2Cabc")).toBe(
      undefined,
    );
    expect(sessionAccountId(undefined)).toBeUndefined();
  });
});

describe("WebTokenManager.get", () => {
  it("mints a guest token through /svc/shreddit/token, the csrf in the body", async () => {
    const www = fakeWww({ jar: { csrf_token: "csrf1" } });
    const token = await www.tokens.get(www.t);
    expect(www.calls).toHaveLength(1);
    const { url, req } = www.calls[0];
    expect(url).toBe(SVC);
    expect(req.method).toBe("POST");
    expect(JSON.parse(req.body!)).toEqual({ csrf_token: "csrf1" });
    expect(req.headers).toMatchObject({
      "Content-Type": "application/json",
      Accept: "application/json",
      Origin: "https://www.reddit.com",
      Referer: "https://www.reddit.com/",
    });
    expect(req.timeoutMs).toBe(15_000);
    expect(token).toMatchObject({
      value: JSON.parse(loadGqlFixture("SvcShredditToken-guest")).token,
      kind: "guest",
      lid: "t2_test",
      mintedAt: NOW,
      // The token's own lifetime on the local clock.
      expiresAt: NOW + 86_400_000,
      accountId: GUEST.id,
    });
    expect(www.events).toEqual([
      { kind: "token", outcome: "token_minted", code: "guest" },
    ]);
  });

  it("keeps the token: the next get() sends nothing", async () => {
    const www = fakeWww({});
    const a = await www.tokens.get(www.t);
    www.advance(60 * 60_000);
    expect(await www.tokens.get(www.t)).toBe(a);
    expect(www.calls).toHaveLength(1);
    // Within the margin of its expiry: a new one.
    www.advance(86_400_000 - 60 * 60_000 - EXPIRY_MARGIN_MS);
    await www.tokens.get(www.t);
    expect(www.mints()).toEqual([SVC, SVC]);
  });

  it("two calls at once share one mint", async () => {
    const www = fakeWww({});
    const [a, b] = await Promise.all([
      www.tokens.get(www.t),
      www.tokens.get(www.t),
    ]);
    expect(a).toBe(b);
    expect(www.mints()).toEqual([SVC]);
  });

  it("one caller's cancel doesn't fail the others sharing its mint", async () => {
    const www = fakeWww({});
    const release = www.hold();
    const ctl = new AbortController();
    const first = www.tokens.get(www.t, { signal: ctl.signal });
    const second = www.tokens.get(www.t);
    await tick();
    ctl.abort();
    await expect(first).rejects.toMatchObject({ name: "AbortError" });
    release();
    expect(await second).toMatchObject({ kind: "guest" });
    // The mint went out without the first caller's signal, and is kept.
    expect(www.calls[0].req.signal).toBeUndefined();
    expect(await www.tokens.get(www.t)).toBe(await second);
    expect(www.mints()).toEqual([SVC]);
  });

  it("an already-cancelled caller doesn't wait, and starts nothing", async () => {
    const www = fakeWww({ jar: { token_v2: GUEST_TOKEN } });
    const ctl = new AbortController();
    ctl.abort();
    await expect(
      www.tokens.refresh(www.t, await www.tokens.get(www.t), {
        signal: ctl.signal,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(www.mints()).toEqual([]);
  });

  it("mints at interactive priority, whatever view asked first", async () => {
    const www = fakeWww({});
    const request = jest.spyOn(www.t, "request");
    await www.tokens.get(www.t.at("background"));
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][1]).toMatchObject({
      priority: "interactive",
    });
  });

  it("retries a stale csrf once, with the cookie the 400 just set", async () => {
    const bodies: unknown[] = [];
    const www = fakeWww({
      jar: { csrf_token: "old" },
      svc: (n, body) => {
        bodies.push(body);
        return n === 0
          ? {
              status: 400,
              text: loadGqlFixture("SvcShredditToken-err-bad-csrf.txt"),
              cookies: { csrf_token: "new" },
            }
          : { text: loadGqlFixture("SvcShredditToken-guest") };
      },
    });
    const token = await www.tokens.get(www.t);
    expect(token.kind).toBe("guest");
    expect(bodies).toEqual([{ csrf_token: "old" }, { csrf_token: "new" }]);
  });

  it("a second csrf 400 doesn't loop: it falls back to the graphql mint", async () => {
    const www = fakeWww({
      svc: () => ({ status: 400, text: "Internal Server Error" }),
      graphql: () => ({ status: 400, cookies: { token_v2: GUEST_TOKEN } }),
    });
    await www.tokens.get(www.t);
    expect(www.mints()).toEqual([SVC, SVC, GRAPHQL]);
  });

  it("falls back to POST /svc/shreddit/graphql {} and reads the cookie", async () => {
    const www = fakeWww({
      svc: () => ({ status: 403, text: "<html>blocked</html>" }),
      graphql: () => ({
        status: 400,
        text: loadGqlFixture("SvcShredditGraphql-mint-empty-body.txt"),
        cookies: { token_v2: GUEST_TOKEN },
      }),
    });
    const token = await www.tokens.get(www.t);
    expect(token).toMatchObject({ value: GUEST_TOKEN, kind: "guest" });
    expect(www.mints()).toEqual([SVC, GRAPHQL]);
    expect(www.calls[1].req.body).toBe("{}");
  });

  it("uses a fresh jar token that fits, with no request", async () => {
    const loid = "0000000001abc2def3g.2.1793207000000.sig";
    const token = jwt({ sub: "loid", lid: "t2_1abc2def3g" });
    const www = fakeWww({ jar: { token_v2: token, loid } });
    expect(await www.tokens.get(www.t)).toMatchObject({
      value: token,
      mintedAt: undefined,
      expiresAt: (NOW / 1000 + 86_400) * 1000,
    });
    expect(www.calls).toHaveLength(0);
  });

  it("clears a jar token that doesn't fit before minting (Reddit would hand it back)", async () => {
    const www = fakeWww({
      jar: {
        token_v2: GUEST_TOKEN, // t2_test
        loid: "0000000001abc2def3g.2.1793207000000.sig",
      },
    });
    await www.tokens.get(www.t);
    expect(www.cleared[0]).toBe("token_v2");
    expect(www.mints()).toEqual([SVC]);
  });

  it("a guest token for a signed-in account: refused, cooled down, then nothing sent", async () => {
    const www = fakeWww({
      account: ME,
      jar: { reddit_session: SESSION },
      graphql: () => ({ status: 400, cookies: { token_v2: GUEST_TOKEN } }),
    });
    const e = await www.tokens.get(www.t).catch((x) => x);
    expect(e).toBeInstanceOf(GqlAuthError);
    expect(isPreflight(e)).toBe(true);
    expect(www.events).toContainEqual({
      kind: "token",
      outcome: "token_wrong_kind",
      code: "guest",
    });
    // Both endpoints tried; neither gave an account's token.
    expect(www.mints()).toEqual([SVC, GRAPHQL]);

    const again = await www.tokens.get(www.t).catch((x) => x);
    expect(again).toBeInstanceOf(GqlAuthError);
    expect(isPreflight(again)).toBe(true);
    expect(www.mints()).toHaveLength(2);
    expect(www.tokens.snapshot()).toMatchObject({
      kind: undefined,
      mintFailures: 1,
      lastError: "Reddit's web session has expired.",
    });

    // After the cooldown it tries again; a second failure waits longer.
    www.advance(MINT_COOLDOWN_MS[0]);
    await www.tokens.get(www.t).catch(() => undefined);
    expect(www.mints()).toHaveLength(4);
    www.advance(MINT_COOLDOWN_MS[0]);
    await www.tokens.get(www.t).catch(() => undefined);
    expect(www.mints()).toHaveLength(4);
    www.advance(MINT_COOLDOWN_MS[1] - MINT_COOLDOWN_MS[0]);
    await www.tokens.get(www.t).catch(() => undefined);
    expect(www.mints()).toHaveLength(6);
  });

  it("a user token while Janus is signed out: wrong_account, not kept", async () => {
    const www = fakeWww({
      svc: () => ({ text: JSON.stringify({ token: USER_TOKEN }) }),
    });
    const e = await www.tokens.get(www.t).catch((x) => x);
    expect(e).toBeInstanceOf(GqlForbiddenError);
    expect(e.reason).toBe("wrong_account");
    expect(isPreflight(e)).toBe(true);
    expect(www.tokens.snapshot().kind).toBeUndefined();
  });

  it("no token from anywhere: mint_failed, then mint_cooldown with nothing sent", async () => {
    const www = fakeWww({
      svc: () => ({ status: 403, text: "<html>" }),
      graphql: () => ({ status: 400 }),
    });
    const e = await www.tokens.get(www.t).catch((x) => x);
    expect(e).toMatchObject({ reason: "mint_failed" });
    expect(isPreflight(e)).toBe(true);
    expect(www.events).toEqual([
      { kind: "token", outcome: "token_failed", code: "mint_failed" },
    ]);
    const cooling = await www.tokens.get(www.t).catch((x) => x);
    expect(cooling).toBeInstanceOf(GqlForbiddenError);
    expect(cooling.reason).toBe("mint_cooldown");
    expect(isPreflight(cooling)).toBe(true);
    expect(www.mints()).toEqual([SVC, GRAPHQL]);
  });

  it("a transport failure isn't a mint failure: no cooldown", async () => {
    const www = fakeWww({});
    const offline = new RedditTransport({
      userAgent: "u",
      delay: async () => {},
      fetchImpl: async () => {
        throw new Error("The Internet connection appears to be offline.");
      },
    });
    await expect(www.tokens.get(offline)).rejects.toMatchObject({
      code: "NETWORK",
    });
    expect(await www.tokens.get(www.t)).toMatchObject({ kind: "guest" });
  });

  it("a logout during the jar read: SessionSwitchError, never a guest token for the old account", async () => {
    // The race harness: get() as a signed-in account; the logout (account
    // gone, jar cleared, reset) lands while it reads token_v2.
    let account = ME;
    const jar = new Map([["reddit_session", SESSION]]);
    let onTokenRead: (() => void) | undefined;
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
    const urls: string[] = [];
    const t = new RedditTransport({
      userAgent: "u",
      delay: async () => {},
      now: () => NOW,
      fetchImpl: async (url): Promise<HttpResponse> => {
        urls.push(url);
        const text = JSON.stringify({ token: GUEST_TOKEN });
        return {
          ok: true,
          status: 200,
          statusText: "200",
          url,
          headers: { get: () => null },
          text: async () => text,
          json: async () => JSON.parse(text),
        };
      },
    });
    onTokenRead = () => {
      account = GUEST;
      jar.clear();
      tokens.reset();
    };
    await expect(tokens.get(t)).rejects.toBeInstanceOf(SessionSwitchError);
    // Nothing minted for the old session, nothing kept under its key.
    expect(urls).toEqual([]);
    account = ME;
    expect(tokens.snapshot().kind).toBeUndefined();
  });

  it("a reset between the mint's requests: the next one never goes out", async () => {
    const www = fakeWww({
      account: ME,
      jar: { reddit_session: SESSION, csrf_token: "c", loid: "0a.2.1.s" },
      svc: () => ({ text: loadGqlFixture("SvcShredditToken-guest") }),
    });
    const release = www.hold();
    const pending = www.tokens.get(www.t);
    await tick();
    www.tokens.reset();
    release();
    await expect(pending).rejects.toBeInstanceOf(SessionSwitchError);
    // The guest answer from /svc/shreddit/token, and no graphql mint after.
    expect(www.mints()).toEqual([SVC]);
  });

  it("reset() during a mint: SessionSwitchError, nothing kept", async () => {
    const www = fakeWww({});
    const release = www.hold();
    const pending = www.tokens.get(www.t);
    await tick();
    www.tokens.reset();
    release();
    await expect(pending).rejects.toBeInstanceOf(SessionSwitchError);
    expect(www.tokens.snapshot().kind).toBeUndefined();
    // The next get() mints for the new session.
    await www.tokens.get(www.t);
    expect(www.mints()).toEqual([SVC, SVC]);
  });

  it("never reuses a token after the account id changed", async () => {
    const other = { id: rid("user", "other"), isGuest: false };
    const otherToken = jwt({ sub: "user", lid: "t2_other" });
    const www = fakeWww({
      account: ME,
      jar: { reddit_session: SESSION },
      svc: (n) => ({
        text: JSON.stringify({ token: n === 0 ? USER_TOKEN : otherToken }),
      }),
    });
    const mine = await www.tokens.get(www.t);
    expect(mine.lid).toBe("t2_me");
    www.setAccount(other);
    www.jar.set("reddit_session", testJwt({ sub: "t2_other" }));
    const theirs = await www.tokens.get(www.t);
    expect(theirs).toMatchObject({ lid: "t2_other", accountId: other.id });
    expect(www.mints()).toEqual([SVC, SVC]);
  });

  it("a signed-in account takes the jar's user token only for reddit_session's account", async () => {
    const match = fakeWww({
      account: ME,
      jar: { token_v2: USER_TOKEN, reddit_session: SESSION },
    });
    expect(await match.tokens.get(match.t)).toMatchObject({ kind: "user" });
    expect(match.calls).toHaveLength(0);

    const stale = fakeWww({
      account: ME,
      jar: {
        token_v2: jwt({ sub: "user", lid: "t2_previous" }),
        reddit_session: SESSION,
      },
      svc: () => ({ text: JSON.stringify({ token: USER_TOKEN }) }),
    });
    expect(await stale.tokens.get(stale.t)).toMatchObject({ lid: "t2_me" });
    expect(stale.mints()).toEqual([SVC]);

    // No reddit_session: signed out underneath us, so Reddit mints a guest's.
    const gone = fakeWww({ account: ME, jar: { token_v2: USER_TOKEN } });
    await expect(gone.tokens.get(gone.t)).rejects.toBeInstanceOf(GqlAuthError);
    expect(gone.mints()).toEqual([SVC, GRAPHQL]);
  });

  it("expectUser: a user token for reddit_session's account while the adapter is still the guest", async () => {
    const www = fakeWww({
      account: GUEST,
      jar: { reddit_session: SESSION },
      svc: () => ({ text: JSON.stringify({ token: USER_TOKEN }) }),
    });
    const token = await www.tokens.get(www.t, { expectUser: true });
    expect(token).toMatchObject({ kind: "user", lid: "t2_me" });
    // Kept under its own key: the guest's cache is untouched.
    expect(www.tokens.snapshot().kind).toBeUndefined();
    expect(await www.tokens.get(www.t, { expectUser: true })).toBe(token);
    expect(www.mints()).toEqual([SVC]);
  });

  it("expectUser refuses another account's token and a guest token", async () => {
    const other = fakeWww({
      jar: { reddit_session: SESSION },
      svc: () => ({
        text: JSON.stringify({ token: jwt({ sub: "user", lid: "t2_x" }) }),
      }),
    });
    const e = await other.tokens
      .get(other.t, { expectUser: true })
      .catch((x) => x);
    expect(e).toMatchObject({ reason: "wrong_account" });
    expect(isPreflight(e)).toBe(true);

    const guest = fakeWww({ jar: { reddit_session: SESSION } });
    const g = await guest.tokens
      .get(guest.t, { expectUser: true })
      .catch((x) => x);
    expect(g).toBeInstanceOf(GqlAuthError);
  });

  it("never takes the hidden browser's token when reddit_session can't be read", async () => {
    // The hidden browser keeps its own cookies: its token may be another
    // account's, and with no readable session there is nothing to check it
    // against.
    const browserMint = jest.fn(async () => USER_TOKEN);
    const jars: Record<string, string>[] = [
      { reddit_session: "12345%2C2026-10-28T00%3A00%3A00%2Cabc" },
      {},
    ];
    for (const jar of jars) {
      const www = fakeWww({ account: ME, jar, browserMint });
      const e = await www.tokens.get(www.t).catch((x) => x);
      expect(e).toBeInstanceOf(GqlAuthError);
      expect(isPreflight(e)).toBe(true);
      expect(www.tokens.snapshot().kind).toBeUndefined();
    }
    expect(browserMint).not.toHaveBeenCalled();
  });

  it("refuses the hidden browser's token for another account than reddit_session's", async () => {
    const www = fakeWww({
      account: ME,
      jar: { reddit_session: SESSION },
      browserMint: async () => jwt({ sub: "user", lid: "t2_other" }),
    });
    const e = await www.tokens.get(www.t).catch((x) => x);
    expect(e).toMatchObject({ reason: "wrong_account" });
    expect(isPreflight(e)).toBe(true);
  });

  it("asks the hidden browser last, signed in only", async () => {
    const browserMint = jest.fn(async () => USER_TOKEN);
    const www = fakeWww({
      account: ME,
      jar: { reddit_session: SESSION },
      browserMint,
    });
    expect(await www.tokens.get(www.t)).toMatchObject({ value: USER_TOKEN });
    expect(www.mints()).toEqual([SVC, GRAPHQL]);
    expect(browserMint).toHaveBeenCalledTimes(1);

    const guestMint = jest.fn(async () => USER_TOKEN);
    const guest = fakeWww({ browserMint: guestMint });
    await guest.tokens.get(guest.t);
    expect(guestMint).not.toHaveBeenCalled();
  });
});

describe("a jar that holds only reddit_session (after a restore, a switch, a cold start)", () => {
  /** A page load's cookies: no token_v2 since October 2026. */
  const pageCookies = { csrf_token: "fresh", loid: "0000000000me.2.1.sig" };

  it("loads the front page's cookies first, then mints for the account", async () => {
    const bodies: unknown[] = [];
    const www = fakeWww({
      account: ME,
      jar: { reddit_session: SESSION },
      head: () => ({ cookies: pageCookies }),
      svc: (_n, body) => {
        bodies.push(body);
        return { text: JSON.stringify({ token: USER_TOKEN }) };
      },
    });
    expect(await www.tokens.get(www.t)).toMatchObject({
      kind: "user",
      lid: "t2_me",
    });
    expect(www.calls.map((c) => [c.req.method, c.url])).toEqual([
      ["HEAD", HOME],
      ["POST", SVC],
    ]);
    expect(bodies).toEqual([{ csrf_token: "fresh" }]);
  });

  it("the cookie mint (Hydra's) works from there too, with one page load", async () => {
    const www = fakeWww({
      account: ME,
      jar: { reddit_session: SESSION },
      head: () => ({
        // The page load renews the session: another cookie, same account.
        cookies: {
          ...pageCookies,
          reddit_session: testJwt({ sub: "t2_me", iat: 2 }),
        },
      }),
      svc: () => ({ status: 403, text: "<html>" }),
      graphql: () => ({ status: 400, cookies: { token_v2: USER_TOKEN } }),
    });
    expect(await www.tokens.get(www.t)).toMatchObject({ value: USER_TOKEN });
    expect(www.calls.map((c) => c.url)).toEqual([HOME, SVC, GRAPHQL]);
  });

  it("a page load Reddit refuses doesn't end the mint", async () => {
    const www = fakeWww({
      account: ME,
      jar: { reddit_session: SESSION },
      svc: () => ({ text: JSON.stringify({ token: USER_TOKEN }) }),
    });
    expect(await www.tokens.get(www.t)).toMatchObject({ kind: "user" });
  });

  it("with the cookies there, loads the page only before the second way", async () => {
    const www = fakeWww({
      account: ME,
      jar: { reddit_session: SESSION, csrf_token: "stale", loid: "0a.2.1.s" },
      head: () => ({ cookies: pageCookies }),
      svc: () => ({ status: 403 }),
      graphql: () => ({ status: 400, cookies: { token_v2: USER_TOKEN } }),
    });
    await www.tokens.get(www.t);
    expect(www.calls.map((c) => c.url)).toEqual([SVC, HOME, GRAPHQL]);
  });

  it("a guest mints without a page load", async () => {
    const www = fakeWww({});
    await www.tokens.get(www.t);
    expect(www.calls.map((c) => c.url)).toEqual([SVC]);
  });
});

describe("WebTokenManager.refresh", () => {
  it("won't refresh a token minted under a minute ago", async () => {
    const www = fakeWww({});
    const token = await www.tokens.get(www.t);
    www.advance(10_000);
    await expect(www.tokens.refresh(www.t, token)).rejects.toBeInstanceOf(
      TokenRejectedRecentlyError,
    );
    expect(www.mints()).toEqual([SVC]);
  });

  it("a token from before a reset: SessionSwitchError, nothing minted", async () => {
    const www = fakeWww({});
    const token = await www.tokens.get(www.t);
    www.advance(61_000);
    www.tokens.reset();
    await expect(www.tokens.refresh(www.t, token)).rejects.toBeInstanceOf(
      SessionSwitchError,
    );
    expect(www.mints()).toEqual([SVC]);
  });

  it("clears the cookie and mints anew for an older one", async () => {
    const fresh = jwt({ sub: "loid", lid: "t2_test", jti: "second" });
    const www = fakeWww({
      svc: (n) =>
        n === 0
          ? { text: loadGqlFixture("SvcShredditToken-guest") }
          : { text: JSON.stringify({ token: fresh }) },
    });
    const token = await www.tokens.get(www.t);
    www.advance(61_000);
    const next = await www.tokens.refresh(www.t, token);
    expect(next.value).toBe(fresh);
    expect(www.cleared).toEqual(["token_v2"]);
    expect(www.events.map((e) => e.outcome)).toEqual([
      "token_minted",
      "token_refreshed",
    ]);
  });

  it("refreshes a jar token at once (its age is unknown)", async () => {
    const www = fakeWww({ jar: { token_v2: GUEST_TOKEN } });
    const token = await www.tokens.get(www.t);
    expect(token.mintedAt).toBeUndefined();
    await www.tokens.refresh(www.t, token);
    expect(www.mints()).toEqual([SVC]);
  });

  it("hands back a newer token another request already got", async () => {
    const www = fakeWww({
      svc: (n) => ({
        text: JSON.stringify({ token: jwt({ sub: "loid", jti: `t${n}` }) }),
      }),
    });
    const old = await www.tokens.get(www.t);
    www.advance(61_000);
    const [a, b] = await Promise.all([
      www.tokens.refresh(www.t, old),
      www.tokens.refresh(www.t, old),
    ]);
    expect(a).toBe(b);
    expect(await www.tokens.refresh(www.t, old)).toBe(a);
    expect(www.mints()).toEqual([SVC, SVC]);
  });
});

describe("WebTokenManager.userBearer", () => {
  it("never mints for a guest", async () => {
    const www = fakeWww({});
    expect(await www.tokens.userBearer(www.t)).toBeUndefined();
    expect(www.calls).toHaveLength(0);
  });

  it("is the account's token, or undefined rather than an error", async () => {
    const ok = fakeWww({
      account: ME,
      jar: { token_v2: USER_TOKEN, reddit_session: SESSION },
    });
    expect(await ok.tokens.userBearer(ok.t)).toBe(USER_TOKEN);

    const dead = fakeWww({ account: ME, jar: { reddit_session: SESSION } });
    expect(await dead.tokens.userBearer(dead.t)).toBeUndefined();
  });
});

describe("WebTokenManager.snapshot", () => {
  it("says the kind and the time left, never the token", async () => {
    const www = fakeWww({});
    await www.tokens.get(www.t);
    www.advance(3600_000);
    const snap = www.tokens.snapshot();
    expect(snap).toEqual({
      kind: "guest",
      expiresInSec: 86_400 - 3600,
      mintFailures: 0,
      lastError: undefined,
    });
    expect(JSON.stringify(snap)).not.toMatch(/eyJ/);
  });
});
