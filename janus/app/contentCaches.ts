import { createSwrCache, type ListableSwrCache } from "./swrCache";
import { registerAccountCache, sweepAccountCaches } from "./accountCaches";
import { FEED_CACHE } from "./feedCache";
import { INBOX_CACHE, PROFILE_CACHE } from "./userCaches";
import { removeAccountHistory } from "./historyAffinity";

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
export const SUBSCRIPTIONS_CACHE: ListableSwrCache = createSwrCache(
  "janus.subscriptions.v1",
);
export const SUBSCRIPTIONS_TTL_MS = 300_000;

export function subscriptionsCacheKey(accountIds: string[]): string {
  return accountIds.slice().sort().join("|");
}

/**
 * A community's About (`Community`, incl. the viewer's `subscribed` flag),
 * per community. Fetched as whoever was signed in, so it's dropped with an
 * account (see {@link invalidateAccountCaches}).
 */
export const COMMUNITY_ABOUT_CACHE: ListableSwrCache =
  createSwrCache("janus.community.v1");

/**
 * Comment pages the account sweep must keep (the Plane Mode pack's — it
 * registers this on load, offlinePack → contentCaches, so no import cycle).
 */
let commentPageKeeper: () => (key: string) => boolean = () => () => false;
export function setCommentPageKeeper(
  makeKeep: () => (key: string) => boolean,
): void {
  commentPageKeeper = makeKeep;
}

/**
 * Forget everything cached under an account — feed first pages, profiles
 * (incl. your Saved tab), the inbox and its unread count, plus any store
 * registered via {@link registerAccountCache}. Called when an account logs
 * out or is dropped, so nobody (another account, a guest) is ever painted the
 * old account's data. `accountKey` is the AccountRef id.
 *
 * The stores that aren't keyed by account go too: comment pages carry the
 * viewer's votes and saves (a guest was shown the old account's), community
 * About pages its subscribed flag, and the subscriptions cache is keyed by
 * account set. Comment pages of packed threads are kept — the pack is the
 * user's explicit offline copy (its next refresh re-fetches them).
 */
export function invalidateAccountCaches(accountKey: string): void {
  // Naming the stores guarantees they exist (and so are registered) —
  // including the learned post/vote history (historyAffinity).
  void [FEED_CACHE, PROFILE_CACHE, INBOX_CACHE, removeAccountHistory];
  sweepAccountCaches(accountKey);
  const id = accountKey.toLowerCase();
  SUBSCRIPTIONS_CACHE.removeWhere((k) =>
    k.toLowerCase().split("|").includes(id),
  );
  invalidateViewerCaches();
}

/**
 * Drop the stores that AREN'T keyed by account but carry the viewer's state:
 * comment pages (votes, saves) and community About pages (the subscribed
 * flag). Run when the viewer changes without anyone being forgotten — a
 * Reddit account switch — so the incoming account is never painted the
 * outgoing one's votes. The account-keyed caches stay: switching back paints
 * that account's own feeds instantly. Packed comment pages are kept.
 */
export function invalidateViewerCaches(): void {
  const keep = commentPageKeeper();
  COMMENTS_CACHE.removeWhere((k) => !keep(k));
  COMMUNITY_ABOUT_CACHE.removeWhere(() => true);
}
export { registerAccountCache };
