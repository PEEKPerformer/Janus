/**
 * Several Reddit accounts, one active (Apollo-style manual switching).
 *
 * These run the REAL RedditAdapter + RedditTransport + RequestBudget over a
 * fake Reddit server and a fake shared cookie jar. The server answers as
 * whoever's session is in the jar AT THE MOMENT A REQUEST IS SENT — exactly
 * the iOS NSHTTPCookieStorage behaviour that makes switching a serial swap —
 * so the tests can assert that no request ever goes out with a half-swapped
 * jar.
 */
import { AccountManager, type RedditSessionJar } from "../AccountManager";
import { accountId, loadAccounts, type StoredAccount } from "../accountStore";
import { RedditAdapter } from "../../sources/reddit/reddit-adapter";
import {
  RedditTransport,
  type HttpRequest,
  type HttpResponse,
} from "../../sources/reddit/transport";
import { RequestBudget } from "../../core/requestBudget";
import { SessionSwitchError } from "../../core/errors";
import type { AccountRef, SourceAdapter } from "../../core/adapter";
import { buildId } from "../../core/ids";
import { FEED_CACHE } from "../feedCache";
import { accountScopedKey } from "../accountCaches";
import { COMMENTS_CACHE } from "../contentCaches";
import {
  enqueueVote,
  listOutbox,
  clearOutbox,
  setOutboxAccountResolver,
} from "../outbox";
import { Vote } from "../../core/vote";
import { testJwt } from "../../sources/reddit/gql/testing/jwt";
import {
  __resetRoutesForTests,
  setReadPreference,
} from "../../sources/reddit/routes";

const mockStore = new Map<string, string>();
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async (k: string) => mockStore.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => {
    mockStore.set(k, v);
  }),
  deleteItemAsync: jest.fn(async (k: string) => {
    mockStore.delete(k);
  }),
}));

const flush = () => new Promise<void>((r) => setImmediate(r));

/** The app API's signed-in token for `who` (a guest's without one). */
function userToken(who: string | undefined): string {
  const now = Math.floor(Date.now() / 1000);
  return testJwt({
    sub: who ? "user" : "loid",
    lid: `t2_${who ?? "guestloid"}`,
    exp: now + 86_400,
    iat: now,
  });
}

// --- The fake world --------------------------------------------------------

/** The one shared cookie jar + the Keychain copies of each session. */
class FakeJar implements RedditSessionJar {
  current: string | null = null;
  stored = new Map<string, string>();
  log: string[] = [];
  async save(username: string) {
    this.log.push(`save:${username}`);
    if (!this.current) return null;
    this.stored.set(username, this.current);
    return this.current;
  }
  async clear() {
    this.log.push("clear");
    this.current = null;
  }
  async install(username: string) {
    this.log.push(`install:${username}`);
    const c = this.stored.get(username);
    if (!c) return false;
    this.current = c;
    return true;
  }
  async hasSession() {
    return this.current !== null;
  }
  async forget(username: string) {
    this.log.push(`forget:${username}`);
    this.stored.delete(username);
  }
}

interface Sent {
  url: string;
  /** Whose session the jar held when the request went out. */
  jar: string | null;
}

interface WorldOptions {
  /** JSON hosts that refuse `/user/me/about` (a 403), e.g. "www". */
  refuseMeOn?: string[];
  /** Wire Reddit's app API: it answers as the jar's session too. */
  gql?: boolean;
  /** Accounts Reddit locked, as the app API says. */
  locked?: string[];
  /** The adapter can read the jar's session cookie (always so with gql). */
  session?: boolean;
}

