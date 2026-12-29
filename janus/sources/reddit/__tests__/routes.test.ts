import {
  ForbiddenError,
  NotAuthenticatedError,
  NotFoundError,
  ParseError,
  RateLimitError,
} from "../../../core/errors";
import { isPreflight, preflight } from "../routeMarks";
import {
  COOLDOWN_BASE_MS,
  COOLDOWN_MAX_MS,
  GUEST_ROUTES,
  __resetRoutesForTests,
  classifyPath,
  clearRouteHealth,
  isGuestAccountId,
  isRouteCooling,
  noteEmptyPage,
  noteRouteBlocked,
  noteRouteOk,
  pagesFirst,
  readPreference,
  reportRouteEvent,
  routeOrder,
  routeSnapshot,
  routedTransport,
  routesToTry,
  setReadPreference,
  setRouteEventHandler,
  setRouteOverrides,
  type RouteEvent,
  type RouteStore,
} from "../routes";
import type { RedditTransport, RequestOptions } from "../transport";

let t = 1_000_000;
beforeEach(() => {
  t = 1_000_000;
  __resetRoutesForTests({ now: () => t });
});

const ME = "reddit:www.reddit.com:user:me";
const GUEST = "reddit:www.reddit.com:user:__guest__";
/** Feeds, signed in: www refuses them since Nov 2026. */
const FEEDS = ["oauth", "gql", "www", "old", "page"];

describe("classifyPath", () => {
  it.each([
    ["/search.json", "search"],
    ["/r/pics/search.json", "search"],
    ["/user/me/m/news/search.json", "search"],
    ["/api/info.json", "info"],
    ["/by_id/t3_x.json", "info"],
    ["/comments/abc.json", "comments"],
    ["/r/pics/comments/abc/x.json", "comments"],
    ["/message/inbox.json", "inbox"],
    ["/subreddits/search.json", "subreddits"],
    ["/subreddits/mine/subscriber.json", "subreddits"],
    ["/api/multi/mine.json", "multi"],
    ["/r/pics/about.json", "community"],
    ["/r/pics/about/rules.json", "community"],
    ["/r/pics/wiki/index.json", "community"],
    ["/user/spez/about.json", "user"],
    ["/user/spez/submitted.json", "user"],
    ["/users/search.json", "user"],
    ["/hot.json", "listing"],
    ["/best.json", "listing"],
    ["/r/pics/new.json", "listing"],
    ["/r/popular/hot.json", "listing"],
    ["/user/me/m/news/top.json", "listing"],
    ["/api/v1/me.json", "other"],
  ])("%s → %s", (path, op) => {
    expect(classifyPath(`${path}?raw_json=1`)).toBe(op);
  });
});

