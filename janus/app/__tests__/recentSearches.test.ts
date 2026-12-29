import {
  clearRecentSearches,
  forgetSearch,
  listRecentSearches,
  rememberSearch,
  RECENT_SEARCHES_MAX,
} from "../recentSearches";

describe("recentSearches", () => {
  it("keeps the last few, newest first, each once", () => {
    for (let i = 0; i < RECENT_SEARCHES_MAX + 2; i++) rememberSearch(`q${i}`);
    rememberSearch(" Q5 ");
    const list = listRecentSearches();
    expect(list).toHaveLength(RECENT_SEARCHES_MAX);
    expect(list[0]).toBe("Q5");
    expect(list.filter((q) => q.toLowerCase() === "q5")).toEqual(["Q5"]);
    expect(list).not.toContain("q0");
  });

  it("ignores what's too short to have searched for", () => {
    expect(rememberSearch(" a ")).toEqual([]);
  });

  it("forgets one, or all", () => {
    rememberSearch("one");
    rememberSearch("two");
    expect(forgetSearch("ONE")).toEqual(["two"]);
    expect(clearRecentSearches()).toEqual([]);
    expect(listRecentSearches()).toEqual([]);
  });
});