function world(opts: WorldOptions = {}) {
  const jar = new FakeJar();
  /** Sessions Reddit still honours: cookie -> username. */
  const sessions = new Map<string, string>([
    ["sess-alice", "alice"],
    ["sess-bob", "bob"],
    ["sess-carol", "carol"],
  ]);
  const sent: Sent[] = [];
  const gates = new Map<string, () => void>();
  let down = false;

  const json = (body: unknown, status = 200): HttpResponse => ({
    ok: status < 400,
    status,
    statusText: "",
    headers: { get: () => null },
    url: "",
    text: async () => JSON.stringify(body),
    json: async <T>() => body as T,
  });

  const fetchImpl = async (url: string, _req: HttpRequest) => {
    sent.push({ url, jar: jar.current });
    if (down) throw new Error("Network request failed");
    const gate = [...gates.keys()].find((k) => url.includes(k));
    if (gate) await new Promise<void>((r) => gates.set(gate, r));
    const who = jar.current ? sessions.get(jar.current) : undefined;
    if (opts.gql && url.endsWith("/svc/shreddit/token"))
      return json({ token: userToken(who) });
    if (opts.gql && url.includes("gql-fed"))
      return json({
        data: {
          identity: who
            ? {
                redditor: { id: `t2_${who}`, name: who },
                isForcePasswordReset: opts.locked?.includes(who),
              }
            : null,
        },
      });
    if (url.includes("/user/me/about")) {
      if (opts.refuseMeOn?.includes(new URL(url).host.split(".")[0]))
        return json("", 403);
      return json(
        who
          ? { data: { name: who, modhash: `mh-${who}`, inbox_count: 0 } }
          : { data: {} },
      );
    }
    return json({ data: { children: [], who: who ?? null } });
  };

  const budget = new RequestBudget({
    label: "Reddit",
    minSpacingMs: 0,
    visibleSpacingMs: 0,
    backgroundSpacingMs: 0,
  });
  const transport = new RedditTransport(
    { fetchImpl, budget, delay: async () => {} },
    { maxRetries: 0 },
  );
  const adapter = new RedditAdapter({
    transport,
    ...((opts.gql || opts.session) && {
      // The jar's session cookie names its account, as Reddit's does.
      webCookie: async (name: string) => {
        const who = jar.current ? sessions.get(jar.current) : undefined;
        return name === "reddit_session" && who
          ? testJwt({ sub: `t2_${who}` })
          : undefined;
      },
    }),
    ...(opts.gql && { gql: { clearWebCookie: async () => {} } }),
  });

  const lemmyGuest = (instance: string): SourceAdapter =>
    ({
      source: "lemmy",
      instance,
      account: {
        id: buildId({
          source: "lemmy",
          instance,
          kind: "user",
          nativeId: "__guest__",
        }),
        source: "lemmy",
        instance,
        username: "guest",
        isGuest: true,
      },
      restore: async () => {
        throw new Error("no lemmy accounts here");
      },
      logout: async () => {},
    }) as unknown as SourceAdapter;

  const manager = new AccountManager({
    factories: { createReddit: () => adapter, createLemmy: lemmyGuest },
    defaultLemmyInstance: "lemmy.ml",
    redditJar: jar,
    lockReddit: () => budget.acquireExclusive(),
    onBeforeRestore: async (acc) => {
      if (acc.source === "reddit") await jar.install(acc.username);
    },
  });

  /** A background Reddit request (any listing), as the app makes them. */
  const background = (path: string) =>
    transport.request(`https://www.reddit.com${path}.json`, {
      priority: "background",
    });

  return {
    jar,
    sessions,
    sent,
    gates,
    budget,
    adapter,
    manager,
    background,
    setDown: (v: boolean) => (down = v),
    /** Hold requests whose URL contains `fragment` until `open(fragment)`. */
    gate: (fragment: string) => gates.set(fragment, () => {}),
    open: async (fragment: string) => {
      gates.get(fragment)?.();
      gates.delete(fragment);
      await flush();
    },
  };
}

const ref = (username: string): AccountRef => ({
  id: accountId("reddit", "www.reddit.com", username),
  source: "reddit",
  instance: "www.reddit.com",
  username,
  isGuest: false,
});

const stored = (username: string, addedAt: number): StoredAccount => ({
  ref: ref(username),
  secret: { source: "reddit", sessionCookie: `sess-${username}` },
  addedAt,
});

/** Persist `accounts` with `active` as the active one, and their cookies. */
function seed(
  w: ReturnType<typeof world>,
  usernames: string[],
  active: string | null,
) {
  mockStore.set(
    "janus.accounts.v1",
    JSON.stringify(usernames.map((u, i) => stored(u, i + 1))),
  );
  mockStore.set(
    "janus.redditActive.v1",
    JSON.stringify({ id: active ? ref(active).id : null }),
  );
  for (const u of usernames) w.jar.stored.set(u, `sess-${u}`);
}

