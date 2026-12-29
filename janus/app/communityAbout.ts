import type { Community } from "../core/model";
import { communityKey, type JanusId } from "../core/ids";
import { COMMUNITY_ABOUT_CACHE } from "./contentCaches";

/**
 * The full `Community` objects this phone already has, shared by the About
 * page (which refreshes them) and every tap on a community name (which opens
 * with one when it's here, instead of asking the network who the community is).
 */

/** A community's description, icon and counts change slowly. */
export const COMMUNITY_ABOUT_TTL_MS = 60 * 60 * 1000;

/** One copy per community, however its name was typed. */
export const communityAboutKey = (id: string): string =>
  `community:${communityKey(id)}`;

/** The stored copy, unless it's too old to vouch for. */
export function cachedCommunity(id: JanusId): Community | null {
  const hit = COMMUNITY_ABOUT_CACHE.read<Community>(
    communityAboutKey(id),
    Date.now(),
    COMMUNITY_ABOUT_TTL_MS,
  );
  return hit?.fresh ? hit.value : null;
}

/** Store a FULL community, as `getCommunity` returned it. */
export function rememberCommunity(c: Community): void {
  COMMUNITY_ABOUT_CACHE.write(communityAboutKey(c.id), c, Date.now());
}

const followKey = (id: string): string => `follow:${communityKey(id)}`;

/** `c` as it reads once you've followed or left it. */
export function withSubscription(c: Community, subscribed: boolean): Community {
  return { ...c, subscription: subscribed ? "subscribed" : "none" };
}

/**
 * Whether you follow `c`, for an object that may predate a tap on Follow: a
 * search result still says what it said when it was found. What you did here
 * is kept beside the stored copies (so it goes with them when the viewer
 * changes) and counts until the community has been looked up again.
 */
export function subscriptionOf(c: Community): Community["subscription"] {
  const now = Date.now();
  const read = <T>(key: string) => {
    const hit = COMMUNITY_ABOUT_CACHE.read<T>(key, now, COMMUNITY_ABOUT_TTL_MS);
    return hit?.fresh ? hit : null;
  };
  const did = read<boolean>(followKey(c.id));
  if (!did) return c.subscription;
  const stored = read<Community>(communityAboutKey(c.id));
  if (stored && stored.ageMs < did.ageMs) return stored.value.subscription;
  return did.value ? "subscribed" : "none";
}

/**
 * You followed or left it: the stored copy says so too, or the next tap on its
 * name would open with the old answer. Its age is kept.
 */
export function patchCachedSubscription(id: string, subscribed: boolean): void {
  const now = Date.now();
  COMMUNITY_ABOUT_CACHE.write(followKey(id), subscribed, now);
  const hit = COMMUNITY_ABOUT_CACHE.read<Community>(
    communityAboutKey(id),
    now,
    COMMUNITY_ABOUT_TTL_MS,
  );
  if (!hit) return;
  COMMUNITY_ABOUT_CACHE.write(
    communityAboutKey(id),
    withSubscription(hit.value, subscribed),
    now - hit.ageMs,
  );
}
