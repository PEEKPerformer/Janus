import { loadFavorites, type FavoriteEntry } from "./communityAffinity";
import { federatedAddress } from "./federatedAddress";
import { buildPackScope, type PackScope } from "./packer";
import { COMMUNITY_CAP, type PackCommunity, type PackPrefs } from "./packPrefs";

/**
 * Which communities a pack visits: your manual picks, plus — with "Include my
 * frequent communities" on — your favorites, resolved FRESH at every pack
 * (manual, Continue, the one-tap flight plan, and auto-refresh), so the pack
 * follows what you actually read without you curating a list.
 *
 * Order (it is also the budget order — the packer packs communities in list
 * order and stops at the size budget, so later entries are the first to go):
 *  1. Manual picks, always, in the order you added them.
 *  2. Pinned communities (the drawer's PINNED — your explicit favorites), in
 *     pin order. Pins are the frequent TIER here: they're auto-included, count
 *     toward `frequentLimit`, and can be excluded like any auto entry.
 *  3. The drawer's FREQUENT ranking (frequency × recency decay), best first.
 *
 * Rules:
 *  - "Hide from Frequent" (and Remove from favorites) is honoured: hidden
 *    communities never come back here (communityAffinity.loadFavorites).
 *  - So is "Hide NSFW from Frequent" (and the global "Hide NSFW posts"):
 *    loadFavorites leaves NSFW communities out of the frequent tail, so they
 *    aren't auto-packed. Pins and manual picks are explicit and still pack.
 *  - Communities you switched off in Plane Mode (`excludedFrequent`) are
 *    skipped, and the next favorite takes the slot.
 *  - De-duplicated by community IDENTITY, not just JanusId: the same Lemmy
 *    community read through two instances has two ids but one federated
 *    address (federatedAddress.ts), so it packs once. A favorite that's
 *    already a manual pick doesn't use up an auto slot.
 *  - `frequentLimit` bounds the auto-added entries (pins + frequent);
 *    COMMUNITY_CAP bounds the whole list.
 */

export type PackCommunitySource = "manual" | "pinned" | "frequent";

export interface ResolvedPackCommunity extends PackCommunity {
  /** Why it's in the pack: picked by hand, or auto-included (pinned/frequent). */
  origin: PackCommunitySource;
}

type ResolvePrefs = Pick<
  PackPrefs,
  "communities" | "includeFrequent" | "frequentLimit" | "excludedFrequent"
>;

/** Federation-stable identity of a community (falls back to its JanusId). */
export function communityIdentity(c: { id: string; handle?: string }): string {
  return federatedAddress(c.id, c.handle, "community") ?? c.id;
}

/** How many favorites to load so exclusions and manual overlaps can't starve the limit. */
export function favoritePoolSize(prefs: ResolvePrefs): number {
  return Math.max(
    40,
    prefs.frequentLimit +
      prefs.excludedFrequent.length +
      prefs.communities.length,
  );
}

/** Pure resolution (see the module doc). `favorites` = loadFavorites output. */
export function resolvePackCommunities(
  prefs: ResolvePrefs,
  favorites: readonly FavoriteEntry[],
  cap: number = COMMUNITY_CAP,
): ResolvedPackCommunity[] {
  const out: ResolvedPackCommunity[] = [];
  const seen = new Set<string>();
  const add = (c: PackCommunity, origin: PackCommunitySource): boolean => {
    if (out.length >= cap) return false;
    const key = communityIdentity(c);
    if (seen.has(key)) return false;
    seen.add(key);
    out.push({ id: c.id, handle: c.handle, source: c.source, origin });
    return true;
  };

  for (const c of prefs.communities) add(c, "manual");
  if (!prefs.includeFrequent || prefs.frequentLimit <= 0) return out;

  const excludedIds = new Set(prefs.excludedFrequent);
  // An exclusion covers the community's cross-instance twins too.
  const excludedKeys = new Set(
    favorites.filter((f) => excludedIds.has(f.id)).map(communityIdentity),
  );
  const ordered = [
    ...favorites.filter((f) => f.pinned),
    ...favorites.filter((f) => !f.pinned),
  ];
  let auto = 0;
  for (const f of ordered) {
    if (auto >= prefs.frequentLimit || out.length >= cap) break;
    if (excludedIds.has(f.id) || excludedKeys.has(communityIdentity(f)))
      continue;
    if (add(f, f.pinned ? "pinned" : "frequent")) auto++;
  }
  return out;
}

/** Favorites the user switched off that would otherwise be eligible right now. */
export function excludedFavorites(
  prefs: ResolvePrefs,
  favorites: readonly FavoriteEntry[],
): FavoriteEntry[] {
  const excluded = new Set(prefs.excludedFrequent);
  return favorites.filter((f) => excluded.has(f.id));
}

/** Load favorites for {@link resolvePackCommunities}; never throws. */
export async function loadPackFavorites(
  prefs: ResolvePrefs,
  now: number = Date.now(),
): Promise<FavoriteEntry[]> {
  if (!prefs.includeFrequent) return [];
  try {
    return await loadFavorites(now, favoritePoolSize(prefs));
  } catch {
    return []; // favorites unreadable: manual picks still pack
  }
}

/** The resolved community list, read fresh from the favorites store. */
export async function loadPackCommunities(
  prefs: ResolvePrefs,
  now: number = Date.now(),
): Promise<ResolvedPackCommunity[]> {
  return resolvePackCommunities(prefs, await loadPackFavorites(prefs, now));
}

/**
 * The scope every real pack run uses (manual button, Continue, flight plan,
 * auto-refresh): buildPackScope over the freshly resolved community list.
 */
export async function resolvePackScope(
  prefs: PackPrefs,
  aiReady: boolean,
  now: number = Date.now(),
): Promise<PackScope> {
  return buildPackScope(prefs, aiReady, await loadPackCommunities(prefs, now));
}

/** Manual picks only, stripped back to the stored shape (for persisting a plan). */
export function manualPicks(
  list: readonly ResolvedPackCommunity[],
): PackCommunity[] {
  return list
    .filter((c) => c.origin === "manual")
    .map(({ id, handle, source }) => ({ id, handle, source }));
}
