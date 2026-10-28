import {
  routeDetailLabel,
  routeDiagnostics,
  routeValueLabel,
} from "../redditRouteStatus";
import { DEFAULT_ROUTES, ROUTE_OPS } from "../../sources/reddit/routes";

const normal = ROUTE_OPS.map((op) => ({
  op,
  first: DEFAULT_ROUTES[op][0],
  cooling: [] as ("www" | "oauth" | "old" | "page")[],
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
});