beforeEach(() => {
  __resetRoutesForTests();
  mockStore.clear();
  clearOutbox();
  FEED_CACHE.clear();
  COMMENTS_CACHE.removeWhere(() => true);
});

// --- Tests -------------------------------------------------------------------

describe("an account Reddit locked", () => {
  const lockOf = (w: ReturnType<typeof world>, username: string) =>
    w.manager.redditAccounts().find((r) => r.username === username)
      ?.restriction;

  it("is found out at launch, stays signed in, and isn't stored as locked", async () => {
    const w = world({ gql: true, locked: ["bob"] });
    seed(w, ["alice", "bob"], "bob");
    await w.manager.init();
    expect(lockOf(w, "bob")).toBeUndefined();
    const heard = jest.fn();
    // The UI has something new to show, and nobody new is signed in.
    expect(await w.manager.confirmSessions(heard)).toEqual({
      changed: false,
      ended: [],
    });
    expect(heard.mock.calls).toEqual([["details", ref("bob")]]);
    expect(lockOf(w, "bob")).toEqual({ kind: "locked" });
    expect(w.adapter.account.username).toBe("bob");
    expect(JSON.stringify(await loadAccounts())).not.toContain("locked");
  });

  it("is found out on a switch, and forgotten once Reddit lifts it", async () => {
    const locked = ["alice"];
    const w = world({ gql: true, locked });
    seed(w, ["alice", "bob"], "bob");
    await w.manager.init();
    expect((await w.manager.switchReddit("alice")).ok).toBe(true);
    expect(lockOf(w, "alice")).toEqual({ kind: "locked" });
    expect(lockOf(w, "bob")).toBeUndefined();
    locked.length = 0;
    await w.manager.switchReddit("bob");
    await w.manager.switchReddit("alice");
    expect(lockOf(w, "alice")).toBeUndefined();
  });

  it("is found out at sign-in, without storing it", async () => {
    const w = world({ gql: true, locked: ["carol"] });
    await w.manager.init();
    w.jar.current = "sess-carol";
    await w.manager.completeRedditLogin({
      mode: "webview",
      capturedCookie: "sess-carol",
    });
    expect(lockOf(w, "carol")).toEqual({ kind: "locked" });
    expect(JSON.stringify(await loadAccounts())).not.toContain("locked");
  });
});

