import {
  createSwrCache,
  type ListableSwrCache,
  type SwrCache,
} from "./swrCache";
import { registerAccountCache, sweepAccountCaches } from "./accountCaches";
import { FEED_CACHE } from "./feedCache";
import { INBOX_CACHE, PROFILE_CACHE } from "./userCaches";

/**
 * The comments disk cache, shared between its two writers: PostScreen (every
 * thread you open writes through) and the plane-mode packer (bulk-warms it
 * before a flight). Keeping the store id AND the key format in one place is
 * what guarantees a packed thread is found by the exact read PostScreen does.
 */
export const COMMENTS_CACHE: ListableSwrCache =
  createSwrCache("janus.comments.v1");
export const COMMENTS_TTL_MS = 120_000;

/** Cached value is the `Page<Comment>` exactly as the adapter returned it. */
export function commentsCacheKey(
  source: string,
  postId: string,
  sort: string,
): string {
  return `${source}:${postId}:${sort}`;
}

/**
 * Subscriptions disk cache. Subscriptions change slowly but `getSubscriptions`
 * is a blocking network round-trip (per signed-in instance) — so the community
 * picker/drawer used to stare at an empty list for seconds every open. Cached by
 * the set of signed-in account ids, painted instantly while a background refetch
 * reconciles. Cached value is the merged `Community[]`.
 */
export const SUBSCRIPTIONS_CACHE: SwrCache = createSwrCache(
  "janus.subscriptions.v1",
);
export const SUBSCRIPTIONS_TTL_MS = 300_000;

export function subscriptionsCacheKey(accountIds: string[]): string {
  return accountIds.slice().sort().join("|");
}

/**
 * Forget everything cached under an account — feed first pages, profiles
 * (incl. your Saved tab), the inbox and its unread count, plus any store
 * registered via {@link registerAccountCache}. Called when an account logs
 * out or is dropped, so nobody (another account, a guest) is ever painted the
 * old account's data. `accountKey` is the AccountRef id.
 */
export function invalidateAccountCaches(accountKey: string): void {
  // Naming the stores guarantees they exist (and so are registered).
  void [FEED_CACHE, PROFILE_CACHE, INBOX_CACHE];
  sweepAccountCaches(accountKey);
}
export { registerAccountCache };
