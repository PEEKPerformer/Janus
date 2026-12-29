import {
  ForbiddenError,
  NetworkError,
  NotAuthenticatedError,
  NotFoundError,
  ParseError,
  RateLimitError,
} from "../../../core/errors";
import { RequestDeferredError } from "../../../core/requestBudget";
import { GqlForbiddenError } from "../gql/errors";
import { redirected } from "../routeMarks";
import {
  CursorRouteError,
  finalAnswer,
  preflight,
  refused,
  runRead,
  runWrite,
  upstream,
  writeMayFallThrough,
  type RouteCall,
  type RunnerEnv,
} from "../routeRunner";
import {
  __resetRoutesForTests,
  isRouteCooling,
  noteRouteBlocked,
  setReadPreference,
  setRouteEventHandler,
  setRouteOverrides,
  type RouteEvent,
} from "../routes";

const ME: RunnerEnv = {
  account: "reddit:www.reddit.com:user:me",
  guest: false,
};
const GUEST: RunnerEnv = {
  account: "reddit:www.reddit.com:user:__guest__",
  guest: true,
};

let events: RouteEvent[];
beforeEach(() => {
  // The built-in orders that name the app API, as the gql build has them.
  __resetRoutesForTests({ gqlOrders: true });
  events = [];
  setRouteEventHandler((e) => events.push(e));
});

/** Fake routes that log each attempt and answer from `answers`. */
function routes(answers: {
  json?: (c: RouteCall) => unknown;
  gql?: (c: RouteCall) => unknown;
  page?: (c: RouteCall) => unknown;
}) {
  const log: { route: string; hosts?: readonly string[]; c: RouteCall }[] = [];
  const impl =
    (route: "json" | "gql" | "page") =>
    async (c: RouteCall): Promise<string> => {
      log.push({ route, hosts: c.hosts, c });
      const r = answers[route]!(c);
      if (r instanceof Error) throw r;
      return r as string;
    };
  return {
    log,
    tried: () => log.map((l) => (l.hosts ? l.hosts.join("+") : l.route)),
    json: answers.json && impl("json"),
    gql: answers.gql && impl("gql"),
    page: answers.page && impl("page"),
  };
}

const blocked = () => new ForbiddenError();