describe("multiple Reddit accounts — launch", () => {
  it("restores ONLY the active account; the others are listed, untouched", async () => {
    const w = world();
    seed(w, ["alice", "bob"], "bob");
    await w.manager.init();
    // Signed in from the stored identity: nothing was asked yet.
    expect(w.adapter.account.username).toBe("bob");
    expect(w.sent).toEqual([]);
    expect(await w.manager.confirmSessions()).toEqual({
      changed: false,
      ended: [],
    });
    // Its session is stored again: Reddit renews the cookie as it's used.
    expect(w.jar.log).toEqual(["install:bob", "save:bob"]);
    expect(w.sent.filter((s) => s.url.includes("/user/me"))).toHaveLength(1);
    expect(w.manager.redditAccounts()).toEqual([
      expect.objectContaining({ username: "alice", active: false }),
      expect.objectContaining({ username: "bob", active: true }),
    ]);
    // Only the active one is a signed-in identity (cache keys, poller).
    expect(w.manager.accounts().map((a) => a.username)).toEqual(["bob"]);
  });

  it("migrates a pre-multi-account store: the most recently stored Reddit entry is active", async () => {
    const w = world();
    // Old shape: no addedAt, no active key; re-login appended a second one.
    mockStore.set(
      "janus.accounts.v1",
      JSON.stringify([
        { ref: ref("alice"), secret: { source: "reddit", sessionCookie: "x" } },
        { ref: ref("bob"), secret: { source: "reddit", sessionCookie: "y" } },
      ]),
    );
    w.jar.stored.set("alice", "sess-alice");
    w.jar.stored.set("bob", "sess-bob");
    await w.manager.init();
    expect(w.adapter.account.username).toBe("bob");
    expect(JSON.parse(mockStore.get("janus.redditActive.v1")!)).toEqual({
      id: ref("bob").id,
    });
    expect((await loadAccounts()).map((a) => a.addedAt)).toEqual([0, 1]);
  });

  it("an expired active session at launch is marked needs-sign-in, not forgotten", async () => {
    const w = world();
    seed(w, ["alice"], "alice");
    w.sessions.delete("sess-alice"); // signed out on the web
    await w.manager.init();
    expect(await w.manager.confirmSessions()).toEqual({
      changed: true,
      ended: [ref("alice")],
    });
    expect(w.adapter.account.isGuest).toBe(true);
    // A guest's reads must not go out with somebody's cookie.
    expect(w.jar.current).toBeNull();
    expect(w.manager.redditAccounts()).toEqual([
      expect.objectContaining({
        username: "alice",
        active: false,
        needsSignIn: true,
      }),
    ]);
    expect((await loadAccounts())[0].needsSignIn).toBe(true);
    // Reddit's own word: later launches don't try it again.
    w.sent.length = 0;
    const next = new AccountManager({
      factories: {
        createReddit: () => w.adapter,
        createLemmy: () => ({ source: "lemmy" }) as unknown as SourceAdapter,
      },
      defaultLemmyInstance: "lemmy.ml",
      redditJar: w.jar,
    });
    await next.init();
    expect(w.sent).toEqual([]);
  });

  it.each([
    [
      "opening the sign-in page",
      (w: ReturnType<typeof world>) => w.manager.prepareRedditLogin(),
    ],
    [
      "removing the account",
      (w: ReturnType<typeof world>) => w.manager.removeReddit(ref("alice").id),
    ],
    [
      "switching to another",
      (w: ReturnType<typeof world>) => w.manager.switchReddit("bob"),
    ],
  ])(
    "%s during the launch check isn't a session that ended",
    async (_, act) => {
      const w = world({ gql: true });
      seed(w, ["alice", "bob"], "alice");
      await w.manager.init();
      w.gate("gql-fed");
      const asked = w.manager.confirmSessions();
      await flush();
      const acted = act(w);
      await flush();
      await w.open("gql-fed");
      await acted;
      expect(await asked).toEqual({ changed: false, ended: [] });
    },
  );

  it("Reddit closing /user/me on every route signs nobody out", async () => {
    // Dec 2026: a 403 there was read as "your session is dead", at launch
    // and again on every new sign-in.
    const w = world({ refuseMeOn: ["www", "oauth", "old"], session: true });
    seed(w, ["alice"], "alice");
    await w.manager.init();
    expect(await w.manager.confirmSessions()).toEqual({
      changed: false,
      ended: [],
    });
    expect(w.adapter.account.username).toBe("alice");
    expect((await loadAccounts())[0].needsSignIn).toBeUndefined();
  });

  it("an account an old build signed out by mistake comes back by itself", async () => {
    const w = world();
    seed(w, ["alice", "bob"], null);
    const list = JSON.parse(mockStore.get("janus.accounts.v1")!);
    list[1].needsSignIn = true; // no sessionRefused: not Reddit's word
    mockStore.set("janus.accounts.v1", JSON.stringify(list));
    await w.manager.init();
    expect(w.adapter.account.username).toBe("bob");
    await w.manager.confirmSessions();
    expect(w.manager.redditAccounts()[1]).toMatchObject({
      username: "bob",
      active: true,
      needsSignIn: false,
    });
    expect((await loadAccounts())[1].needsSignIn).toBeUndefined();
    expect(JSON.parse(mockStore.get("janus.redditActive.v1")!)).toEqual({
      id: ref("bob").id,
    });
  });

  it("so does the only account, left inactive without a mark", async () => {
    // Adding a second account failed on that build, and so did going back.
    const w = world();
    seed(w, ["alice"], null);
    await w.manager.init();
    expect(w.adapter.account.username).toBe("alice");
    expect(w.jar.current).toBe("sess-alice");
    await w.manager.confirmSessions();
    expect(JSON.parse(mockStore.get("janus.redditActive.v1")!)).toEqual({
      id: ref("alice").id,
    });
  });

  it("nobody is picked when it could have been either of two", async () => {
    const w = world();
    seed(w, ["alice", "bob"], null);
    await w.manager.init();
    expect(w.adapter.account.isGuest).toBe(true);
    expect(w.manager.redditAccounts()).toHaveLength(2);
  });

  it("a guest launch empties a jar somebody's session was left in", async () => {
    const w = world();
    seed(w, [], null);
    w.jar.current = "sess-carol"; // a sign-in that failed halfway
    await w.manager.init();
    expect(w.jar.current).toBeNull();
    // Nothing there: the guest keeps its cookies.
    w.jar.log.length = 0;
    await w.manager.cancelRedditLogin();
    expect(w.jar.log).toEqual([]);
  });
});

