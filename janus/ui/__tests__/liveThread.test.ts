import { diffNewIds, LIVE_REFRESH_MS, newestAt } from "../liveThread";

describe("diffNewIds (live thread refresh)", () => {
  it("returns only ids not already known, preserving order", () => {
    const known = new Set(["a", "b"]);
    expect(
      diffNewIds(known, [{ id: "a" }, { id: "c" }, { id: "b" }, { id: "d" }]),
    ).toEqual(["c", "d"]);
  });

  it("handles a first refresh (everything known) and duplicates", () => {
    expect(diffNewIds(new Set(["a"]), [{ id: "a" }])).toEqual([]);
    // The same id twice in one page (federation echo) counts once.
    expect(diffNewIds(new Set(), [{ id: "x" }, { id: "x" }])).toEqual(["x"]);
  });

  it("a refetch that holds more of the thread brings nothing new by itself", () => {
    const at = (id: string, createdAt: number) => ({ id, createdAt });
    // What a pack cached: 100 comments. The refetch asks for 200.
    const shown = Array.from({ length: 100 }, (_, i) => at(`s${i}`, 1000 + i));
    const rest = Array.from({ length: 100 }, (_, i) => at(`r${i}`, 500 + i));
    const known = new Set(shown.map((c) => c.id));
    const until = newestAt(shown);
    expect(until).toBe(1099);
    expect(diffNewIds(known, [...shown, ...rest], until)).toEqual([]);
    expect(
      diffNewIds(known, [at("now", 1100), ...shown, ...rest], until),
    ).toEqual(["now"]);
    expect(newestAt([])).toBe(0);
  });

  it("refresh cadence is gentle on rate limits", () => {
    expect(LIVE_REFRESH_MS).toBeGreaterThanOrEqual(15_000);
  });
});
