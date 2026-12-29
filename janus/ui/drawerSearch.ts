import type { Community } from "../core/model";
import type { FavoriteEntry } from "../app/communityAffinity";
import type { CommunityRowData } from "./components/CommunityRow";
import { matchesQuery } from "./drawerData";
import { nameMatchTier } from "./useCommunitySearch";

/**
 * The drawer's jump field, over what's already on the phone: which of your
 * communities answer the text, best first, and which one Return opens.
 */

export interface LocalMatch {
  row: CommunityRowData;
  /** The subscription, when you follow it. */
  full?: Community;
  /** The pin or Frequent entry, when you don't. */
  fav?: FavoriteEntry;
  /** 0 = that exact name, 1 = starts with it, 2 = contains it (or its title). */
  tier: 0 | 1 | 2;
}

/**
 * Subscriptions and favorites matching `q`, one row per community: the exact
 * name first, then names that start with it, then the rest, A–Z within each.
 */
export function localMatches(
  subscriptions: readonly Community[],
  favorites: readonly FavoriteEntry[],
  q: string,
): LocalMatch[] {
  // "!linux" and "/r/linux" are ways to write a name, not part of it.
  const text = q.replace(/^[!/]/, "");
  const seen = new Set<string>();
  const out: LocalMatch[] = [];
  const add = (row: CommunityRowData, from: Partial<LocalMatch>) => {
    if (seen.has(row.id)) return;
    const tier = nameMatchTier(row, q);
    // An exact "linux@lemmy.ml" is a local community's bare handle.
    if (tier !== 0 && !matchesQuery(row, text)) return;
    seen.add(row.id);
    out.push({ row, tier, ...from });
  };
  for (const s of subscriptions) add(s, { full: s });
  for (const f of favorites) add(f, { fav: f });
  return out.sort(
    (a, b) =>
      a.tier - b.tier ||
      a.row.name.localeCompare(b.row.name, undefined, { sensitivity: "base" }),
  );
}

/**
 * The one match Return should open, or null when that would be a guess: the
 * only match there is, else the only one with the best name (`worst` = how
 * loose that may be). r/linux and linux@lemmy.ml both answer "linux" exactly,
 * so that stays a choice.
 */
export function returnTarget<T extends { tier: 0 | 1 | 2 }>(
  matches: readonly T[],
  worst: 0 | 1 = 1,
): T | null {
  if (matches.length <= 1) return matches[0] ?? null;
  const best = Math.min(...matches.map((m) => m.tier));
  const top = matches.filter((m) => m.tier === best);
  return best <= worst && top.length === 1 ? top[0] : null;
}
