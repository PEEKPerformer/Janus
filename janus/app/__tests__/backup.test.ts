import { readdirSync, readFileSync, statSync } from "fs";
import { join, relative } from "path";
import * as SecureStore from "expo-secure-store";
import { createMMKV } from "react-native-mmkv";

import {
  BACKED_UP,
  LEFT_OUT,
  backupFileName,
  createBackup,
  looksLikeBackup,
  readBackup,
  restoreBackup,
  type Backup,
  type RestoreMode,
} from "../backup";
import { getAiLensPolicy, setAiLensPolicy } from "../aiLensPolicy";
import {
  favoriteChoices,
  hideFromFavorites,
  pinCommunity,
  replaceFavorites,
  subscribeFavorites,
} from "../communityAffinity";
import {
  __resetCommunityPrefs,
  getCommunitySort,
  setCommunitySort,
  setCommunityView,
  peekCommunityView,
} from "../communityPrefs";
import { loadGroups, saveGroup } from "../feedGroups";
import { getNotifyPrefs, setNotifyPrefs } from "../notify/prefs";
import { getPackPrefs, setPackPrefs } from "../packPrefs";
import {
  __resetReadLater,
  addReadLater,
  flushReadLater,
  initReadLater,
  listReadLater,
} from "../readLater";
import {
  __resetSavedCategories,
  flushSavedCategories,
  getCategory,
  setCategory,
} from "../savedCategories";
import {
  __resetSavedSearches,
  addSearch,
  flushSavedSearches,
  listSavedSearches,
  markChecked,
  removeSearch,
} from "../savedSearches";
import { DEFAULT_SETTINGS, type JanusSettings } from "../settingsStore";
import {
  __resetThreadSeries,
  flushThreadSeries,
  followSeries,
  isFollowedSeries,
  listAllSeries,
} from "../threadSeries";
import {
  __resetUserTags,
  flushUserTags,
  getUserTag,
  setUserTag,
} from "../userTags";

const PICS = "reddit:www.reddit.com:community:pics";
const LINUX = "lemmy:lemmy.ml:community:12";
const POST = "reddit:www.reddit.com:post:t3_a";
const MADE = new Date("2026-12-01T09:00:00Z");

const pin = (id: string, name: string) => ({
  id,
  source: "reddit" as const,
  instance: "www.reddit.com",
  name,
  handle: `r/${name}`,
});

const group = (id: string, name: string, member = "privacy") => ({
  id,
  name,
  members: [{ source: "reddit" as const, name: member }],
});

const queued = (id: string, title: string) => ({
  id,
  title,
  community: { handle: "r/pics" },
  source: "reddit",
  commentCount: 3,
});

/** What a reinstall does: every store empty, nothing in memory. */
async function reinstall() {
  for (const m of (globalThis as any).__mmkvStores) m.clear();
  for (const key of BACKED_UP) await SecureStore.deleteItemAsync(key);
  __resetCommunityPrefs();
  __resetReadLater();
  __resetSavedCategories();
  __resetSavedSearches();
  __resetThreadSeries();
  __resetUserTags();
}

/** The app started again: what was stored is, and nothing is in memory. */
async function relaunch() {
  await flushReadLater();
  await flushSavedCategories();
  await flushSavedSearches();
  await flushThreadSeries();
  await flushUserTags();
  __resetCommunityPrefs();
  __resetReadLater();
  __resetSavedCategories();
  __resetSavedSearches();
  __resetThreadSeries();
  __resetUserTags();
}

/** One Keychain item can't be read, until the function this returns is called. */
function lock(key: string): () => void {
  const get = SecureStore.getItemAsync as jest.Mock;
  const real = get.getMockImplementation()!;
  get.mockImplementation(async (k: string) => {
    if (k === key) throw new Error("locked");
    return real(k);
  });
  return () => get.mockImplementation(real);
}

/** The settings as the app holds them, and the way in that restore gets. */
let settings: JanusSettings;
const ctx = {
  setSettings: (patch: (s: JanusSettings) => Partial<JanusSettings>) => {
    settings = { ...settings, ...patch(settings) };
  },
};

function read(text: string): Backup {
  const r = readBackup(text);
  if (!r.ok) throw new Error(r.reason);
  return r.backup;
}

const restore = (text: string, mode: RestoreMode) =>
  restoreBackup(read(text), mode, ctx);

