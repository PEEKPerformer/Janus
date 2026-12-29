import type { Community } from "../core/model";
import type { JanusId } from "../core/ids";
import { COMMUNITY_ABOUT_CACHE } from "./contentCaches";

/**
 * The full `Community` objects this phone already has, shared by the About
 * page (which refreshes them) and every tap on a community name (which opens
 * with one when it's here, instead of asking the network who the community is).
 */

/** A community's description, icon and counts change slowly. */
export const COMMUNITY_ABOUT_TTL_MS = 60 * 60 * 1000;

export const communityAboutKey = (id: string): string => `community:${id}`;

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
