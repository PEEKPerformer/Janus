import {
  SETTINGS_INDEX,
  SETTINGS_PAGES,
  searchSettings,
} from "../settingsIndex";

describe("settings search index", () => {
  it("points every entry at a real page or screen, with unique ids", () => {
    const ids = new Set<string>();
    for (const e of SETTINGS_INDEX) {
      expect(ids.has(e.id)).toBe(false);
      ids.add(e.id);
      if (e.page !== "root") expect(SETTINGS_PAGES[e.page]).toBeDefined();
      expect(e.label.trim()).toBe(e.label);
    }
  });

  it("returns nothing for an empty query", () => {
    expect(searchSettings("")).toEqual([]);
    expect(searchSettings("   ")).toEqual([]);
  });

  it("finds settings by label and by synonym", () => {
    expect(searchSettings("true black")[0].id).toBe("appearance.oled");
    expect(searchSettings("oled")[0].id).toBe("appearance.oled");
    expect(searchSettings("vibration")[0].id).toBe("root.haptics");
    expect(searchSettings("chrome").map((e) => e.id)).toContain(
      "media.browser",
    );
    expect(searchSettings("hacker news").map((e) => e.id)).toEqual([
      "accounts.hackerNews",
      "accounts.hackerNewsInAll",
      "accounts.hackerNewsLookup",
    ]);
  });

  it("ranks label-prefix hits above keyword hits", () => {
    const ids = searchSettings("blur").map((e) => e.id);
    expect(ids.slice(0, 2).sort()).toEqual(
      ["sensitive.blurNsfw", "sensitive.spoilers"].sort(),
    );
  });

  it("requires every term to match", () => {
    expect(searchSettings("nsfw history").map((e) => e.id)).toEqual([
      "sensitive.history",
    ]);
    expect(searchSettings("nsfw zebra")).toEqual([]);
  });

  it("leaves iPad-only rows out on a phone (I1)", () => {
    expect(searchSettings("split view", SETTINGS_INDEX, false)).toEqual([]);
    expect(
      searchSettings("split view", SETTINGS_INDEX, true).map((e) => e.id),
    ).toEqual(["appearance.splitView"]);
    // jest isn't a pad: the default hides it too.
    expect(searchSettings("split view")).toEqual([]);
  });
});