/** One of everything a backup keeps. */
async function setUp(): Promise<string> {
  settings = {
    ...DEFAULT_SETTINGS,
    appearance: "dark",
    swipe: { ...DEFAULT_SETTINGS.swipe, leftLong: "downvote" },
    shareUsageData: true,
    filters: {
      keywords: ["spoiler"],
      mutedCommunities: [LINUX as any],
      mutedUsers: [],
      mutedLabels: { [LINUX]: "linux@lemmy.ml" },
      wholeWords: true,
    },
  };
  await saveGroup(group("g1", "Privacy"));
  await pinCommunity(pin(PICS, "pics"), 5);
  await hideFromFavorites(LINUX);
  await setCommunitySort(PICS, "post", "top");
  setUserTag("u/spez", { label: "ceo", color: "#ff6a3d" });
  addSearch({ query: "older watch", source: "all" }, 1);
  addSearch({ query: "gpu deals", source: "reddit", communityId: PICS }, 2);
  markChecked(listSavedSearches()[0].id, ["reddit:x:post:seen1"], 3);
  followSeries(
    {
      title: "Daily Question Thread - June 09, 2026",
      source: "reddit",
      community: { id: PICS, handle: "r/pics" },
    },
    4,
  );
  setCategory(POST, "Recipes");
  addReadLater(queued(POST, "Later"), 5);
  setPackPrefs({
    feedLimit: 200,
    communities: [{ id: PICS, handle: "r/pics", source: "reddit" }],
  });
  setNotifyPrefs({ enabled: true, content: "sender" });
  setAiLensPolicy({ full: "hide" });
  return createBackup(settings, { now: MADE, version: "0.8.1" });
}

beforeEach(async () => {
  await reinstall();
  settings = { ...DEFAULT_SETTINGS };
});

describe("the store inventory", () => {
  const ROOT = join(__dirname, "../..");
  const sources = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory())
        return /^(__tests__|testing)$/.test(name) ? [] : sources(path);
      return /\.tsx?$/.test(name) ? [path] : [];
    });
  const files = sources(ROOT).map((path) => ({
    path: relative(ROOT, path),
    // Comments name stores too; only code opens them.
    code: readFileSync(path, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|\s)\/\/.*$/gm, ""),
  }));
  const listed = new Set([...BACKED_UP, ...Object.values(LEFT_OUT).flat()]);
  /** Named like a store, but isn't one. */
  const NOT_STORES = ["janus.redditBrowser.error"];

  it("has a decision for every store in the app", () => {
    const found = files.flatMap(({ path, code }) =>
      [...code.matchAll(/["'`](janus\.[A-Za-z][\w.]*)["'`]/g)].map((m) => ({
        path,
        id: m[1],
      })),
    );
    expect(found.length).toBeGreaterThan(50);
    // A new one? Add it to a section of app/backup.ts, or to LEFT_OUT.
    expect(
      found.filter((f) => !listed.has(f.id) && !NOT_STORES.includes(f.id)),
    ).toEqual([]);
  });

  it("knows every file that opens a store by another kind of name", () => {
    const named = [...listed].map((id) => new RegExp(`["'\`]${id}`));
    const strangers = files
      .filter(
        ({ code }) =>
          /createMMKV\(|SecureStore\.setItemAsync\(/.test(code) &&
          !named.some((id) => id.test(code)),
      )
      .map((f) => f.path);
    // These open whichever store they're told to.
    expect(strangers.sort()).toEqual([
      "app/accountCaches.ts",
      "app/postIdStore.ts",
      "app/swrCache.ts",
    ]);
  });

  it("lists each store once, and none that's gone", () => {
    const all = [...BACKED_UP, ...Object.values(LEFT_OUT).flat()];
    expect(all.filter((id, i) => all.indexOf(id) !== i)).toEqual([]);
    const code = files
      .filter((f) => f.path !== "app/backup.ts")
      .map((f) => f.code)
      .join("\n");
    expect(all.filter((id) => !code.includes(id))).toEqual([]);
  });
});