describe("runRead", () => {
  it("runs JSON hosts in a row as one attempt, between the others", async () => {
    const r = routes({ json: blocked, gql: blocked, page: () => "page" });
    await expect(
      runRead(ME, { op: "user", json: r.json, gql: r.gql, page: r.page }),
    ).resolves.toBe("page");
    expect(r.tried()).toEqual(["www+oauth", "gql", "old", "page"]);
  });

  it("three app API blocks cool it for that account and op; a success forgets them", async () => {
    const r = routes({ json: blocked, gql: blocked, page: () => "page" });
    const plan = {
      op: "user" as const,
      json: r.json,
      gql: r.gql,
      page: r.page,
    };
    for (let i = 0; i < 3; i++) await runRead(ME, plan);
    expect(isRouteCooling(ME.account, "user", "gql")).toBe(true);
    expect(isRouteCooling(ME.account, "comments", "gql")).toBe(false);
    expect(isRouteCooling(GUEST.account, "user", "gql")).toBe(false);
    r.log.length = 0;
    await runRead(ME, plan);
    // Without the app API between them, the JSON hosts are one attempt.
    expect(r.tried()).toEqual(["www+oauth+old", "page"]);
    expect(
      events.filter((e) => e.route === "gql" && e.outcome === "cooled"),
    ).toHaveLength(1);

    const ok = routes({ json: blocked, gql: () => "gql" });
    const okPlan = { op: "comments" as const, json: ok.json, gql: ok.gql };
    noteRouteBlocked(ME.account, "comments", "gql");
    noteRouteBlocked(ME.account, "comments", "gql");
    await runRead(ME, okPlan);
    noteRouteBlocked(ME.account, "comments", "gql");
    noteRouteBlocked(ME.account, "comments", "gql");
    expect(isRouteCooling(ME.account, "comments", "gql")).toBe(false);
  });

  it("counts a refused web page once per call", async () => {
    const r = routes({ json: blocked, page: () => new ForbiddenError() });
    const plan = { op: "user" as const, json: r.json, page: r.page };
    for (let i = 0; i < 2; i++)
      await expect(runRead(ME, plan)).rejects.toBeInstanceOf(ForbiddenError);
    expect(isRouteCooling(ME.account, "user", "page")).toBe(false);
    await expect(runRead(ME, plan)).rejects.toBeInstanceOf(ForbiddenError);
    expect(isRouteCooling(ME.account, "user", "page")).toBe(true);
  });

  it.each([
    ["a rate limit", () => new RateLimitError(30)],
    ["a budget deferral", () => new RequestDeferredError(5)],
    ["lost signal", () => new NetworkError("offline")],
  ])("never moves on after %s", async (_name, error) => {
    const e = error();
    const r = routes({ json: () => e, gql: () => "gql", page: () => "page" });
    await expect(
      runRead(ME, { op: "user", json: r.json, gql: r.gql, page: r.page }),
    ).rejects.toBe(e);
    expect(r.tried()).toEqual(["www+oauth"]);
  });

  it("a host whose server fails hands over without a mark against it", async () => {
    const r = routes({
      json: () => new NetworkError("HTTP 503", 503),
      gql: () => "gql",
    });
    for (let i = 0; i < 3; i++)
      await expect(
        runRead(ME, { op: "user", json: r.json, gql: r.gql }),
      ).resolves.toBe("gql");
    expect(isRouteCooling(ME.account, "user", "www")).toBe(false);
  });

  it("a second route's server error ends the read: Reddit is down", async () => {
    const down = new NetworkError("HTTP 503", 503);
    const r = routes({
      json: () => down,
      gql: () => upstream(new NetworkError("HTTP 503", 503)),
      page: () => "page",
    });
    await expect(
      runRead(ME, { op: "user", json: r.json, gql: r.gql, page: r.page }),
    ).rejects.toBe(down);
    expect(r.tried()).toEqual(["www+oauth", "gql"]);
  });

  it("a closed host or an answer with nothing in it isn't Reddit being down", async () => {
    for (const [json, gql] of [
      [new NetworkError("HTTP 410", 410), new NetworkError("HTTP 502", 502)],
      [new NetworkError("HTTP 503", 503), new ParseError("no new comments")],
      [new ForbiddenError(), new NetworkError("HTTP 502", 502)],
    ]) {
      const r = routes({
        json: (c) => (c.hosts?.includes("old") ? new ForbiddenError() : json),
        gql: () => upstream(gql),
        page: () => "page",
      });
      await expect(
        runRead(ME, { op: "user", json: r.json, gql: r.gql, page: r.page }),
      ).resolves.toBe("page");
    }
  });

  it("stops when the caller has gone", async () => {
    const ctl = new AbortController();
    const r = routes({
      json: () => {
        ctl.abort();
        return new ForbiddenError();
      },
      gql: () => "gql",
    });
    await expect(
      runRead(ME, {
        op: "user",
        json: r.json,
        gql: r.gql,
        signal: ctl.signal,
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(r.tried()).toEqual(["www+oauth"]);
  });

  it("an answer about the content stops the read", async () => {
    const e = finalAnswer(new ForbiddenError("This community is private."));
    const r = routes({ json: () => e, gql: () => "gql" });
    await expect(
      runRead(ME, { op: "user", json: r.json, gql: r.gql }),
    ).rejects.toBe(e);
    expect(r.tried()).toEqual(["www+oauth"]);
  });

  it("a route that sent nothing hands over without a mark against it", async () => {
    const skip = () => preflight(new NotAuthenticatedError());
    const r = routes({ json: blocked, gql: skip, page: () => "page" });
    const plan = {
      op: "user" as const,
      json: r.json,
      gql: r.gql,
      page: r.page,
    };
    for (let i = 0; i < 3; i++)
      await expect(runRead(ME, plan)).resolves.toBe("page");
    expect(isRouteCooling(ME.account, "user", "gql")).toBe(false);
    expect(events.some((e) => e.route === "gql")).toBe(false);

    // Every route skipped: the first skip says why.
    const first = preflight(new NotAuthenticatedError("first"));
    const all = routes({
      gql: () => first,
      page: () => preflight(new ForbiddenError()),
    });
    await expect(
      runRead(ME, { op: "user", gql: all.gql, page: all.page }),
    ).rejects.toBe(first);

    // A skip, then a refusal: the refusal.
    const refusal = new ForbiddenError("blocked");
    const mixed = routes({ gql: skip, page: () => refusal });
    await expect(
      runRead(ME, { op: "user", gql: mixed.gql, page: mixed.page }),
    ).rejects.toBe(refusal);
  });

  it("a retired app API document, or Reddit's backend failing, moves on without a mark", async () => {
    const dead = Object.assign(new ParseError("persisted query not found"), {
      reason: "hash_dead",
    });
    const failed = upstream(new NetworkError("Reddit's app API failed.", 502));
    for (const e of [dead, failed]) {
      __resetRoutesForTests({ gqlOrders: true });
      const r = routes({ json: blocked, gql: () => e, page: () => "page" });
      const plan = {
        op: "user" as const,
        json: r.json,
        gql: r.gql,
        page: r.page,
      };
      for (let i = 0; i < 3; i++)
        await expect(runRead(ME, plan)).resolves.toBe("page");
      expect(isRouteCooling(ME.account, "user", "gql")).toBe(false);
    }
    // Nothing else answers: the backend failure is what the user hears.
    const r = routes({ gql: () => failed });
    await expect(runRead(ME, { op: "user", gql: r.gql })).rejects.toBe(failed);
  });

  describe("cursors", () => {
    it("an app API cursor goes to the app API alone, even while it cools", async () => {
      for (let i = 0; i < 3; i++) noteRouteBlocked(ME.account, "search", "gql");
      const r = routes({
        json: () => "json",
        gql: () => "gql",
        page: () => "page",
      });
      await expect(
        runRead(ME, {
          op: "search",
          cursor: "g:MzQ=",
          json: r.json,
          gql: r.gql,
          page: r.page,
        }),
      ).resolves.toBe("gql");
      expect(r.tried()).toEqual(["gql"]);
      expect(r.log[0].c.cursor).toMatchObject({ tag: "g", value: "MzQ=" });
    });

    it("a fullname continues on JSON, then the app API", async () => {
      const r = routes({ json: blocked, gql: () => "gql", page: () => "page" });
      await expect(
        runRead(ME, {
          op: "user",
          cursor: "t3_abc",
          json: r.json,
          gql: r.gql,
          page: r.page,
          accepts: { gql: (c) => c.route === "neutral" || c.route === "gql" },
        }),
      ).resolves.toBe("gql");
      expect(r.tried()).toEqual(["www+oauth", "gql"]);
    });

    it("a web page cursor stays on the web pages", async () => {
      const r = routes({ json: () => "json", page: () => "page" });
      await expect(
        runRead(ME, {
          op: "user",
          cursor: "p:abc",
          json: r.json,
          page: r.page,
        }),
      ).resolves.toBe("page");
      expect(r.tried()).toEqual(["page"]);
    });

    it("a JSON cursor never reaches the web pages", async () => {
      const r = routes({ json: blocked, page: () => "page" });
      await expect(
        runRead(ME, {
          op: "search",
          cursor: "j:t3_x",
          json: r.json,
          page: r.page,
        }),
      ).rejects.toBeInstanceOf(ForbiddenError);
      expect(r.tried()).toEqual(["oauth+old"]);
    });

    it("a cursor no route left can read asks for a refresh", async () => {
      setRouteOverrides({ version: 1, ops: { user: ["www", "oauth"] } });
      const r = routes({ json: () => "json", page: () => "page" });
      const err = await runRead(ME, {
        op: "user",
        cursor: "p:abc",
        json: r.json,
        page: r.page,
      }).catch((e) => e);
      expect(err).toBeInstanceOf(CursorRouteError);
      expect(err).toBeInstanceOf(ParseError);
      expect(r.log).toHaveLength(0);
      expect(events).toContainEqual({
        op: "user",
        route: "page",
        outcome: "cursor_lost",
        code: "p",
      });
    });
  });

  it("a pinned route runs while cooling and when the order dropped it", async () => {
    setRouteOverrides({ version: 1, ops: { comments: ["www"] } });
    for (let i = 0; i < 3; i++) noteRouteBlocked(ME.account, "comments", "gql");
    const r = routes({ json: () => "json", gql: () => "gql" });
    await expect(
      runRead(ME, { op: "comments", pinned: "gql", json: r.json, gql: r.gql }),
    ).resolves.toBe("gql");
    expect(r.tried()).toEqual(["gql"]);
  });

  it("with every route cooling, the order's first route is still probed", async () => {
    for (const route of ["www", "oauth", "gql", "old", "page"] as const)
      for (let i = 0; i < 3; i++) noteRouteBlocked(ME.account, "user", route);
    const r = routes({
      json: () => "json",
      gql: () => "gql",
      page: () => "page",
    });
    await runRead(ME, {
      op: "user",
      json: r.json,
      gql: r.gql,
      page: r.page,
    });
    expect(r.tried()).toEqual(["www"]);
  });

  it("a guest with every route cooling probes the app API, its first route", async () => {
    for (const route of ["gql", "www", "oauth", "old"] as const)
      for (let i = 0; i < 3; i++)
        noteRouteBlocked(GUEST.account, "community", route);
    const r = routes({ json: () => "json", gql: () => "gql" });
    await expect(
      runRead(GUEST, { op: "community", json: r.json, gql: r.gql }),
    ).resolves.toBe("gql");
    expect(r.tried()).toEqual(["gql"]);
  });

  it("with only the JSON hosts cooling, their probe comes after the live routes", async () => {
    for (const route of ["www", "oauth", "old"] as const)
      for (let i = 0; i < 3; i++) noteRouteBlocked(ME.account, "user", route);
    const r = routes({ json: () => "json", gql: blocked, page: blocked });
    await expect(
      runRead(ME, { op: "user", json: r.json, gql: r.gql, page: r.page }),
    ).resolves.toBe("json");
    expect(r.tried()).toEqual(["gql", "page", "www"]);

    // A live route that answers is never held up by the probe.
    const ok = routes({ json: () => "json", gql: () => "gql" });
    await expect(
      runRead(ME, { op: "user", json: ok.json, gql: ok.gql }),
    ).resolves.toBe("gql");
    expect(ok.tried()).toEqual(["gql"]);
  });

  it("reports the host that answered a fallback, once", async () => {
    const r = routes({
      json: (c) => {
        c.onRoute?.("oauth");
        return "json";
      },
    });
    for (let i = 0; i < 2; i++) await runRead(ME, { op: "user", json: r.json });
    expect(events).toEqual([
      { op: "user", route: "oauth", outcome: "fallback_ok" },
    ]);
  });

  it("signed out, the guest orders and the guest overrides apply", async () => {
    const r = routes({ json: blocked, gql: blocked, page: blocked });
    const plan = {
      op: "user" as const,
      json: r.json,
      gql: r.gql,
      page: r.page,
    };
    await expect(runRead(GUEST, plan)).rejects.toBeInstanceOf(ForbiddenError);
    expect(r.tried()).toEqual(["gql", "page", "www+oauth+old"]);

    setRouteOverrides({
      version: 1,
      ops: { user: ["old"] },
      guestOps: { user: ["page", "www"] },
    });
    r.log.length = 0;
    await expect(runRead(GUEST, plan)).rejects.toBeInstanceOf(ForbiddenError);
    expect(r.tried()).toEqual(["page", "www"]);
    r.log.length = 0;
    await expect(runRead(ME, plan)).rejects.toBeInstanceOf(ForbiddenError);
    expect(r.tried()).toEqual(["old"]);
  });

  it("with the app API orders switched off, a guest reads in the order Janus always had", async () => {
    __resetRoutesForTests({ gqlOrders: false });
    const r = routes({ json: blocked, gql: blocked, page: blocked });
    await expect(
      runRead(GUEST, { op: "user", json: r.json, gql: r.gql, page: r.page }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(r.tried()).toEqual(["www+oauth+old", "page"]);
  });

  it("'App API' and 'Web pages' put their route first for reads, not writes", async () => {
    const r = routes({ json: blocked, gql: blocked, page: blocked });
    const plan = {
      op: "user" as const,
      json: r.json,
      gql: r.gql,
      page: r.page,
    };
    setReadPreference("gql");
    await runRead(ME, plan).catch(() => {});
    expect(r.tried()).toEqual(["gql", "www+oauth+old", "page"]);
    setReadPreference("page");
    r.log.length = 0;
    await runRead(ME, plan).catch(() => {});
    expect(r.tried()).toEqual(["page", "www+oauth", "gql", "old"]);

    const w = routes({ json: blocked, gql: blocked, page: blocked });
    setReadPreference("gql");
    await runWrite(ME, {
      endpoint: "del",
      idempotent: true,
      classic: w.json,
      gql: w.gql,
      web: w.page,
    }).catch(() => {});
    expect(w.tried()).toEqual(["www+oauth", "gql", "page"]);
  });

  it("a plan with no route left says so", async () => {
    await expect(runRead(ME, { op: "user" })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });
});

describe("runWrite", () => {
  const plan = (r: ReturnType<typeof routes>, idempotent: boolean) => ({
    endpoint: "comment" as const,
    idempotent,
    classic: r.json,
    gql: r.gql,
    web: r.page,
  });

  it("goes www and oauth, then the app API, then the web app", async () => {
    const r = routes({ json: blocked, gql: blocked, page: () => "web" });
    await expect(runWrite(ME, plan(r, false))).resolves.toBe("web");
    expect(r.tried()).toEqual(["www+oauth", "gql", "page"]);
  });

  it("a post the app API won't take a vote on doesn't cool it for the rest", async () => {
    const no = () => refused(new GqlForbiddenError("X", "forbidden"));
    const edge = () => refused(new GqlForbiddenError("X", "edge_block"));
    for (const [gql, cools] of [
      [no, false],
      [edge, true],
    ] as const) {
      const r = routes({ json: blocked, gql, page: blocked });
      const w = { ...plan(r, true), endpoint: "vote" as const };
      for (let i = 0; i < 3; i++) await runWrite(ME, w).catch(() => {});
      expect(isRouteCooling(ME.account, "write:vote", "gql")).toBe(cools);
    }
  });

  it.each([
    "vote",
    "save",
    "unsave",
    "subscribe",
    "quarantine",
    "gated",
  ] as const)(
    "a %s asks the app API first, and www when that refuses",
    async (endpoint) => {
      const r = routes({ json: () => "www", gql: blocked, page: blocked });
      const w = { ...plan(r, true), endpoint };
      await expect(runWrite(ME, w)).resolves.toBe("www");
      expect(r.tried()).toEqual(["gql", "www+oauth"]);
      // The switch back takes the order Janus always had.
      __resetRoutesForTests({ gqlOrders: false });
      r.log.length = 0;
      await runWrite(ME, w);
      expect(r.tried()).toEqual(["www+oauth"]);
    },
  );

  it("a backend failure moves only a repeatable write on, and is what's reported", async () => {
    const down = upstream(new NetworkError("Reddit's app API failed.", 502));
    const r = routes({ json: blocked, gql: () => down, page: blocked });
    await expect(runWrite(ME, plan(r, true))).rejects.toBe(down);
    expect(r.tried()).toEqual(["www+oauth", "gql", "page"]);
    r.log.length = 0;
    await expect(runWrite(ME, plan(r, false))).rejects.toBe(down);
    expect(r.tried()).toEqual(["www+oauth", "gql"]);
  });

  it("the app API's rate limit is its own: a vote goes to www, a comment stops", async () => {
    const limited = new RateLimitError(60);
    const r = routes({ json: () => "www", gql: () => limited });
    const vote = { ...plan(r, true), endpoint: "vote" as const };
    await expect(runWrite(ME, vote)).resolves.toBe("www");
    expect(r.tried()).toEqual(["gql", "www+oauth"]);
    expect(isRouteCooling(ME.account, "write:vote", "gql")).toBe(false);

    // www's own limit ends it: the web app is on the same window.
    const www = routes({
      json: () => limited,
      gql: blocked,
      page: () => "web",
    });
    await expect(
      runWrite(ME, { ...plan(www, true), endpoint: "vote" }),
    ).rejects.toBe(limited);
    expect(www.tried()).toEqual(["gql", "www+oauth"]);

    const once = routes({
      json: blocked,
      gql: () => limited,
      page: () => "web",
    });
    await expect(runWrite(ME, plan(once, false))).rejects.toBe(limited);
    expect(once.tried()).toEqual(["www+oauth", "gql"]);
  });

  it("stops after an answer that may have landed, unless the write is harmless to repeat", async () => {
    const page = () => new ParseError("Reddit sent a web page.");
    const once = routes({ json: page, gql: () => "gql" });
    await expect(runWrite(ME, plan(once, false))).rejects.toBeInstanceOf(
      ParseError,
    );
    expect(once.tried()).toEqual(["www+oauth"]);
    const twice = routes({ json: page, gql: () => "gql" });
    await expect(runWrite(ME, plan(twice, true))).resolves.toBe("gql");

    const timeout = routes({
      json: () => new NetworkError("timeout"),
      gql: () => "gql",
    });
    await expect(runWrite(ME, plan(timeout, true))).rejects.toBeInstanceOf(
      NetworkError,
    );
    expect(timeout.tried()).toEqual(["www+oauth"]);
  });

  it("keeps health under the write's own key, and skips what sent nothing", async () => {
    const r = routes({
      json: () => preflight(new NotAuthenticatedError()),
      gql: blocked,
      page: () => "web",
    });
    for (let i = 0; i < 3; i++) await runWrite(ME, plan(r, true));
    expect(isRouteCooling(ME.account, "write:comment", "gql")).toBe(true);
    expect(isRouteCooling(ME.account, "write:vote", "gql")).toBe(false);
    expect(isRouteCooling(ME.account, "comments", "gql")).toBe(false);

    // Signed out every route refuses before sending: the first one says why.
    const first = preflight(new NotAuthenticatedError("first"));
    const none = routes({
      json: () => first,
      gql: () => preflight(new NotAuthenticatedError()),
      page: () => preflight(new NotAuthenticatedError()),
    });
    await expect(runWrite(GUEST, plan(none, true))).rejects.toBe(first);
  });

  it("tries the route that carries all of a write first, then the rest in order", async () => {
    const r = routes({ json: blocked, gql: blocked, page: () => "web" });
    await runWrite(ME, { ...plan(r, false), prefer: "gql" });
    expect(r.tried()).toEqual(["gql", "www+oauth", "page"]);
  });

  it("a write's own remote order wins over every write's", async () => {
    setRouteOverrides({
      version: 1,
      ops: { write: ["oauth", "page"], "write:comment": ["page", "www"] },
    });
    const r = routes({ json: blocked, gql: blocked, page: blocked });
    await runWrite(ME, plan(r, true)).catch(() => {});
    expect(r.tried()).toEqual(["page", "www"]);
    r.log.length = 0;
    await runWrite(ME, { ...plan(r, true), endpoint: "vote" }).catch(() => {});
    expect(r.tried()).toEqual(["oauth", "page"]);
  });

  it("a write with no route says so", async () => {
    await expect(
      runWrite(ME, { endpoint: "report", idempotent: false }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("writeMayFallThrough", () => {
  const sameUrl = () => new ParseError("Reddit sent a web page.");
  // [what happened, may an idempotent write move on, may a once-only one]
  const cases: [string, boolean, boolean, () => Error][] = [
    ["nothing sent", true, true, () => preflight(new NetworkError("x"))],
    ["a 401", true, true, () => new NotAuthenticatedError()],
    ["a 403 or block page", true, true, () => new ForbiddenError()],
    ["a login wall by redirect", true, true, () => redirected(sameUrl())],
    ["a request the app API refused", true, true, () => refused(sameUrl())],
    ["an unreadable 2xx", true, false, sameUrl],
    [
      "an answer about the content",
      false,
      false,
      () => finalAnswer(new ForbiddenError()),
    ],
    [
      "Reddit's rejection",
      false,
      false,
      () => new NotFoundError("Reddit rejected it."),
    ],
    ["a rate limit", false, false, () => new RateLimitError(9)],
    ["a timeout", false, false, () => new NetworkError("timeout")],
    ["a 5xx", false, false, () => new NetworkError("HTTP 502", 502)],
    [
      "the backend failing",
      true,
      false,
      () => upstream(new NetworkError("x", 502)),
    ],
    ["the backend failing on a page", true, false, () => upstream(sameUrl())],
    [
      "the app API not answering in time",
      true,
      false,
      () => upstream(new NetworkError("Reddit's app API timed out.")),
    ],
    ["anything else", false, false, () => new Error("x")],
  ];
  it.each(cases)(
    "%s: idempotent %s, once-only %s",
    (_name, idempotent, onceOnly, error) => {
      expect(writeMayFallThrough(error(), true)).toBe(idempotent);
      expect(writeMayFallThrough(error(), false)).toBe(onceOnly);
    },
  );

  it("never after a cancel", () => {
    const ctl = new AbortController();
    ctl.abort();
    expect(writeMayFallThrough(new ForbiddenError(), true, ctl.signal)).toBe(
      false,
    );
    const abort = Object.assign(new Error("aborted"), { name: "AbortError" });
    expect(writeMayFallThrough(preflight(abort), true)).toBe(false);
  });
});
