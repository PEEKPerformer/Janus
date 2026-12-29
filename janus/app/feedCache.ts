import { communityKey } from "../core/ids";
import type { PageCursor } from "../core/pagination";
import { accountScopedKey, createIndexedCache } from "./accountCaches";

/**
 * Feed first-page disk cache: page 1 of every feed you open, so a relaunch
 * (or switching back to a feed) paints posts instantly instead of a
 * skeleton, then revalidates in the background (see `useFeed`'s cache
 * option for the swap rules).
 *
 *  - Fresh for {@link FEED_FRESH_MS}: painted instantly, then revalidated.
 *  - Up to {@link FEED_MAX_AGE_MS}: kept only as a fallback — a stale feed is
 *    NOT painted over a skeleton (hours-old Hot would visibly reshuffle), but
 *    if the fetch fails it beats an error screen.
 *  - LRU-capped at {@link FEED_CACHE_MAX_ENTRIES} feed keys.
 *
 * Only page 1 is stored (items + its next cursor, so load-more continues
 * seamlessly from the cached page). Partial failures aren't: they carry
 * Error objects, and the revalidation reports them afresh anyway. Offline,
 * the Plane-mode pack is the feed and this cache is neither read nor written.
 */
export const FEED_FRESH_MS = 30 * 60_000;
/**
 * A page 1 fetched less than this long ago is painted WITHOUT a background
 * revalidation: popping back to a feed, or re-opening a community you just
 * left, costs no request (pull-to-refresh still fetches).
 */
export const FEED_REVALIDATE_MIN_MS = 3 * 60_000;
/**
 * Coming back to a feed whose page 1 is older than this refetches it (see
 * useFeed's `catchUp`): the age past which a cold start wouldn't have painted
 * it either. Demo mode lowers it, so a return can be tried without waiting
 * half an hour.
 */
let returnMs = FEED_FRESH_MS;
export const feedReturnMs = (): number => returnMs;
export function setFeedReturnMs(ms: number): void {
  returnMs = ms;
}
export const FEED_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
export const FEED_CACHE_MAX_ENTRIES = 40;

export const FEED_CACHE = createIndexedCache("janus.feeds.v1", {
  maxEntries: FEED_CACHE_MAX_ENTRIES,
  maxAgeMs: FEED_MAX_AGE_MS,
});

/** What's cached per feed key. */
export interface CachedFeedPage<T> {
  items: T[];
  nextCursor?: PageCursor;
}

/** Everything that selects which posts a feed shows, and AS whom. */
export interface FeedCacheKeyParts {
  /** Signed-in account ids (votes/subscriptions are per account). */
  accountIds: readonly string[];
  scope: string;
  mode: string;
  /** Adapter pool identity ("source:instance,…"). */
  poolKey: string;
  communityId?: string;
  multiId?: string;
  /** Group id + members (an edited group must not reuse the old page). */
  groupKey?: string;
  /** A guest's starter Lemmy picks merged into Subscribed. */
  extraKey?: string;
  sort: string;
  timeWindow?: string;
  feedMix?: string;
}

export function feedCacheKey(p: FeedCacheKeyParts): string {
  return accountScopedKey(
    p.accountIds,
    [
      "feed",
      p.scope,
      p.mode,
      p.poolKey,
      `c=${p.communityId ?? ""}`,
      `m=${p.multiId ?? ""}`,
      `g=${p.groupKey ?? ""}`,
      `x=${p.extraKey ?? ""}`,
      p.sort,
      p.timeWindow ?? "",
      p.feedMix ?? "",
    ].join("|"),
  );
}

/**
 * A community feed's key. Deliberately NOT {@link feedCacheKey}: a community
 * feed's posts depend only on the community, its sort/window and who's asking
 * — not on the home scope, feed mode or adapter pool the screen happens to sit
 * in — so one canonical key lets the Plane-mode packer seed it (see
 * {@link seedCommunityFeedPage}) and lets it serve offline from any entry
 * point.
 */
export function communityFeedCacheKey(p: {
  accountIds: readonly string[];
  communityId: string;
  sort: string;
  timeWindow?: string;
}): string {
  return accountScopedKey(
    p.accountIds,
    ["community", communityKey(p.communityId), p.sort, p.timeWindow ?? ""].join(
      "|",
    ),
  );
}

/**
 * Write a community's page 1 as the packer fetched it, so the feed opens
 * instantly after landing (and serves offline even outside the pack's own
 * feed). An empty page writes nothing (it would only shadow a better one).
 */
export function seedCommunityFeedPage<T>(
  key: string,
  page: CachedFeedPage<T>,
  now: number,
): void {
  if (!page.items.length) return;
  FEED_CACHE.write(key, page, now);
}

/**
 * A cached page 1 at ANY age within the keep window — the offline fallback
 * ("from your recent browsing"). Null on a miss or an empty page.
 */
export function readFeedFallback<T>(
  key: string | null,
  now: number,
): { page: CachedFeedPage<T>; ageMs: number } | null {
  if (!key) return null;
  const hit = FEED_CACHE.read<CachedFeedPage<T>>(key, now, FEED_MAX_AGE_MS);
  if (!hit || !Array.isArray(hit.value?.items) || !hit.value.items.length)
    return null;
  return { page: hit.value, ageMs: hit.ageMs };
}

/**
 * Patch posts inside one cached page (e.g. a vote or save made while it was
 * on screen), so a relaunch within the TTL doesn't resurrect the old state.
 * Keeps the entry's timestamp.
 */
export function patchCachedFeedPosts<T extends { id: string }>(
  key: string,
  patch: (item: T) => T,
): void {
  FEED_CACHE.patch<CachedFeedPage<T>>(key, (page) => {
    if (!page || !Array.isArray(page.items)) return page;
    const items = page.items.map(patch);
    return items.some((p, i) => p !== page.items[i])
      ? { ...page, items }
      : page;
  });
}
