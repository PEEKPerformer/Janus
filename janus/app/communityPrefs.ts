import * as SecureStore from "expo-secure-store";

import { TIME_WINDOWS, type TimeWindow } from "../core/capabilities";

/**
 * Per-community remembered preferences. Source-agnostic: a key is any
 * community's JanusId, so a subreddit and a Lemmy community remember things the
 * same way.
 *
 * - `post` / `comment`: last chosen sort. Gated behind
 *   settings.rememberCommunitySort at the call site.
 * - `postWindow`: the time range picked with a windowed post sort (Top · All
 *   time); it outlives a switch to an unwindowed one.
 * - `view`: list vs gallery, written when the user toggles the feed view inside
 *   a community; overrides settings.defaultFeedView there. Custom feeds and
 *   multireddits remember theirs here too, under `group:<id>` / `multi:<id>`.
 * - `galleryOffered`: the one-time "Mostly images here — View as gallery"
 *   suggestion was shown (accepted or dismissed) for this community.
 *
 * Reads are served from an in-memory copy after the first load, and writes are
 * serialized, so a sort change and a view toggle landing together can't
 * clobber each other. {@link peekCommunityView} reads the copy synchronously so
 * a feed can pick its initial view without a flash once prefs are loaded.
 */

const KEY = "janus.communitySort.v1";
const CAP = 300; // bound the store

export type CommunitySortKind = "post" | "comment";
export type CommunityView = "list" | "gallery";
export type CommunityPrefsEntry = {
  post?: string;
  postWindow?: string;
  comment?: string;
  view?: CommunityView;
  galleryOffered?: boolean;
};
type Entry = CommunityPrefsEntry;
type Store = Record<string, Entry>;

/** The stored prefs, once they've been read successfully. */
let cache: Store | null = null;
/**
 * Changes made while storage couldn't be read. They're NOT written then (that
 * write would replace every other community's prefs with just this one); the
 * next successful read merges them in and persists.
 */
let unsynced: Store = {};
let loading: Promise<Store | null> | null = null;
let writes: Promise<void> = Promise.resolve();

/** What a backup holds, as prefs per community; anything else is left out. */
export function coerceCommunityPrefs(raw: unknown): Store {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Store = {};
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!v || typeof v !== "object") continue;
    const e = v as Record<string, unknown>;
    const view = validView(e.view);
    const entry: Entry = {
      ...(typeof e.post === "string" && { post: e.post }),
      ...(TIME_WINDOWS.some((w) => w === e.postWindow) && {
        postWindow: e.postWindow as string,
      }),
      ...(typeof e.comment === "string" && { comment: e.comment }),
      ...(view && { view }),
      ...(e.galleryOffered === true && { galleryOffered: true }),
    };
    if (Object.keys(entry).length) out[id] = entry;
  }
  return out;
}

/** The stored prefs; null when storage couldn't be read (retry later). */
async function readDisk(): Promise<Store | null> {
  let raw: string | null;
  try {
    raw = await SecureStore.getItemAsync(KEY);
  } catch {
    return null;
  }
  try {
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Store)
      : {};
  } catch {
    return {}; // corrupt: unrecoverable either way
  }
}

/** Whatever is known right now (stored, or this session's unsynced edits). */
function known(): Store {
  return cache ?? unsynced;
}

/**
 * The key `id`'s prefs are under: its own, or the same id in another case (a
 * typed "r/askreddit" is r/AskReddit).
 */
function keyIn(store: Store, id: string): string {
  if (store[id]) return id;
  const same = id.toLowerCase();
  return Object.keys(store).find((k) => k.toLowerCase() === same) ?? id;
}

function entryOf(id: string): Entry | undefined {
  const store = known();
  return store[keyIn(store, id)];
}

/**
 * The stored prefs, read once and then served from memory. A failed read is
 * NOT cached: it resolves null and the next call retries.
 */
async function load(): Promise<Store | null> {
  if (cache) return cache;
  if (!loading) {
    loading = readDisk().then((s) => {
      loading = null;
      if (!s) return null;
      const pending = Object.keys(unsynced);
      for (const id of pending) {
        const key = keyIn(s, id);
        s[key] = { ...s[key], ...unsynced[id] };
      }
      unsynced = {};
      cache = s;
      if (pending.length) void persist();
      return s;
    });
  }
  return loading;
}

function persist(): Promise<void> {
  const run = async () => {
    if (!cache) return;
    try {
      await SecureStore.setItemAsync(KEY, JSON.stringify(cache));
    } catch {
      /* non-fatal */
    }
  };
  writes = writes.then(run, run);
  return writes;
}