describe("createBackup", () => {
  it("writes a readable, versioned file", async () => {
    const text = await setUp();
    expect(looksLikeBackup(text)).toBe(true);
    expect(text).toContain('\n  "contents"');
    const file = JSON.parse(text);
    expect(file).toMatchObject({
      janusBackup: 1,
      made: "2026-12-01T09:00:00.000Z",
      madeWith: "0.8.1",
      contents: {
        settings: { appearance: "dark", swipe: { leftLong: "downvote" } },
        filters: { keywords: ["spoiler"] },
        userTags: { "u/spez": { label: "ceo" } },
      },
    });
    expect(Object.keys(file.contents)).toHaveLength(13);
  });

  it("leaves out accounts, history and what asks you first", async () => {
    await SecureStore.setItemAsync("janus.accounts.v1", '["jwt-secret"]');
    await SecureStore.setItemAsync("janus.hf.token", "hf-secret");
    createMMKV({ id: "janus.drafts.v2" }).set("post", "draft-secret");
    setNotifyPrefs({ accounts: { "reddit:x:user:me-secret": {} as any } });
    const text = await setUp();
    expect(text).not.toMatch(/secret/);
    expect(text).not.toMatch(/shareUsageData|autoMute|seenIds|seen1|\\u0000/);
    expect(JSON.parse(text).contents.notifications).not.toHaveProperty(
      "enabled",
    );
  });

  it("doesn't put empty parts in the file", async () => {
    const file = JSON.parse(await createBackup(settings));
    expect(Object.keys(file.contents)).toEqual([
      "settings",
      "planeMode",
      "notifications",
      "aiLens",
    ]);
  });

  it.each([
    "janus.feedGroups.v1",
    "janus.communitySort.v1",
    "janus.userTags.v1",
    "janus.savedSearches.v1",
    "janus.threadSeries.v1",
    "janus.savedCategories.v1",
    "janus.readLater.v1",
  ])("fails when %s can't be read, rather than leave it out", async (key) => {
    const text = await setUp();
    await relaunch();
    const unlock = lock(key);
    await expect(createBackup(settings)).rejects.toThrow();
    unlock();
    // The failed read wasn't taken for an empty store: the next try has it.
    expect(
      await createBackup(settings, { now: MADE, version: "0.8.1" }),
    ).toEqual(text);
  });

  it("fails when an old install's pins can't be moved over", async () => {
    const unlock = lock("janus.pinnedCommunities.v1");
    await expect(createBackup(settings)).rejects.toThrow("Pinned communities");
    unlock();
    await expect(createBackup(settings)).resolves.toBeTruthy();
  });

  it("names the file by the phone's date", () => {
    expect(backupFileName(new Date(2026, 0, 5, 23))).toBe(
      "janus-backup-2026-01-05.json",
    );
  });
});

describe("restoring after a reinstall", () => {
  it.each<RestoreMode>(["merge", "replace"])(
    "%s brings everything back",
    async (mode) => {
      const text = await setUp();
      await reinstall();
      settings = { ...DEFAULT_SETTINGS };
      expect(await restore(text, mode)).toEqual([]);

      expect(settings.appearance).toBe("dark");
      expect(settings.swipe.leftLong).toBe("downvote");
      expect(settings.filters).toEqual({
        keywords: ["spoiler"],
        mutedCommunities: [LINUX],
        mutedUsers: [],
        mutedLabels: { [LINUX]: "linux@lemmy.ml" },
        wholeWords: true,
      });
      // Consent isn't carried over.
      expect(settings.shareUsageData).toBe(false);
      expect(getNotifyPrefs()).toMatchObject({
        enabled: false,
        content: "sender",
      });
      expect(await loadGroups()).toEqual([group("g1", "Privacy")]);
      const favorites = await favoriteChoices();
      expect(favorites.pinned.map((p) => p.handle)).toEqual(["r/pics"]);
      expect(favorites.hidden).toEqual([LINUX]);
      expect(await getCommunitySort(PICS, "post")).toBe("top");
      expect(getUserTag("u/spez")).toEqual({ label: "ceo", color: "#ff6a3d" });
      expect(listSavedSearches().map((w) => w.query)).toEqual([
        "gpu deals",
        "older watch",
      ]);
      expect(isFollowedSeries(PICS, "Daily Question Thread - July 1")).toBe(
        true,
      );
      expect(getCategory(POST)).toBe("Recipes");
      expect(listReadLater().map((e) => e.title)).toEqual(["Later"]);
      expect(getPackPrefs()).toMatchObject({
        feedLimit: 200,
        communities: [{ id: PICS }],
      });
      expect(getAiLensPolicy().full).toBe("hide");

      // And it's stored, not only in memory.
      __resetReadLater();
      await initReadLater();
      expect(listReadLater()).toHaveLength(1);
    },
  );

  it("a watch counts what came before the backup as seen", async () => {
    const text = await setUp();
    await reinstall();
    await restore(text, "merge");
    const [newest] = listSavedSearches();
    expect(newest.createdAt).toBe(MADE.getTime());
    expect(newest.seenIds).toEqual([]);
  });
});