describe("route health", () => {
  it("three blocks in a row cool a host for an hour, doubling to a day", () => {
    noteRouteBlocked(ME, "search", "oauth");
    noteRouteBlocked(ME, "search", "oauth");
    expect(isRouteCooling(ME, "search", "oauth")).toBe(false);
    noteRouteBlocked(ME, "search", "oauth");
    expect(isRouteCooling(ME, "search", "oauth")).toBe(true);
    expect(routesToTry(ME, "search")).toEqual(["gql", "old", "page"]);

    const waits: number[] = [];
    for (let i = 0; i < 6; i++) {
      const start = t;
      while (isRouteCooling(ME, "search", "oauth")) t += 60_000;
      waits.push(t - start);
      // Once it has cooled, a single refusal cools it again.
      noteRouteBlocked(ME, "search", "oauth");
    }
    expect(waits[0]).toBeGreaterThanOrEqual(COOLDOWN_BASE_MS);
    expect(waits[0]).toBeLessThan(COOLDOWN_BASE_MS + 60_000);
    expect(waits[1]).toBeGreaterThanOrEqual(2 * COOLDOWN_BASE_MS);
    expect(waits[5]).toBeLessThan(COOLDOWN_MAX_MS + 60_000);
    expect(waits[5]).toBeGreaterThanOrEqual(COOLDOWN_MAX_MS);
  });

  it("refusals already on their way when a host cools don't add up", () => {
    // Twenty replies asked for at once, all refused.
    for (let i = 0; i < 20; i++) noteRouteBlocked(ME, "comments", "www");
    t += COOLDOWN_BASE_MS;
    expect(isRouteCooling(ME, "comments", "www")).toBe(false);
  });

  it("an answer after a cooldown gives the host its three tries back", () => {
    for (let i = 0; i < 3; i++) noteRouteBlocked(ME, "listing", "oauth");
    t += COOLDOWN_BASE_MS;
    noteRouteOk(ME, "listing", "oauth");
    noteRouteBlocked(ME, "listing", "oauth");
    expect(isRouteCooling(ME, "listing", "oauth")).toBe(false);
  });

  it("a success forgets the blocks; accounts and ops are separate", () => {
    noteRouteBlocked(ME, "listing", "www");
    noteRouteBlocked(ME, "listing", "www");
    noteRouteOk(ME, "listing", "www");
    noteRouteBlocked(ME, "listing", "www");
    expect(isRouteCooling(ME, "listing", "www")).toBe(false);
    for (let i = 0; i < 3; i++) noteRouteBlocked("guest", "listing", "www");
    expect(isRouteCooling("guest", "listing", "www")).toBe(true);
    expect(isRouteCooling(ME, "listing", "www")).toBe(false);
    expect(isRouteCooling("guest", "comments", "www")).toBe(false);
  });

  it("with every host cooling, the first is still probed", () => {
    for (const r of ["www", "oauth", "gql", "old", "page"] as const)
      for (let i = 0; i < 3; i++) noteRouteBlocked(ME, "listing", r);
    expect(routesToTry(ME, "listing")).toEqual(["oauth"]);
  });

  it("with every host cooling, the one refusing for the shortest time is probed", () => {
    // JSON closed for weeks: every refusal doubled its cooldown.
    for (const r of ["www", "oauth", "old"] as const)
      for (let i = 0; i < 3; i++) noteRouteBlocked(ME, "multi", r);
    t += COOLDOWN_BASE_MS;
    for (const r of ["www", "oauth", "old"] as const)
      noteRouteBlocked(ME, "multi", r);
    expect(routesToTry(ME, "multi")).toEqual(["gql"]);
    // Then a network the app API's edge turns away, for a moment.
    for (let i = 0; i < 3; i++) noteRouteBlocked(ME, "multi", "gql");
    expect(isRouteCooling(ME, "multi", "gql")).toBe(true);
    expect(routesToTry(ME, "multi")).toEqual(["gql"]);
  });
});

describe("setRouteOverrides", () => {
  it("reorders and drops known hosts only; page only for search", () => {
    setRouteOverrides({
      version: 1,
      ops: {
        listing: ["oauth", "www", "evil.example", "oauth"],
        search: ["page"],
        comments: ["page", "old"],
        info: ["page", "old"],
        nonsense: ["www"],
        multi: [],
      },
    });
    expect(routeOrder("listing")).toEqual(["oauth", "www"]);
    expect(routeOrder("search")).toEqual(["page"]);
    expect(routeOrder("comments")).toEqual(["page", "old"]);
    // The page route exists only for search, feeds and threads.
    expect(routeOrder("info")).toEqual(["old"]);
    // An empty order is dropped: the built-in one, app API included.
    expect(routeOrder("multi")).toEqual(["www", "oauth", "gql", "old"]);
    setRouteOverrides({
      version: 1,
      ops: { listing: ["gql", "www"], other: ["gql", "www"] },
    });
    // The app API may serve any op but `other`.
    expect(routeOrder("listing")).toEqual(["gql", "www"]);
    expect(routeOrder("other")).toEqual(["www"]);
    // {} and anything unreadable: the built-in orders, the app API in them.
    setRouteOverrides({});
    expect(routeOrder("listing")).toEqual(FEEDS);
    setRouteOverrides("garbage");
    expect(routeOrder("search")).toEqual(["oauth", "gql", "old", "page"]);
  });
});