/** Merge `patch` into one community's entry and persist, one write at a time. */
function mutate(communityId: string, patch: Partial<Entry>): Promise<void> {
  const run = async () => {
    const store = await load();
    if (!store) {
      // Unreadable storage: remember it for this session, write it later.
      unsynced[communityId] = { ...unsynced[communityId], ...patch };
      return;
    }
    // Re-insert so the key becomes the newest (eviction drops the oldest).
    const key = keyIn(store, communityId);
    const prev = store[key];
    delete store[key];
    store[key] = { ...prev, ...patch };
    const keys = Object.keys(store);
    if (keys.length > CAP) {
      for (const k of keys.slice(0, keys.length - CAP)) delete store[k];
    }
    try {
      await SecureStore.setItemAsync(KEY, JSON.stringify(store));
    } catch {
      /* non-fatal */
    }
  };
  writes = writes.then(run, run);
  return writes;
}

/** Every community's prefs, for a backup. Throws when storage can't be read. */
export async function allCommunityPrefs(): Promise<Store> {
  const store = await load();
  if (!store) throw new Error("Community preferences couldn't be read");
  return { ...store };
}

/**
 * Rewrite every community's prefs from what's stored now (a restored backup),
 * the newest last. A storage error throws and changes nothing.
 */
export function rewriteCommunityPrefs(
  fn: (stored: Store) => Store,
): Promise<void> {
  const run = async () => {
    const next = Object.fromEntries(
      Object.entries(fn(await allCommunityPrefs())).slice(-CAP),
    );
    await SecureStore.setItemAsync(KEY, JSON.stringify(next));
    cache = next;
  };
  const done = writes.then(run, run);
  writes = done.catch(() => undefined);
  return done;
}

/** Warm the in-memory copy (call early so {@link peekCommunityView} answers). */
export function preloadCommunityPrefs(): Promise<void> {
  return load().then(() => undefined);
}

export async function getCommunitySort(
  communityId: string,
  kind: CommunitySortKind,
): Promise<string | undefined> {
  await load();
  return entryOf(communityId)?.[kind];
}

export function setCommunitySort(
  communityId: string,
  kind: CommunitySortKind,
  sort: string,
): Promise<void> {
  return mutate(communityId, { [kind]: sort });
}

/** The post sort last used in a community, with its time range. */
export interface RememberedPostSort {
  sort?: string;
  window?: TimeWindow;
}

/** Remember a post sort; `window` for the windowed ones. */
export function setCommunityPostSort(
  communityId: string,
  sort: string,
  window?: TimeWindow,
): Promise<void> {
  return mutate(
    communityId,
    window ? { post: sort, postWindow: window } : { post: sort },
  );
}

/**
 * Synchronous read, so a community feed can open on its remembered sort
 * instead of fetching the default one first. Null while prefs haven't loaded
 * (pair with {@link getCommunityPostSort}).
 */
export function peekCommunityPostSort(
  communityId: string,
): RememberedPostSort | null {
  return cache ? postSortOf(entryOf(communityId)) : null;
}

export async function getCommunityPostSort(
  communityId: string,
): Promise<RememberedPostSort> {
  await load();
  return postSortOf(entryOf(communityId));
}

function postSortOf(e: Entry | undefined): RememberedPostSort {
  return {
    sort: e?.post,
    window: TIME_WINDOWS.find((w) => w === e?.postWindow),
  };
}

/** The remembered list/gallery view for a community, if the user set one. */
export async function getCommunityView(
  communityId: string,
): Promise<CommunityView | undefined> {
  await load();
  return validView(entryOf(communityId)?.view);
}

/**
 * Synchronous read of the remembered view. Undefined when nothing is
 * remembered OR prefs haven't loaded yet — pair with {@link getCommunityView}.
 */
export function peekCommunityView(
  communityId: string,
): CommunityView | undefined {
  return validView(entryOf(communityId)?.view);
}

export function setCommunityView(
  communityId: string,
  view: CommunityView,
): Promise<void> {
  return mutate(communityId, { view });
}

/** Whether the "View as gallery" suggestion was already shown here. */
export async function wasGalleryOffered(communityId: string): Promise<boolean> {
  await load();
  return !!entryOf(communityId)?.galleryOffered;
}

/** Sync variant of {@link wasGalleryOffered}; false until prefs have loaded. */
export function peekGalleryOffered(communityId: string): boolean {
  return !!entryOf(communityId)?.galleryOffered;
}

export function markGalleryOffered(communityId: string): Promise<void> {
  return mutate(communityId, { galleryOffered: true });
}

function validView(v: unknown): CommunityView | undefined {
  return v === "list" || v === "gallery" ? v : undefined;
}

/** Test hook: drop the in-memory copy so the next read hits storage. */
export function __resetCommunityPrefs(): void {
  cache = null;
  unsynced = {};
  loading = null;
  writes = Promise.resolve();
}