describe("switchReddit — the serial swap", () => {
  it("never lets a request out with a half-swapped jar", async () => {
    const w = world();
    seed(w, ["alice", "bob"], "alice");
    await w.manager.init();
    w.jar.log = [];
    w.sent.length = 0;

    // A background listing is mid-flight as alice when the user taps bob.
    w.gate("/r/slow");
    const inFlight = w.background("/r/slow/hot");
    await flush();
    const switching = w.manager.switchReddit("bob");
    await flush();
    expect(w.manager.isSwitchingReddit()).toBe(true);
    // Nothing touched the jar while alice's request is still out.
    expect(w.jar.log).toEqual([]);
    // New requests during the swap are refused, not sent.
    await expect(w.background("/r/during/hot")).rejects.toBeInstanceOf(
      SessionSwitchError,
    );

    await w.open("/r/slow");
    await expect(inFlight).resolves.toMatchObject({ data: { who: "alice" } });
    const result = await switching;
    expect(result).toEqual({
      ok: true,
      account: expect.objectContaining({ username: "bob" }),
    });

    // The swap: save alice's (refreshed) cookie, clear, install bob, keep bob's.
    expect(w.jar.log).toEqual([
      "save:alice",
      "clear",
      "install:bob",
      "save:bob",
    ]);
    // Every request saw a whole jar: alice before, bob from validation on.
    expect(w.sent.map((s) => s.jar)).toEqual(["sess-alice", "sess-bob"]);
    expect(w.sent[1].url).toMatch(/\/user\/me\/about/);
    expect(w.sent.some((s) => s.jar === null)).toBe(false);

    // After: the budget is open again and requests go out as bob.
    await expect(w.background("/r/after/hot")).resolves.toMatchObject({
      data: { who: "bob" },
    });
    expect(w.adapter.account.username).toBe("bob");
    expect(w.manager.isSwitchingReddit()).toBe(false);
    expect(JSON.parse(mockStore.get("janus.redditActive.v1")!)).toEqual({
      id: ref("bob").id,
    });
  });

  it("an expired session: marks it needs-sign-in and falls back to the previous account", async () => {
    const w = world();
    seed(w, ["alice", "bob"], "alice");
    await w.manager.init();
    w.sessions.delete("sess-bob");
    const result = await w.manager.switchReddit("bob");
    expect(result).toMatchObject({
      ok: false,
      reason: "expired",
      active: expect.objectContaining({ username: "alice" }),
    });
    expect(w.adapter.account.username).toBe("alice");
    expect(w.jar.current).toBe("sess-alice");
    const bob = w.manager.redditAccounts().find((r) => r.username === "bob")!;
    expect(bob.needsSignIn).toBe(true);
    expect(
      (await loadAccounts()).find((a) => a.ref.username === "bob")?.needsSignIn,
    ).toBe(true);
    // Still alice everywhere afterwards.
    await expect(w.background("/r/x/hot")).resolves.toMatchObject({
      data: { who: "alice" },
    });
    expect(JSON.parse(mockStore.get("janus.redditActive.v1")!)).toEqual({
      id: ref("alice").id,
    });
  });

  it("a missing stored cookie counts as expired too (nothing installed)", async () => {
    const w = world();
    seed(w, ["alice", "bob"], "alice");
    await w.manager.init();
    w.jar.stored.delete("bob");
    const result = await w.manager.switchReddit("bob");
    expect(result).toMatchObject({ ok: false, reason: "expired" });
    expect(w.adapter.account.username).toBe("alice");
  });

  it("Reddit unreachable: stays on the previous account without marking the target", async () => {
    const w = world();
    seed(w, ["alice", "bob"], "alice");
    await w.manager.init();
    w.setDown(true);
    const result = await w.manager.switchReddit("bob");
    expect(result).toMatchObject({
      ok: false,
      reason: "network",
      active: expect.objectContaining({ username: "alice" }),
    });
    expect(w.adapter.account.username).toBe("alice"); // offline reinstate
    expect(w.jar.current).toBe("sess-alice");
    expect(
      w.manager.redditAccounts().find((r) => r.username === "bob")?.needsSignIn,
    ).toBe(false);
  });

  it("serializes concurrent switches (one swap at a time)", async () => {
    const w = world();
    seed(w, ["alice", "bob", "carol"], "alice");
    await w.manager.init();
    w.jar.log = [];
    const [a, b] = await Promise.all([
      w.manager.switchReddit("bob"),
      w.manager.switchReddit("carol"),
    ]);
    expect(a.ok && b.ok).toBe(true);
    expect(w.jar.log).toEqual([
      "save:alice",
      "clear",
      "install:bob",
      "save:bob",
      "save:bob",
      "clear",
      "install:carol",
      "save:carol",
    ]);
    expect(w.adapter.account.username).toBe("carol");
  });

  it("a host that refuses the check hands over to the next, inside the hold", async () => {
    const w = world({ refuseMeOn: ["www"] });
    seed(w, ["alice", "bob"], "alice");
    await w.manager.init();
    w.sent.length = 0;
    const result = await w.manager.switchReddit("bob");
    expect(result).toEqual({
      ok: true,
      account: expect.objectContaining({ username: "bob" }),
    });
    expect(w.sent.map((s) => new URL(s.url).host)).toEqual([
      "www.reddit.com",
      "oauth.reddit.com",
    ]);
    expect(w.sent.every((s) => s.jar === "sess-bob")).toBe(true);
  });

  it("with 'App API' first, and JSON refusing, the app API says who it is", async () => {
    setReadPreference("gql");
    const w = world({ gql: true, refuseMeOn: ["www", "oauth", "old"] });
    seed(w, ["alice", "bob"], "alice");
    await w.manager.init();
    expect(w.adapter.account.username).toBe("alice");
    w.sent.length = 0;
    const result = await w.manager.switchReddit("bob");
    expect(result).toEqual({
      ok: true,
      account: expect.objectContaining({ username: "bob" }),
    });
    // The page's cookies (the jar only has the session), its token and the
    // question: all inside the hold, all as bob.
    expect(w.sent.map((s) => new URL(s.url).host)).toEqual([
      "www.reddit.com",
      "www.reddit.com",
      expect.stringMatching(/gql-fed\.reddit\.com$/),
    ]);
    expect(w.sent[1].url).toMatch(/\/svc\/shreddit\/token$/);
    expect(w.sent.every((s) => s.jar === "sess-bob")).toBe(true);
  });

  it("switching to the active account is a no-op; an unknown one is refused", async () => {
    const w = world();
    seed(w, ["alice"], "alice");
    await w.manager.init();
    w.jar.log = [];
    expect(await w.manager.switchReddit("alice")).toMatchObject({ ok: true });
    expect(await w.manager.switchReddit("mallory")).toMatchObject({
      ok: false,
      reason: "unknown",
    });
    expect(w.jar.log).toEqual([]);
  });
});

