import {
  ForbiddenError,
  NotFoundError,
  ParseError,
  RateLimitError,
} from "../../../core/errors";
import {
  COOLDOWN_BASE_MS,
  COOLDOWN_MAX_MS,
  __resetRoutesForTests,
  classifyPath,
  isRouteCooling,
  noteEmptyPage,
  noteRouteBlocked,
  noteRouteOk,
  routeOrder,
  routedTransport,
  routesToTry,
  setRouteEventHandler,
  setRouteOverrides,
  type RouteEvent,
} from "../routes";
import type { RedditTransport } from "../transport";

let t = 1_000_000;
beforeEach(() => {
  t = 1_000_000;
  __resetRoutesForTests({ now: () => t });
});

const ME = "reddit:www.reddit.com:user:me";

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
  it("three blocks in a row cool a host for an hour, doubling to 8 h", () => {
    noteRouteBlocked(ME, "search", "oauth");
    noteRouteBlocked(ME, "search", "oauth");
    expect(isRouteCooling(ME, "search", "oauth")).toBe(false);
    noteRouteBlocked(ME, "search", "oauth");
    expect(isRouteCooling(ME, "search", "oauth")).toBe(true);
    expect(routesToTry(ME, "search")).toEqual(["old", "page"]);

    const waits: number[] = [];
    for (let i = 0; i < 5; i++) {
      const start = t;
      while (isRouteCooling(ME, "search", "oauth")) t += 60_000;
      waits.push(t - start);
      for (let b = 0; b < 3; b++) noteRouteBlocked(ME, "search", "oauth");
    }
    expect(waits[0]).toBeGreaterThanOrEqual(COOLDOWN_BASE_MS);
    expect(waits[0]).toBeLessThan(COOLDOWN_BASE_MS + 60_000);
    expect(waits[1]).toBeGreaterThanOrEqual(2 * COOLDOWN_BASE_MS);
    expect(waits[4]).toBeLessThan(COOLDOWN_MAX_MS + 60_000);
    expect(waits[4]).toBeGreaterThanOrEqual(COOLDOWN_MAX_MS);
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
    for (const r of ["www", "oauth", "old", "page"] as const)
      for (let i = 0; i < 3; i++) noteRouteBlocked(ME, "listing", r);
    expect(routesToTry(ME, "listing")).toEqual(["www"]);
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
    expect(routeOrder("multi")).toEqual(["www", "oauth", "old"]);
    setRouteOverrides({});
    expect(routeOrder("listing")).toEqual(["www", "oauth", "old", "page"]);
    setRouteOverrides("garbage");
    expect(routeOrder("search")).toEqual(["oauth", "old", "page"]);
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
      routed.request("https://www.reddit.com/r/pics/hot.json?raw_json=1"),
    ).resolves.toEqual({ ok: 1 });
    await routed.request("https://www.reddit.com/r/pics/hot.json?raw_json=1");
    expect(calls).toEqual([
      "https://www.reddit.com/r/pics/hot.json?raw_json=1",
      "https://oauth.reddit.com/r/pics/hot.json?raw_json=1",
      "https://www.reddit.com/r/pics/hot.json?raw_json=1",
      "https://oauth.reddit.com/r/pics/hot.json?raw_json=1",
    ]);
    expect(events).toEqual([
      { op: "listing", route: "www", outcome: "blocked", code: "FORBIDDEN" },
      { op: "listing", route: "oauth", outcome: "fallback_ok" },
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
      routed.request("https://www.reddit.com/r/pics/hot.json"),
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
