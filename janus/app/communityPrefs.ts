import * as SecureStore from "expo-secure-store";

/**
 * Per-community remembered preferences. Source-agnostic: a key is any
 * community's JanusId, so a subreddit and a Lemmy community remember things the
 * same way.
 *
 * - `post` / `comment`: last chosen sort. Gated behind
 *   settings.rememberCommunitySort at the call site.
 * - `view`: list vs gallery, written when the user toggles the feed view inside
 *   a community; overrides settings.defaultFeedView there.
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
type Entry = {
  post?: string;
  comment?: string;
  view?: CommunityView;
  galleryOffered?: boolean;
};
type Store = Record<string, Entry>;

let cache: Store | null = null;
let loading: Promise<Store> | null = null;
let writes: Promise<void> = Promise.resolve();

async function readDisk(): Promise<Store> {
  try {
    const raw = await SecureStore.getItemAsync(KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Store)
      : {};
  } catch {
    return {};
  }
}

async function load(): Promise<Store> {
  if (cache) return cache;
  if (!loading) {
    loading = readDisk().then((s) => {
      cache = s;
      loading = null;
      return s;
    });
  }
  return loading;
}

/** Merge `patch` into one community's entry and persist, one write at a time. */
function mutate(communityId: string, patch: Partial<Entry>): Promise<void> {
  const run = async () => {
    const store = await load();
    // Re-insert so the key becomes the newest (eviction drops the oldest).
    const prev = store[communityId];
    delete store[communityId];
    store[communityId] = { ...prev, ...patch };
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

/** Warm the in-memory copy (call early so {@link peekCommunityView} answers). */
export function preloadCommunityPrefs(): Promise<void> {
  return load().then(() => undefined);
}

export async function getCommunitySort(
  communityId: string,
  kind: CommunitySortKind,
): Promise<string | undefined> {
  const store = await load();
  return store[communityId]?.[kind];
}

export function setCommunitySort(
  communityId: string,
  kind: CommunitySortKind,
  sort: string,
): Promise<void> {
  return mutate(communityId, { [kind]: sort });
}

/** The remembered list/gallery view for a community, if the user set one. */
export async function getCommunityView(
  communityId: string,
): Promise<CommunityView | undefined> {
  const store = await load();
  return validView(store[communityId]?.view);
}

/**
 * Synchronous read of the remembered view. Undefined when nothing is
 * remembered OR prefs haven't loaded yet — pair with {@link getCommunityView}.
 */
export function peekCommunityView(
  communityId: string,
): CommunityView | undefined {
  return validView(cache?.[communityId]?.view);
}

export function setCommunityView(
  communityId: string,
  view: CommunityView,
): Promise<void> {
  return mutate(communityId, { view });
}

/** Whether the "View as gallery" suggestion was already shown here. */
export async function wasGalleryOffered(communityId: string): Promise<boolean> {
  const store = await load();
  return !!store[communityId]?.galleryOffered;
}

/** Sync variant of {@link wasGalleryOffered}; false until prefs have loaded. */
export function peekGalleryOffered(communityId: string): boolean {
  return !!cache?.[communityId]?.galleryOffered;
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
  loading = null;
  writes = Promise.resolve();
}