describe("per-account caches across a switch", () => {
  it("each account reads only its own feed cache; viewer-scoped caches are dropped", async () => {
    const w = world();
    seed(w, ["alice", "bob"], "alice");
    await w.manager.init();
    const key = () =>
      accountScopedKey(
        w.manager.accounts().map((a) => a.id),
        "reddit|home|hot",
      );
    const aliceKey = key();
    FEED_CACHE.write(aliceKey, { items: ["alice's home"] }, Date.now());
    COMMENTS_CACHE.write("reddit:t3_1:best", { items: ["alice voted"] }, 1);

    await w.manager.switchReddit("bob");
    const bobKey = key();
    expect(bobKey).not.toBe(aliceKey);
    expect(FEED_CACHE.read(bobKey, Date.now(), 60_000)).toBeNull();
    // Alice's stays for when she's back (painted instantly)…
    expect(FEED_CACHE.read(aliceKey, Date.now(), 60_000)?.value).toEqual({
      items: ["alice's home"],
    });
    // …but comment pages carried alice's votes: gone.
    expect(COMMENTS_CACHE.read("reddit:t3_1:best", 2, 60_000)).toBeNull();

    await w.manager.switchReddit("alice");
    expect(key()).toBe(aliceKey);
  });
});

describe("adding another Reddit account", () => {
  it("the WebView starts from an empty jar; the new account becomes active", async () => {
    const w = world();
    seed(w, ["alice"], "alice");
    await w.manager.init();
    w.jar.log = [];

    await w.manager.prepareRedditLogin();
    expect(w.jar.log).toEqual(["save:alice", "clear"]);
    expect(w.jar.current).toBeNull();
    expect(w.adapter.account.isGuest).toBe(true);

    // The WebView signs carol in: Reddit drops her session in the jar.
    w.jar.current = "sess-carol";
    const account = await w.manager.completeRedditLogin({
      mode: "webview",
      capturedCookie: "sess-carol",
    });
    expect(account.username).toBe("carol");
    expect(w.adapter.account.username).toBe("carol");
    expect(w.jar.stored.get("carol")).toBe("sess-carol");
    expect(
      w.manager.redditAccounts().map((r) => [r.username, r.active]),
    ).toEqual([
      ["alice", false],
      ["carol", true],
    ]);
    const persisted = await loadAccounts();
    expect(persisted.map((a) => a.ref.username)).toEqual(["alice", "carol"]);
    expect(
      (persisted[1].secret as { sessionCookie: string }).sessionCookie,
    ).toBe("sess-carol");
    // Alice is still switchable — her session was saved before the clear.
    expect(await w.manager.switchReddit("alice")).toMatchObject({ ok: true });
  });

  it("a cancelled login puts the previous account back", async () => {
    const w = world();
    seed(w, ["alice"], "alice");
    await w.manager.init();
    await w.manager.prepareRedditLogin();
    expect(w.adapter.account.isGuest).toBe(true);
    const back = await w.manager.cancelRedditLogin();
    expect(back?.username).toBe("alice");
    expect(w.adapter.account.username).toBe("alice");
    expect(w.jar.current).toBe("sess-alice");
  });

  it("so does one cancelled after a failed try and 'Sign in again'", async () => {
    const w = world();
    seed(w, ["alice"], "alice");
    await w.manager.init();
    await w.manager.prepareRedditLogin();
    w.jar.current = "sess-unknown";
    await expect(
      w.manager.completeRedditLogin({ mode: "webview", capturedCookie: "x" }),
    ).rejects.toThrow("didn't complete");
    await w.manager.prepareRedditLogin();
    expect((await w.manager.cancelRedditLogin())?.username).toBe("alice");
    expect(w.jar.current).toBe("sess-alice");
    // Put back once: a later login that nobody was signed in for has no one.
    await w.manager.removeReddit(ref("alice").id);
    await w.manager.prepareRedditLogin();
    expect(await w.manager.cancelRedditLogin()).toBeNull();
  });

  it("a sign-in that failed after its cookie arrived leaves no session behind", async () => {
    const w = world();
    seed(w, [], null);
    await w.manager.init();
    await w.manager.prepareRedditLogin();
    w.jar.current = "sess-unknown";
    await expect(
      w.manager.completeRedditLogin({ mode: "webview", capturedCookie: "x" }),
    ).rejects.toThrow("didn't complete");
    expect(await w.manager.cancelRedditLogin()).toBeNull();
    expect(w.jar.current).toBeNull();
  });

  describe("closed while its last step is running", () => {
    /** Sign bob in, and close the login before Reddit has said who it is. */
    async function closeDuringCheck(w: ReturnType<typeof world>) {
      await w.manager.init();
      await w.manager.prepareRedditLogin();
      w.jar.current = "sess-bob";
      w.gate("/user/me/about");
      const completing = w.manager.completeRedditLogin({
        mode: "webview",
        capturedCookie: "sess-bob",
      });
      await flush();
      const closing = w.manager.cancelRedditLogin();
      await w.open("/user/me/about");
      expect((await completing).username).toBe("bob");
      return closing;
    }
    const stored = async () =>
      (await loadAccounts()).map((a) => [a.ref.username, !!a.needsSignIn]);

    it("you go on as the account you were, and the new one is listed", async () => {
      const w = world();
      seed(w, ["alice"], "alice");
      expect((await closeDuringCheck(w))?.username).toBe("alice");
      expect(w.adapter.account.username).toBe("alice");
      expect(w.jar.current).toBe("sess-alice");
      expect(JSON.parse(mockStore.get("janus.redditActive.v1")!)).toEqual({
        id: ref("alice").id,
      });
      expect(await stored()).toEqual([
        ["alice", false],
        ["bob", false],
      ]);
      expect(await w.manager.switchReddit("bob")).toMatchObject({ ok: true });
    });

    it("the new one stays when there was none, or it can't go back", async () => {
      const w = world();
      seed(w, [], null);
      expect((await closeDuringCheck(w))?.username).toBe("bob");

      const w2 = world();
      seed(w2, ["alice"], "alice");
      w2.sessions.delete("sess-alice");
      expect((await closeDuringCheck(w2))?.username).toBe("bob");
      expect(await stored()).toEqual([
        ["alice", true],
        ["bob", false],
      ]);
    });
  });

  it("re-signing into an expired account clears its needs-sign-in mark", async () => {
    const w = world();
    seed(w, ["alice"], "alice");
    w.sessions.delete("sess-alice");
    await w.manager.init();
    await w.manager.confirmSessions();
    expect(w.manager.redditAccounts()[0].needsSignIn).toBe(true);
    await w.manager.prepareRedditLogin();
    w.sessions.set("sess-alice-2", "alice");
    w.jar.current = "sess-alice-2";
    await w.manager.completeRedditLogin({
      mode: "webview",
      capturedCookie: "sess-alice-2",
    });
    expect(w.manager.redditAccounts()).toEqual([
      expect.objectContaining({
        username: "alice",
        active: true,
        needsSignIn: false,
      }),
    ]);
    expect((await loadAccounts())[0].needsSignIn).toBeUndefined();
  });
});