describe("merging into a phone in use", () => {
  it("keeps what you changed here and adds the rest", async () => {
    const text = await setUp();
    await reinstall();
    settings = {
      ...DEFAULT_SETTINGS,
      appearance: "light",
      filters: {
        ...DEFAULT_SETTINGS.filters,
        keywords: ["Spoiler", "election"],
      },
    };
    await saveGroup(group("g1", "Renamed"));
    await saveGroup(group("g2", "Mine", "news"));
    await pinCommunity(pin(LINUX, "linux"), 9);
    await setCommunitySort(PICS, "post", "new");
    await setCommunityView(PICS, "gallery");
    setUserTag("u/spez", { label: "here", color: "#18d6a6" });
    setUserTag("u/me", { label: "me", color: "#18d6a6" });
    addReadLater(queued("reddit:www.reddit.com:post:t3_b", "Newer"), 9);
    setPackPrefs({ feedLimit: 25 });

    expect(await restore(text, "merge")).toEqual([]);

    expect(settings.appearance).toBe("light");
    expect(settings.swipe.leftLong).toBe("downvote");
    expect(settings.filters.keywords).toEqual(["Spoiler", "election"]);
    expect(settings.filters.mutedCommunities).toEqual([LINUX]);
    expect((await loadGroups()).map((g) => g.name)).toEqual([
      "Renamed",
      "Mine",
    ]);
    // Pinned here, so the file can't hide it from Frequent.
    const favorites = await favoriteChoices();
    expect(favorites.pinned.map((p) => p.id)).toEqual([LINUX, PICS]);
    expect(favorites.hidden).toEqual([]);
    expect(await getCommunitySort(PICS, "post")).toBe("new");
    expect(peekCommunityView(PICS)).toBe("gallery");
    expect(getUserTag("u/spez")?.label).toBe("here");
    expect(getUserTag("u/me")?.label).toBe("me");
    expect(listReadLater().map((e) => e.title)).toEqual(["Newer", "Later"]);
    expect(getPackPrefs().feedLimit).toBe(25);
    expect(getPackPrefs().communities.map((c) => c.id)).toEqual([PICS]);
  });

  it("doesn't write over a list it couldn't read", async () => {
    const text = await setUp();
    addReadLater(queued("reddit:www.reddit.com:post:t3_b", "Newer"), 9);
    await relaunch();
    const unlock = lock("janus.readLater.v1");
    expect(await restore(text, "merge")).toEqual(["Read Later"]);
    unlock();
    expect(await restore(text, "merge")).toEqual([]);
    expect(listReadLater().map((e) => e.title)).toEqual(["Newer", "Later"]);
  });

  it("twice is the same as once", async () => {
    const text = await setUp();
    await restore(text, "merge");
    await restore(text, "merge");
    expect(await loadGroups()).toHaveLength(1);
    expect(listSavedSearches()).toHaveLength(2);
    expect(listAllSeries()).toHaveLength(1);
    expect(settings.filters.keywords).toEqual(["spoiler"]);
  });

  it("replace drops what the file doesn't have, in the parts it holds", async () => {
    const text = JSON.stringify({
      janusBackup: 1,
      contents: { userTags: { "u/a": { label: "a", color: "#18d6a6" } } },
    });
    setUserTag("u/mine", { label: "mine", color: "#18d6a6" });
    addReadLater(queued(POST, "Untouched"), 1);
    await restore(text, "replace");
    expect(getUserTag("u/mine")).toBeUndefined();
    expect(getUserTag("u/a")?.label).toBe("a");
    expect(listReadLater()).toHaveLength(1);
  });

  it("replace leaves a watch you still have what it has shown you", async () => {
    const text = await setUp();
    const later = MADE.getTime() + 1000;
    const [gpu, older] = listSavedSearches();
    markChecked(gpu.id, ["reddit:x:post:seen2"], later);
    removeSearch(older.id);
    addSearch({ query: "only here", source: "all" }, later);
    await restore(text, "replace");
    const byQuery = Object.fromEntries(
      listSavedSearches().map((w) => [w.query, w]),
    );
    expect(Object.keys(byQuery).sort()).toEqual(["gpu deals", "older watch"]);
    expect(byQuery["gpu deals"]).toMatchObject({
      createdAt: 2,
      lastCheckedAt: later,
      seenIds: ["reddit:x:post:seen1", "reddit:x:post:seen2"],
    });
    // Gone from here, it starts from the backup's date.
    expect(byQuery["older watch"].createdAt).toBeGreaterThan(2);
    expect(byQuery["older watch"].seenIds).toEqual([]);
  });

  it("a part that can't be stored keeps what you have, and is named", async () => {
    const text = await setUp();
    await reinstall();
    setUserTag("u/mine", { label: "mine", color: "#18d6a6" });
    const put = SecureStore.setItemAsync as jest.Mock;
    const real = put.getMockImplementation()!;
    put.mockImplementation(async (k: string, v: string) => {
      if (k === "janus.userTags.v1") throw new Error("full");
      return real(k, v);
    });
    expect(await restore(text, "replace")).toEqual(["User tags"]);
    put.mockImplementation(real);
    expect(getUserTag("u/mine")?.label).toBe("mine");
    expect(getUserTag("u/spez")).toBeUndefined();
    expect(listReadLater()).toHaveLength(1);
  });

  it("tells an open drawer that the pins are others now", async () => {
    const heard = jest.fn();
    const stop = subscribeFavorites(heard);
    await replaceFavorites({ pinned: [], hidden: [LINUX] });
    expect(heard).toHaveBeenCalledTimes(1);
    stop();
  });
});

