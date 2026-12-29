import {
  gqlDetailLabel,
  gqlDiagnostics,
  gqlValueLabel,
  routeDetailLabel,
  routeDiagnostics,
  routeValueLabel,
} from "../redditRouteStatus";
import type { GqlStatus } from "../../sources/reddit/gql/context";
import { testJwt } from "../../sources/reddit/gql/testing/jwt";
import {
  __resetRoutesForTests,
  DEFAULT_ROUTES,
  GUEST_ROUTES,
  noteRouteBlocked,
  ROUTE_OPS,
  routeSnapshot,
  setReadPreference,
  type RouteId,
} from "../../sources/reddit/routes";

const normal = ROUTE_OPS.map((op) => ({
  op,
  first: DEFAULT_ROUTES[op][0],
  usual: DEFAULT_ROUTES[op][0],
  preferred: DEFAULT_ROUTES[op][0],
  cooling: [] as RouteId[],
}));

describe("Reddit routing row", () => {
  it("reads 'All normal' on the built-in order, and lists what's off www", () => {
    expect(routeValueLabel(normal)).toBe("All normal");
    expect(routeDetailLabel(normal)).toBe(
      "search, icons, feeds and communities via oauth",
    );
  });

  it("counts reroutes and cooling hosts", () => {
    const snap = normal.map((s) =>
      s.op === "listing"
        ? { ...s, first: "gql" as const, cooling: ["oauth" as const] }
        : s,
    );
    expect(routeValueLabel(snap)).toBe("1 rerouted · 1 host cooling");
    expect(routeDetailLabel(snap)).toContain("feeds via app API");
    expect(routeDiagnostics(snap)).toContain("listing:gql (cooling oauth)");
  });

  it("a session's own built-in order isn't a reroute", () => {
    const guest = ROUTE_OPS.map((op) => ({
      op,
      first: GUEST_ROUTES[op][0],
      usual: GUEST_ROUTES[op][0],
      preferred: GUEST_ROUTES[op][0],
      cooling: [] as RouteId[],
    }));
    expect(routeValueLabel(guest)).toBe("All normal");
    const snap = normal.map((s) =>
      s.op === "comments" ? { ...s, first: "gql" as const } : s,
    );
    expect(routeValueLabel(snap)).toBe("1 rerouted");
    expect(routeDetailLabel(snap)).toContain("threads via app API");
  });
});

describe("Reddit routing row, the user's own choice", () => {
  const ME = "reddit:www.reddit.com:user:me";
  beforeEach(() => __resetRoutesForTests());

  it("'App API' or 'Web pages' first isn't a reroute", () => {
    const snap = normal.map((s) =>
      s.op === "listing"
        ? { ...s, first: "gql" as const, preferred: "gql" as const }
        : s,
    );
    expect(routeValueLabel(snap)).toBe("All normal");
    // The detail still says where each read goes.
    expect(routeDetailLabel(snap)).toContain("feeds via app API");
  });

  it("reads the live snapshot that way, and still counts a real reroute", () => {
    for (const pref of ["gql", "page"] as const) {
      setReadPreference(pref);
      expect(routeValueLabel(routeSnapshot(ME))).toBe("All normal");
    }
    setReadPreference("gql");
    for (let i = 0; i < 3; i++) noteRouteBlocked(ME, "listing", "gql");
    expect(routeValueLabel(routeSnapshot(ME))).toBe(
      "1 rerouted · 1 host cooling",
    );
  });
});

describe("Reddit routing row, signed out", () => {
  const guest = ROUTE_OPS.map((op) => ({
    op,
    first: GUEST_ROUTES[op][0],
    usual: GUEST_ROUTES[op][0],
    preferred: GUEST_ROUTES[op][0],
    cooling: [] as RouteId[],
  }));

  it("says reads go through the app API on the built-in order", () => {
    expect(routeDetailLabel(guest, true)).toBe(
      "Signed out: reads go through Reddit's app API",
    );
  });

  it("lists only the ops moved off the built-in order, grouped by route", () => {
    const snap = guest.map((s) =>
      s.op === "listing" || s.op === "comments"
        ? { ...s, first: "page" as const }
        : s.op === "user"
          ? { ...s, first: "www" as const }
          : s,
    );
    expect(routeDetailLabel(snap, true)).toBe(
      "feeds and threads via web pages · profiles via www",
    );
    expect(routeValueLabel(snap)).toBe("3 rerouted");
  });
});

describe("Reddit app API row", () => {
  const status = (over: Partial<GqlStatus> = {}): GqlStatus => ({
    tokenKind: "user",
    tokenExpiresInSec: 23 * 3600 + 120,
    mintFailures: 0,
    window: [{ host: "cf", limit: 600, remaining: 512, resetInSec: 240 }],
    deadOps: [],
    offOps: [],
    ...over,
  });

  it("names the token kind, or Off without the route", () => {
    expect(gqlValueLabel(status())).toBe("Signed in");
    expect(gqlValueLabel(status({ tokenKind: "guest" }))).toBe("Signed out");
    expect(gqlValueLabel(status({ tokenKind: undefined }))).toBe("No token");
    expect(gqlValueLabel(undefined)).toBe("Off");
  });

  it("details the window, retired queries and the token's expiry", () => {
    expect(gqlDetailLabel(status())).toBe(
      "512 of 600 requests left · resets in 4 min · token in 23 h",
    );
    expect(
      gqlDetailLabel(
        status({
          deadOps: [{ op: "SearchPosts", hash8: "c3d31b88" }],
          offOps: ["ReportPost", "ReportComment"],
        }),
      ),
    ).toBe(
      "512 of 600 requests left · resets in 4 min · 1 retired query · 2 queries switched off · token in 23 h",
    );
    // The tighter of two windows is the one that matters.
    expect(
      gqlDetailLabel(
        status({
          tokenKind: undefined,
          tokenExpiresInSec: undefined,
          window: [
            { host: "cf", limit: 600, remaining: 500 },
            { host: "fastly", limit: 100, remaining: 10, resetInSec: 30 },
          ],
        }),
      ),
    ).toBe("10 of 100 requests left · resets in 30 s");
    expect(
      gqlDetailLabel(
        status({
          tokenKind: undefined,
          tokenExpiresInSec: undefined,
          window: [],
          mintFailures: 2,
        }),
      ),
    ).toBe("2 failed token requests");
    expect(gqlDetailLabel(undefined)).toBe("Not used in this build.");
  });

  it("copies one line of diagnostics", () => {
    expect(
      gqlDiagnostics(
        status({ deadOps: [{ op: "SearchPosts", hash8: "c3d31b88" }] }),
      ),
    ).toBe(
      "token:user exp:82920s window:cf 512/600 reset:240s dead:SearchPosts(c3d31b88) mint_failures:0",
    );
    expect(gqlDiagnostics(undefined)).toBe("gql:off");
  });

  it("never carries a token, whatever an error message held", () => {
    const token = testJwt({ sub: "t2_x", exp: 2e9 });
    const leaky = status({
      tokenKind: undefined,
      lastError: `mint refused: Bearer ${token}`,
      mintFailures: 1,
    });
    for (const text of [
      gqlValueLabel(leaky),
      gqlDetailLabel(leaky),
      gqlDiagnostics(leaky),
      gqlDiagnostics(status({ lastError: token.slice(0, 20) })),
    ])
      expect(text).not.toMatch(/eyJ/);
    expect(gqlDiagnostics(leaky)).toContain(
      "last_error:mint refused: Bearer <token>",
    );
  });
});
