import {
  DEFAULT_SETTINGS,
  DEFAULT_SWIPE,
  coerceSettings,
  dropLegacySettingsBackup,
  loadSettings,
  migrateSettings,
  readSettingsSync,
  saveSettings,
  saveSettingsSync,
  updateSettings,
} from "../settingsStore";
import * as SecureStore from "expo-secure-store";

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

beforeEach(() => mockStore.clear());

/** The module's MMKV store (same id → same backing map in the jest mock). */
const mmkv = () =>
  (
    globalThis as unknown as { __mmkvById: Map<string, Map<string, string>> }
  ).__mmkvById.get("janus.settings.v2")!;
/** Simulate an uninstall: MMKV is wiped, the Keychain survives. */
const clearMmkv = () => mmkv().clear();
const clearDroppedMarker = () => mmkv().delete("legacyKeychainDropped");

describe("coerceSettings", () => {
  it("returns defaults for an empty/garbage blob", () => {
    expect(coerceSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(coerceSettings(42)).toEqual(DEFAULT_SETTINGS);
    expect(coerceSettings({})).toEqual(DEFAULT_SETTINGS);
  });

  it("keeps valid values and rejects invalid enum values", () => {
    const s = coerceSettings({
      postLayout: "comfortable",
      appearance: "dark",
      defaultFeed: "all",
      topTimeWindow: "week",
      linkHandling: "browser",
      hideNsfw: true,
    });
    expect(s.postLayout).toBe("comfortable");
    expect(s.appearance).toBe("dark");
    expect(s.defaultFeed).toBe("all");
    expect(s.topTimeWindow).toBe("week");
    expect(s.linkHandling).toBe("browser");
    expect(s.hideNsfw).toBe(true);
  });

  it("Hide NSFW from Frequent: ON for old blobs and garbage, keeps an explicit off", () => {
    expect(DEFAULT_SETTINGS.hideNsfwFromFrequent).toBe(true);
    // A blob saved before the setting existed.
    expect(
      coerceSettings({ hideNsfw: false, blurNsfw: true }).hideNsfwFromFrequent,
    ).toBe(true);
    expect(
      coerceSettings({ hideNsfwFromFrequent: "nope" }).hideNsfwFromFrequent,
    ).toBe(true);
    expect(
      coerceSettings({ hideNsfwFromFrequent: false }).hideNsfwFromFrequent,
    ).toBe(false);
  });

  it("falls back on unknown enum values", () => {
    const s = coerceSettings({
      postLayout: "ultra",
      appearance: "neon",
      defaultFeed: "everything",
    });
    expect(s.postLayout).toBe("compact");
    expect(s.appearance).toBe("system");
    expect(s.defaultFeed).toBe("subscribed");
  });

  it("clamps the font scale into range", () => {
    expect(coerceSettings({ fontScale: 99 }).fontScale).toBe(1.4);
    expect(coerceSettings({ fontScale: 0.1 }).fontScale).toBe(0.85);
    expect(coerceSettings({ fontScale: "big" }).fontScale).toBe(1);
  });

  it("coerces a partial / invalid swipe config to safe slots", () => {
    const s = coerceSettings({
      swipe: { rightShort: "save", rightLong: "explode", leftShort: 7 },
    });
    expect(s.swipe.rightShort).toBe("save");
    expect(s.swipe.rightLong).toBe(DEFAULT_SWIPE.rightLong); // "explode" rejected
    expect(s.swipe.leftShort).toBe(DEFAULT_SWIPE.leftShort); // 7 rejected
  });

  it("threads open unfolded unless you ask", () => {
    expect(coerceSettings({}).startRepliesFolded).toBe(false);
    expect(
      coerceSettings({ startRepliesFolded: "yes" }).startRepliesFolded,
    ).toBe(false);
    expect(
      coerceSettings({ startRepliesFolded: true }).startRepliesFolded,
    ).toBe(true);
  });

  it("keeps the jump button on the right unless it was moved or hidden", () => {
    expect(coerceSettings({}).jumpButton).toBe("right");
    expect(coerceSettings({ jumpButton: "middle" }).jumpButton).toBe("right");
    for (const place of ["left", "hidden"])
      expect(coerceSettings({ jumpButton: place }).jumpButton).toBe(place);
  });

  it("defaults the feed view to list and rejects unknown views", () => {
    expect(coerceSettings({}).defaultFeedView).toBe("list");
    expect(coerceSettings({ defaultFeedView: "gallery" }).defaultFeedView).toBe(
      "gallery",
    );
    expect(coerceSettings({ defaultFeedView: "grid" }).defaultFeedView).toBe(
      "list",
    );
    // Home's own choice: unset (or nonsense) follows the default.
    expect(coerceSettings({}).homeFeedView).toBeNull();
    expect(coerceSettings({ homeFeedView: "grid" }).homeFeedView).toBeNull();
    expect(coerceSettings({ homeFeedView: "gallery" }).homeFeedView).toBe(
      "gallery",
    );
  });

  it("leaves the data saver off, and rejects what isn't a choice", () => {
    expect(coerceSettings({}).dataSaver).toBe("off");
    expect(coerceSettings({ dataSaver: true }).dataSaver).toBe("off");
    expect(coerceSettings({ dataSaver: "cellular" }).dataSaver).toBe(
      "cellular",
    );
  });

  it("keeps mute labels only for ids that are still muted", () => {
    const s = coerceSettings({
      filters: {
        mutedCommunities: ["lemmy:lemmy.world:community:42"],
        mutedUsers: [],
        mutedLabels: {
          "lemmy:lemmy.world:community:42": "asklemmy@lemmy.ml",
          "lemmy:lemmy.world:community:7": "stale@lemmy.ml",
          "reddit:www.reddit.com:user:x": 5,
        },
        wholeWords: true,
      },
    });
    expect(s.filters.mutedLabels).toEqual({
      "lemmy:lemmy.world:community:42": "asklemmy@lemmy.ml",
    });
    expect(s.filters.wholeWords).toBe(true);
    expect(coerceSettings({ filters: { mutedLabels: [] } }).filters).toEqual(
      DEFAULT_SETTINGS.filters,
    );
  });

  it("sanitises filter arrays to strings", () => {
    const s = coerceSettings({
      filters: { keywords: ["spam", 5, null, "ads"], mutedCommunities: "x" },
    });
    expect(s.filters.keywords).toEqual(["spam", "ads"]);
    expect(s.filters.mutedCommunities).toEqual([]);
  });
});

describe("persistence", () => {
  it("loads defaults when nothing is stored", async () => {
    expect(await loadSettings()).toEqual(DEFAULT_SETTINGS);
  });

  it("round-trips a saved value", async () => {
    await saveSettings({ ...DEFAULT_SETTINGS, hideNsfw: true });
    expect((await loadSettings()).hideNsfw).toBe(true);
  });

  it("merges a patch over the current settings", async () => {
    await saveSettings({ ...DEFAULT_SETTINGS, appearance: "dark" });
    const next = await updateSettings({ fontScale: 1.2 });
    expect(next.appearance).toBe("dark"); // preserved
    expect(next.fontScale).toBe(1.2); // patched
    expect((await loadSettings()).fontScale).toBe(1.2); // persisted
  });

  it("survives a corrupt stored blob", async () => {
    mockStore.set("janus.settings.v1", "{not json");
    expect(await loadSettings()).toEqual(DEFAULT_SETTINGS);
  });
});

describe("MMKV migration (S6)", () => {
  const LEGACY = "janus.settings.v1";

  it("reports a pending migration until the legacy blob has been read", async () => {
    expect(readSettingsSync()).toBeNull();
    await migrateSettings();
    expect(readSettingsSync()).toEqual(DEFAULT_SETTINGS);
  });

  it("copies the Keychain blob over exactly once", async () => {
    mockStore.set(
      LEGACY,
      JSON.stringify({ appearance: "dark", hideNsfw: true }),
    );
    const migrated = await migrateSettings();
    expect(migrated.appearance).toBe("dark");
    expect(readSettingsSync()?.hideNsfw).toBe(true);
    // Later changes live in MMKV; the stale legacy blob never wins again.
    saveSettingsSync({ ...migrated, appearance: "light" });
    expect((await loadSettings()).appearance).toBe("light");
  });

  it("never marks a failed Keychain read as migrated", async () => {
    mockStore.set(LEGACY, JSON.stringify({ appearance: "dark" }));
    (SecureStore.getItemAsync as jest.Mock).mockRejectedValueOnce(
      new Error("keychain locked"),
    );
    const s = await migrateSettings();
    expect(s.appearance).toBe("system"); // this session runs on defaults…
    expect(readSettingsSync()).toBeNull(); // …but the next launch retries
    expect((await loadSettings()).appearance).toBe("dark");
  });

  it("deletes the Keychain copy after a verified migration, so a reinstall can't resurrect it", async () => {
    mockStore.set(
      LEGACY,
      JSON.stringify({ appearance: "dark", shareUsageData: true }),
    );
    const migrated = await migrateSettings();
    expect(migrated.shareUsageData).toBe(true);
    expect(mockStore.has(LEGACY)).toBe(false);
    // The user opts out after migrating…
    saveSettingsSync({ ...migrated, shareUsageData: false });
    // …then deletes and reinstalls: MMKV is wiped, the Keychain is not.
    clearMmkv();
    const fresh = await loadSettings();
    expect(fresh.shareUsageData).toBe(false); // not resurrected from the Keychain
    expect(fresh.appearance).toBe("system");
  });

  it("keeps the Keychain copy when the MMKV write fails", async () => {
    mockStore.set(LEGACY, JSON.stringify({ appearance: "dark" }));
    const spy = jest.spyOn(Map.prototype, "set").mockImplementationOnce(() => {
      throw new Error("disk full");
    });
    await migrateSettings();
    spy.mockRestore();
    expect(mockStore.has(LEGACY)).toBe(true);
    expect(readSettingsSync()).toBeNull(); // retried next launch
  });

  it("never re-migrates over settings already in MMKV (edits after a failed read)", async () => {
    mockStore.set(LEGACY, JSON.stringify({ appearance: "dark" }));
    (SecureStore.getItemAsync as jest.Mock).mockRejectedValueOnce(
      new Error("keychain locked"),
    );
    await migrateSettings(); // that session runs on defaults…
    // …and the user changes something during it.
    saveSettingsSync({ ...DEFAULT_SETTINGS, fontScale: 1.2 });
    const next = await loadSettings(); // next launch: Keychain readable again
    expect(next.fontScale).toBe(1.2); // the edit survives
    expect(next.appearance).toBe("system"); // the stale blob doesn't win
    expect(readSettingsSync()?.fontScale).toBe(1.2);
    expect(mockStore.has(LEGACY)).toBe(false);
  });

  it("drops a backup kept by an earlier build's migration", async () => {
    mockStore.set(LEGACY, JSON.stringify({ appearance: "dark" }));
    saveSettingsSync({ ...DEFAULT_SETTINGS, appearance: "light" });
    // An earlier build migrated (marker set) and kept the Keychain copy.
    await migrateSettings();
    mockStore.set(LEGACY, JSON.stringify({ appearance: "dark" }));
    clearDroppedMarker();
    await dropLegacySettingsBackup();
    expect(mockStore.has(LEGACY)).toBe(false);
    expect(readSettingsSync()?.appearance).toBe("light");
  });

  it("writes in call order with no read-merge race", async () => {
    saveSettingsSync({ ...DEFAULT_SETTINGS, hideNsfw: true });
    const a = updateSettings({ fontScale: 1.2 });
    const b = updateSettings({ oledBlack: true });
    await Promise.all([a, b]);
    await migrateSettings();
    const s = readSettingsSync();
    expect(s?.fontScale).toBe(1.2);
    expect(s?.oledBlack).toBe(true);
  });
});