describe("files that aren't right", () => {
  it.each([
    ["", "notBackup"],
    ["just some text", "notBackup"],
    ["[]", "notBackup"],
    ["null", "notBackup"],
    ['{"a": 1}', "notBackup"],
    ['{"janusBackup": 1, "contents": {"setti', "damaged"],
    ['{"janusBackup": "one", "contents": {}}', "damaged"],
    ['{"janusBackup": 1}', "damaged"],
    ['{"janusBackup": 1, "contents": {}}', "damaged"],
    ['{"janusBackup": 1, "contents": {"settings": 5}}', "damaged"],
  ])("%s", (text, reason) => {
    expect(readBackup(text)).toEqual({ ok: false, reason });
  });

  it("leaves out damaged entries, counts them, and keeps the rest", async () => {
    const b = read(
      JSON.stringify({
        janusBackup: 1,
        made: "not a date",
        contents: {
          settings: { appearance: "purple", oledBlack: true, haptics: null },
          filters: { keywords: ["ok", 7], mutedUsers: ["nonsense"] },
          customFeeds: [group("g", "Good"), { id: "bad" }, null],
          userTags: { "u/a": { label: "a", color: "red" }, "u/b": 3 },
          watches: [
            { query: "x", source: "nowhere", seenIds: 4 },
            { query: 9 },
            { query: "in", source: "all", communityId: "junk" },
          ],
          readLater: [{ ...queued(POST, "t"), community: "r/pics" }],
          planeMode: { feedLimit: "lots", communities: [{ id: 1 }] },
          savedCategories: "gone",
          somethingNew: { a: 1 },
        },
      }),
    );
    expect(b.made).toBeNull();
    expect(b.newer).toBe(false);
    expect(b.parts.map((p) => [p.id, p.detail])).toEqual([
      ["settings", "1 changed"],
      ["filters", "1 keyword"],
      ["customFeeds", "1"],
      ["userTags", "1"],
      ["watches", "1"],
      ["planeMode", "Defaults"],
    ]);
    // 2 settings, 2 filters, 2 feeds, 1 tag, 2 watches, 1 post with no date,
    // 2 Plane Mode choices, and the categories.
    expect(b.dropped).toBe(13);
    expect(await restoreBackup(b, "replace", ctx)).toEqual([]);
    // A choice that was no good leaves yours alone.
    expect(settings.appearance).toBe("system");
    expect(settings.oledBlack).toBe(true);
    expect(getUserTag("u/a")?.color).toMatch(/^#/);
  });

  it("reads what it knows of a newer file", () => {
    const b = read(
      JSON.stringify({
        janusBackup: 9,
        madeWith: "3.0.0",
        contents: { hologram: {}, settings: { oledBlack: true, warp: 9 } },
      }),
    );
    expect(b).toMatchObject({ newer: true, madeWith: "3.0.0", dropped: 0 });
    expect(b.parts.map((p) => p.id)).toEqual(["settings"]);
  });

  it("a file just made has nothing damaged in it, and says what it holds", async () => {
    const b = read(await setUp());
    expect(b.dropped).toBe(0);
    expect(b.parts.map((p) => `${p.label}: ${p.detail}`)).toEqual([
      "Settings and gestures: 2 changed",
      "Mutes and filters: 1 muted, 1 keyword",
      "Custom feeds: 1",
      "Pinned communities: 1, 1 hidden",
      "Sorts and views by community: 1",
      "User tags: 1",
      "Watches: 2",
      "Followed threads: 1",
      "Saved categories: 1 item in 1",
      "Read Later: 1 post",
      "Plane Mode choices: 2 changed",
      "Notification choices: 1 changed",
      "AI Lens choices: 1 changed",
    ]);
  });
});