describe("routedTransport", () => {
  const fake = (respond: (url: string, opts: any) => unknown) => {
    const calls: string[] = [];
    const inner = {
      request: async (url: string, opts: any = {}) => {
        calls.push(url);
        const r = respond(url, opts);
        if (r instanceof Error) throw r;
        return r;
      },
    } as unknown as RedditTransport;
    return { routed: routedTransport(inner, () => ME), calls };
  };

  it("falls through a blocked host to the next, and reports it once", async () => {
    const events: RouteEvent[] = [];
    setRouteEventHandler((e) => events.push(e));
    const { routed, calls } = fake((u) =>
      u.startsWith("https://www.") ? new ForbiddenError() : { ok: 1 },
    );
    await expect(
      routed.request("https://www.reddit.com/comments/x.json?raw_json=1"),
    ).resolves.toEqual({ ok: 1 });
    await routed.request("https://www.reddit.com/comments/x.json?raw_json=1");
    expect(calls).toEqual([
      "https://www.reddit.com/comments/x.json?raw_json=1",
      "https://oauth.reddit.com/comments/x.json?raw_json=1",
      "https://www.reddit.com/comments/x.json?raw_json=1",
      "https://oauth.reddit.com/comments/x.json?raw_json=1",
    ]);
    expect(events).toEqual([
      { op: "comments", route: "www", outcome: "blocked", code: "FORBIDDEN" },
      { op: "comments", route: "oauth", outcome: "fallback_ok" },
    ]);
  });

  it("an HTML page where JSON was expected counts as a block", async () => {
    const { routed, calls } = fake((u) =>
      u.includes("oauth.") ? new ParseError("not json") : { ok: 2 },
    );
    await expect(
      routed.request("https://www.reddit.com/api/info.json?id=t3_x"),
    ).resolves.toEqual({ ok: 2 });
    expect(calls.map((c) => new URL(c).host)).toEqual([
      "oauth.reddit.com",
      "old.reddit.com",
    ]);
  });

  it("never falls through on a rate limit or a real 404", async () => {
    for (const err of [new RateLimitError(9), new NotFoundError()]) {
      const { routed, calls } = fake(() => err);
      await expect(
        routed.request("https://www.reddit.com/comments/x.json"),
      ).rejects.toBe(err);
      expect(calls).toHaveLength(1);
    }
  });

  it("throws the first host's error when every host refuses", async () => {
    const first = new ForbiddenError("www said no");
    const { routed } = fake((u) =>
      u.startsWith("https://www.") ? first : new ForbiddenError("other"),
    );
    await expect(
      routed.request("https://www.reddit.com/comments/x.json"),
    ).rejects.toBe(first);
  });

  it("leaves writes, text pages and other hosts alone", async () => {
    const { routed, calls } = fake(() => new ForbiddenError());
    await expect(
      routed.request("https://www.reddit.com/api/vote", { method: "POST" }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      routed.request("https://www.reddit.com/svc/shreddit/search/?q=x", {
        parse: "text",
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      routed.request("https://i.redd.it/x.jpg"),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(calls).toHaveLength(3);
  });
});

describe("noteEmptyPage", () => {
  it("reports a whole page that parsed to nothing, once; ignores small pages", () => {
    const events: RouteEvent[] = [];
    setRouteEventHandler((e) => events.push(e));
    noteEmptyPage("listing", "x".repeat(10));
    noteEmptyPage("listing", "x".repeat(60_000));
    noteEmptyPage("listing", "x".repeat(60_000));
    expect(events).toEqual([
      { op: "listing", route: "page", outcome: "empty_page" },
    ]);
  });
});

describe("orders with the app API", () => {
  beforeEach(() => __resetRoutesForTests({ now: () => t, gqlOrders: true }));

  it("signed out reads lead with the app API; signed in it backs up JSON", () => {
    expect(isGuestAccountId(GUEST)).toBe(true);
    expect(isGuestAccountId(ME)).toBe(false);
    expect(isGuestAccountId("guest")).toBe(false);
    expect(routeOrder("listing", GUEST)).toEqual(GUEST_ROUTES.listing);
    expect(routeOrder("listing", ME)).toEqual(FEEDS);
    // No account: the signed-in order, as before.
    expect(routeOrder("search")).toEqual(["oauth", "gql", "old", "page"]);
    expect(routeOrder("write", GUEST)).toEqual(["www", "oauth", "gql", "page"]);
  });

  it("validates each remote section on its own", () => {
    setRouteOverrides({
      version: 1,
      ops: {
        listing: ["gql", "www", "gql", "evil.example", "oauth"],
        info: ["page", "gql", "oauth"],
        write: ["www", "gql", "oauth", "page"],
        "write:comment": ["www", "page", "gql"],
        "write:vote": ["gql", "www"],
        "write:frobnicate": ["www"],
        "write:": ["www"],
        nonsense: ["gql"],
      },
      guestOps: {
        search: ["page", "gql"],
        listing: ["gql", "page"],
        "write:vote": ["page"],
        write: ["page"],
      },
    });
    expect(routeOrder("listing", ME)).toEqual(["gql", "www", "oauth"]);
    expect(routeOrder("info", ME)).toEqual(["gql", "oauth"]);
    expect(routeOrder("write:comment", ME)).toEqual(["www", "page", "gql"]);
    expect(routeOrder("write:vote", ME)).toEqual(["gql", "www"]);
    // Every other write takes the order for every write.
    expect(routeOrder("write:del", ME)).toEqual([
      "www",
      "gql",
      "oauth",
      "page",
    ]);
    expect(routeOrder("write:save", ME)).toEqual([
      "www",
      "gql",
      "oauth",
      "page",
    ]);
    // Signed out only the guest orders apply, and guests don't write.
    expect(routeOrder("search", GUEST)).toEqual(["page", "gql"]);
    expect(routeOrder("listing", GUEST)).toEqual(["gql", "page"]);
    expect(routeOrder("info", GUEST)).toEqual(GUEST_ROUTES.info);
    expect(routeOrder("search", ME)).toEqual(["oauth", "gql", "old", "page"]);
    expect(routeOrder("write:vote", GUEST)).toEqual(["gql", "www"]);

    setRouteOverrides({ version: 1, ops: ["listing"], guestOps: "x" });
    expect(routeOrder("listing", ME)).toEqual(FEEDS);
    expect(routeOrder("listing", GUEST)).toEqual(GUEST_ROUTES.listing);
  });

  it("the snapshot knows each session's usual first route", () => {
    for (let i = 0; i < 3; i++) noteRouteBlocked(GUEST, "listing", "gql");
    const guest = routeSnapshot(GUEST).find((s) => s.op === "listing")!;
    expect(guest).toEqual({
      op: "listing",
      first: "page",
      usual: "gql",
      preferred: "gql",
      cooling: ["gql"],
    });
    const me = routeSnapshot(ME).find((s) => s.op === "search")!;
    expect(me).toMatchObject({ first: "oauth", usual: "oauth" });
  });

  it("the snapshot's preferred route is the user's pick, where the op has it", () => {
    setReadPreference("page");
    const snap = routeSnapshot(ME);
    const of = (op: string) => snap.find((s) => s.op === op)!;
    expect(of("listing")).toMatchObject({
      first: "page",
      usual: "oauth",
      preferred: "page",
    });
    // No web page for icons; writes never take the preference.
    expect(of("info")).toMatchObject({ preferred: "oauth" });
    expect(of("write")).toMatchObject({ first: "www", preferred: "www" });
  });
});

describe("the built-in orders", () => {
  it("name the app API: first signed out, a stand-in for JSON signed in", () => {
    expect(routeOrder("listing", ME)).toEqual(FEEDS);
    // www refuses feeds and community search, and still serves threads.
    expect(routeOrder("subreddits", ME)[0]).toBe("oauth");
    expect(routeOrder("comments", ME)[0]).toBe("www");
    expect(routeOrder("listing", GUEST)).toEqual([
      "gql",
      "page",
      "www",
      "oauth",
      "old",
    ]);
    expect(routeOrder("write")).toEqual(["www", "oauth", "gql", "page"]);
    expect(routeSnapshot(GUEST).find((s) => s.op === "listing")?.usual).toBe(
      "gql",
    );
  });

  it("read the inbox off the app API before its web page, signed in", () => {
    expect(routeOrder("inbox", ME)).toEqual([
      "www",
      "oauth",
      "gql",
      "old",
      "page",
    ]);
    // A remote order may name the page for the inbox now.
    setRouteOverrides({ version: 1, ops: { inbox: ["page", "www"] } });
    expect(routeOrder("inbox", ME)).toEqual(["page", "www"]);
  });

  it("switched off, leave the app API out for everyone, signed in or not", () => {
    __resetRoutesForTests({ now: () => t, gqlOrders: false });
    expect(routeOrder("listing", ME)).toEqual(["oauth", "www", "old", "page"]);
    expect(routeOrder("listing", GUEST)).toEqual([
      "oauth",
      "www",
      "old",
      "page",
    ]);
    expect(routeOrder("write")).toEqual(["www", "oauth", "page"]);
    expect(routeSnapshot(GUEST).every((s) => s.usual !== "gql")).toBe(true);
  });
});

describe("Read Reddit through", () => {
  const memory = (): RouteStore & { map: Map<string, string> } => {
    const map = new Map<string, string>();
    return {
      map,
      get: (k) => map.get(k),
      set: (k, v) => void map.set(k, v),
      clear: () => map.clear(),
    };
  };

  it("carries 'Read web pages first' over once, and Retry all hosts keeps it", () => {
    const store = memory();
    __resetRoutesForTests({ store, gqlOrders: true });
    store.map.set("pref:pagesFirst", "1");
    expect(readPreference()).toBe("page");
    expect(store.map.get("pref:readFirst")).toBe("page");
    expect(pagesFirst()).toBe(true);
    noteRouteBlocked(ME, "listing", "www");
    clearRouteHealth();
    expect(readPreference()).toBe("page");
    expect(store.map.has(`${ME.toLowerCase()}|listing|www`)).toBe(false);

    setReadPreference("gql");
    expect(pagesFirst()).toBe(false);
    expect(routeOrder("listing", ME)).toEqual([
      "gql",
      "oauth",
      "www",
      "old",
      "page",
    ]);
    // An op without the app API keeps its order.
    expect(routeOrder("other", ME)).toEqual(["www", "oauth", "old"]);
    expect(routeOrder("write:comment", ME)).toEqual([
      "www",
      "oauth",
      "gql",
      "page",
    ]);
    setReadPreference("auto");
    store.map.set("pref:pagesFirst", "1");
    expect(readPreference()).toBe("auto");
  });
});

describe("reportRouteEvent", () => {
  it("reports each app API op's outcome once, by its code", () => {
    const events: RouteEvent[] = [];
    setRouteEventHandler((e) => events.push(e));
    const dead = (code: string): RouteEvent => ({
      op: "search",
      route: "gql",
      outcome: "hash_dead",
      code,
    });
    reportRouteEvent(dead("SearchPosts:c3d31b88"));
    reportRouteEvent(dead("SearchPeople:db3607c1"));
    reportRouteEvent(dead("SearchPosts:c3d31b88"));
    reportRouteEvent({
      op: "search",
      route: "www",
      outcome: "blocked",
      code: "A",
    });
    reportRouteEvent({
      op: "search",
      route: "www",
      outcome: "blocked",
      code: "B",
    });
    expect(events.map((e) => e.code)).toEqual([
      "SearchPosts:c3d31b88",
      "SearchPeople:db3607c1",
      "A",
    ]);
  });

  it("reports a write with a slash in its name with a dot, so analytics keeps it", () => {
    const events: RouteEvent[] = [];
    setRouteEventHandler((e) => events.push(e));
    for (let i = 0; i < 3; i++)
      noteRouteBlocked(ME, "write:media/asset", "www", "FORBIDDEN");
    expect(events.map((e) => [e.op, e.outcome])).toEqual([
      ["write:media.asset", "blocked"],
      ["write:media.asset", "cooled"],
    ]);
    // Health is still kept under the write's own key.
    expect(isRouteCooling(ME, "write:media/asset", "www")).toBe(true);
    expect(isRouteCooling(ME, "write:media.asset" as never, "www")).toBe(false);
  });
});

describe("routedTransport, run by the route runner", () => {
  const recording = (
    respond: (url: string, opts: RequestOptions) => unknown,
  ) => {
    const calls: { url: string; opts: RequestOptions }[] = [];
    const inner = {
      request: async (url: string, opts: RequestOptions = {}) => {
        calls.push({ url, opts });
        const r = respond(url, opts);
        if (r instanceof Error) throw r;
        return r;
      },
    } as unknown as RedditTransport;
    return { inner, calls };
  };

  it("tries exactly the hosts it's given, tells which answered, and keeps that to itself", async () => {
    // Cooling, but the runner has already decided: no filter here.
    for (let i = 0; i < 3; i++) noteRouteBlocked(ME, "listing", "old");
    const events: RouteEvent[] = [];
    setRouteEventHandler((e) => events.push(e));
    const { inner, calls } = recording((u) =>
      u.startsWith("https://oauth.") ? new ForbiddenError() : { ok: 1 },
    );
    const answered: string[] = [];
    await routedTransport(inner, () => ME).request(
      "https://www.reddit.com/r/pics/hot.json",
      { routes: ["oauth", "old"], onRoute: (h) => answered.push(h) },
    );
    expect(calls.map((c) => new URL(c.url).host)).toEqual([
      "oauth.reddit.com",
      "old.reddit.com",
    ]);
    expect(answered).toEqual(["old"]);
    expect(events.map((e) => e.outcome)).toEqual(["blocked"]);
    for (const c of calls) {
      expect(c.opts).not.toHaveProperty("routes");
      expect(c.opts).not.toHaveProperty("onRoute");
      expect(c.opts).not.toHaveProperty("routeKey");
    }
  });

  it("a request that sent nothing isn't a block, and goes no further", async () => {
    const { inner, calls } = recording(() =>
      preflight(new NotAuthenticatedError()),
    );
    await expect(
      routedTransport(inner, () => ME).request(
        "https://www.reddit.com/message/inbox.json",
      ),
    ).rejects.toBeInstanceOf(NotAuthenticatedError);
    expect(calls).toHaveLength(1);
    noteRouteBlocked(ME, "inbox", "www");
    noteRouteBlocked(ME, "inbox", "www");
    expect(isRouteCooling(ME, "inbox", "www")).toBe(false);
  });

  it("strips the runner's options from requests it doesn't route", async () => {
    const { inner, calls } = recording(() => "<html></html>");
    await routedTransport(inner, () => ME).request(
      "https://www.reddit.com/svc/shreddit/search/?q=x",
      { parse: "text", routes: ["www"], onRoute: () => {} },
    );
    expect(calls[0].opts).not.toHaveProperty("routes");
    expect(calls[0].opts).not.toHaveProperty("onRoute");
  });
});

describe("routedWrite", () => {
  const signedIn = { requireAuth: true, auth: { modhash: "mh" } };
  const writer = (
    respond: (url: string, opts: RequestOptions) => unknown,
    opts: Parameters<typeof routedTransport>[2] = {},
  ) => {
    const calls: { url: string; opts: RequestOptions }[] = [];
    const inner = {
      request: async (url: string, o: RequestOptions = {}) => {
        calls.push({ url, opts: o });
        const r = respond(url, o);
        if (r instanceof Error) throw r;
        return r;
      },
    } as unknown as RedditTransport;
    return { routed: routedTransport(inner, () => ME, opts), calls };
  };

  it("sends oauth a fresh signed-in token rather than the jar's", async () => {
    const { routed, calls } = writer(
      (u) => (u.startsWith("https://www.") ? new ForbiddenError() : {}),
      { cookie: async () => "stale", bearer: async () => "fresh" },
    );
    await routed.request("https://www.reddit.com/api/vote", {
      method: "POST",
      ...signedIn,
    });
    expect(calls[1].opts.headers?.Authorization).toBe("Bearer fresh");
  });

  it("with no modhash, www is passed over and oauth still asked", async () => {
    const noModhash = { method: "POST", requireAuth: true, auth: {} };
    const { routed, calls } = writer(() => ({}), {
      bearer: async () => "fresh",
    });
    await routed.request("https://www.reddit.com/api/compose", noModhash);
    expect(calls.map((c) => c.url)).toEqual([
      "https://oauth.reddit.com/api/compose",
    ]);
    expect(calls[0].opts.headers?.Authorization).toBe("Bearer fresh");

    // Nor a session to make a token from: nothing goes out.
    const out = writer(() => ({}), { bearer: async () => undefined });
    const e = await out.routed
      .request("https://www.reddit.com/api/compose", noModhash)
      .catch((x) => x);
    expect(e).toBeInstanceOf(NotAuthenticatedError);
    expect(isPreflight(e)).toBe(true);
    expect(out.calls).toEqual([]);
  });

  it("with no token, oauth is skipped without a mark against it", async () => {
    const first = new ForbiddenError("www said no");
    const { routed, calls } = writer(() => first, {
      bearer: async () => undefined,
    });
    for (let i = 0; i < 3; i++)
      await expect(
        routed.request("https://www.reddit.com/api/vote", {
          method: "POST",
          ...signedIn,
        }),
      ).rejects.toBe(first);
    expect(calls).toHaveLength(3);
    expect(isRouteCooling(ME, "write:vote", "oauth")).toBe(false);
    expect(isRouteCooling(ME, "write:vote", "www")).toBe(true);
  });

  it("keeps health under the key it's given", async () => {
    const { routed } = writer(() => new ForbiddenError(), {
      cookie: async () => "tv2",
    });
    for (let i = 0; i < 3; i++)
      await routed
        .request("https://www.reddit.com/api/multi/user/me/m/x", {
          method: "POST",
          ...signedIn,
          routeKey: "write:multi",
        })
        .catch(() => {});
    expect(isRouteCooling(ME, "write:multi", "www")).toBe(true);
  });

  it.each([
    [
      "to log in",
      {
        json: { errors: [["USER_REQUIRED", "Please log in to do that.", ""]] },
      },
    ],
    [
      "to solve a captcha",
      { json: { errors: [["BAD_CAPTCHA", "care to try these again?", "c"]] } },
    ],
    ["its form failed", { jquery: [], success: false }],
  ])(
    "a 200 from www that says %s sends the message to oauth, once",
    async (_, said) => {
      const { routed, calls } = writer(
        (u) => (u.startsWith("https://www.") ? said : { json: { errors: [] } }),
        { bearer: async () => "fresh" },
      );
      const send = (answered: string[]) =>
        routed.request("https://www.reddit.com/api/compose", {
          method: "POST",
          ...signedIn,
          idempotent: false,
          onRoute: (h) => answered.push(h),
        });
      const answered: string[] = [];
      await expect(send(answered)).resolves.toEqual({ json: { errors: [] } });
      const hosts = () => calls.map((c) => new URL(c.url).host);
      expect(hosts()).toEqual(["www.reddit.com", "oauth.reddit.com"]);
      expect(answered).toEqual(["oauth"]);

      // It counts against www: after three the next message starts at oauth.
      await send(answered);
      await send(answered);
      expect(isRouteCooling(ME, "write:compose", "www")).toBe(true);
      calls.length = 0;
      await send(answered);
      expect(hosts()).toEqual(["oauth.reddit.com"]);
    },
  );

  it("Reddit's no to the message itself is www's answer: oauth isn't asked", async () => {
    const no = {
      json: {
        errors: [["USER_DOESNT_EXIST", "that user doesn't exist", "to"]],
      },
    };
    const { routed, calls } = writer(() => no, { bearer: async () => "fresh" });
    await expect(
      routed.request("https://www.reddit.com/api/compose", {
        method: "POST",
        ...signedIn,
        idempotent: false,
      }),
    ).resolves.toBe(no);
    expect(calls).toHaveLength(1);
  });

  it("never resends a write that mustn't land twice after an answer it can't read", async () => {
    const { routed, calls } = writer(
      () => new ParseError("Reddit sent a web page."),
      { cookie: async () => "tv2" },
    );
    await expect(
      routed.request("https://www.reddit.com/api/comment", {
        method: "POST",
        ...signedIn,
        idempotent: false,
      }),
    ).rejects.toBeInstanceOf(ParseError);
    expect(calls.map((c) => new URL(c.url).host)).toEqual(["www.reddit.com"]);

    calls.length = 0;
    await routed
      .request("https://www.reddit.com/api/vote", {
        method: "POST",
        ...signedIn,
      })
      .catch(() => {});
    expect(calls.map((c) => new URL(c.url).host)).toEqual([
      "www.reddit.com",
      "oauth.reddit.com",
    ]);
  });
});
