import {
  routeDetailLabel,
  routeDiagnostics,
  routeValueLabel,
} from "../redditRouteStatus";
import {
  DEFAULT_ROUTES,
  GUEST_ROUTES,
  ROUTE_OPS,
  type RouteId,
} from "../../sources/reddit/routes";

const normal = ROUTE_OPS.map((op) => ({
  op,
  first: DEFAULT_ROUTES[op][0],
  usual: DEFAULT_ROUTES[op][0],
  cooling: [] as RouteId[],
}));

describe("Reddit routing row", () => {
  it("reads 'All normal' on the built-in order, and lists what's off www", () => {
    expect(routeValueLabel(normal)).toBe("All normal");
    expect(routeDetailLabel(normal)).toBe("search via oauth · icons via oauth");
  });

  it("counts reroutes and cooling hosts", () => {
    const snap = normal.map((s) =>
      s.op === "listing"
        ? { ...s, first: "oauth" as const, cooling: ["www" as const] }
        : s,
    );
    expect(routeValueLabel(snap)).toBe("1 rerouted · 1 host cooling");
    expect(routeDetailLabel(snap)).toContain("feeds via oauth");
    expect(routeDiagnostics(snap)).toContain("listing:oauth (cooling www)");
  });

  it("a session's own built-in order isn't a reroute", () => {
    const guest = ROUTE_OPS.map((op) => ({
      op,
      first: GUEST_ROUTES[op][0],
      usual: GUEST_ROUTES[op][0],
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