describe("removing a Reddit account", () => {
  it("the active one: jar emptied, session + caches + queued actions forgotten", async () => {
    const w = world();
    seed(w, ["alice", "bob"], "alice");
    await w.manager.init();
    const aliceKey = accountScopedKey([ref("alice").id], "reddit|home|hot");
    FEED_CACHE.write(aliceKey, { items: [1] }, Date.now());
    // A vote queued as alice (the resolver stamps the live account).
    setOutboxAccountResolver(() => ({ id: ref("alice").id, label: "u/alice" }));
    enqueueVote("reddit:www.reddit.com:post:t3_1", Vote.Up);
    setOutboxAccountResolver(null);
    expect(listOutbox()).toHaveLength(1);

    const r = await w.manager.removeReddit(ref("alice").id);
    expect(r).toEqual({ wasActive: true });
    expect(w.adapter.account.isGuest).toBe(true);
    expect(w.jar.current).toBeNull();
    expect(w.jar.stored.has("alice")).toBe(false);
    expect(FEED_CACHE.read(aliceKey, Date.now(), 60_000)).toBeNull();
    expect(listOutbox()).toHaveLength(0);
    expect(w.manager.redditAccounts().map((x) => x.username)).toEqual(["bob"]);
    expect((await loadAccounts()).map((a) => a.ref.username)).toEqual(["bob"]);
    expect(JSON.parse(mockStore.get("janus.redditActive.v1")!)).toEqual({
      id: null,
    });
  });

  it("an inactive one leaves the live session alone", async () => {
    const w = world();
    seed(w, ["alice", "bob"], "alice");
    await w.manager.init();
    w.jar.log = [];
    expect(await w.manager.removeReddit(ref("bob").id)).toEqual({
      wasActive: false,
    });
    expect(w.jar.log).toEqual(["forget:bob"]);
    expect(w.adapter.account.username).toBe("alice");
  });

  it("logout(redditAccount) removes it the same way", async () => {
    const w = world();
    seed(w, ["alice"], "alice");
    await w.manager.init();
    await w.manager.logout(w.adapter.account);
    expect(w.manager.redditAccounts()).toEqual([]);
    expect(w.adapter.account.isGuest).toBe(true);
  });
});
