/**
 * The "reddit/lemmy harmony" logic behind the community drawer.
 *
 * The drawer lists the communities you follow ACROSS every account — Reddit and
 * each Lemmy instance — as ONE merged, alphabetised list rather than segregated
 * source tabs (which would re-create "two apps in one app"). Each row keeps its
 * origin via a badge, and an origin filter lets you narrow to one source/instance
 * on demand. Unified by default, separable when you ask.
 */
import type { Community } from "../core/model";
import type { SourceKind } from "../core/ids";
import { lemmyHome, lemmyLocalName } from "./federation";
import { federatedAddress } from "../app/federatedAddress";

/**
 * The origin a community is filtered/badged by: "reddit", "HN" or its HOME
 * Lemmy instance host.
 *
 * A federated Lemmy community is fetched through the account that subscribes to
 * it (e.g. your hexbear.net account), so `instance` is that account's host — NOT
 * where the community actually lives. Routing correctly uses `instance` (the
 * subscribing account can act on it), but for display the origin is the home,
 * which the handle carries: remote actors are "name@home" (Voyager's rule),
 * locals are a bare "name" (home == instance). Without this, every community a
 * hexbear account follows — including federated lemmy.world/lemmy.ml ones —
 * would badge as "hexbear.net".
 */
export function originKeyOf(c: {
  source: SourceKind;
  instance: string;
  handle: string;
}): string {
  if (c.source === "hn") return "HN";
  return c.source === "reddit" ? "reddit" : lemmyHome(c.handle, c.instance);
}

/**
 * A community's name for display NEXT TO its origin pill ({@link originKeyOf}):
 * the pill already says where it lives, so a Lemmy handle drops its "@home"
 * ("memes@lemmy.world" + [lemmy.world] → "memes" + [lemmy.world]). Reddit
 * keeps its "r/" handle. Without a pill, show the full handle instead.
 */
export function nameBesideOrigin(c: {
  source: SourceKind;
  handle: string;
}): string {
  return c.source === "lemmy" ? lemmyLocalName(c.handle) : c.handle;
}

export interface OriginChip {
  key: string; // "all" | "reddit" | "<lemmy instance>"
  label: string;
  count: number;
}

/**
 * Build the filter chips: "All" first, then Reddit, then each Lemmy instance
 * (alphabetical). Chips appear only for origins the user actually follows, so a
 * single-instance user doesn't see noise.
 */
export function buildOriginChips(communities: Community[]): OriginChip[] {
  const counts = new Map<string, number>();
  for (const c of communities) {
    const k = originKeyOf(c);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const rest = Array.from(counts.entries())
    .map(([key, count]) => ({
      key,
      label: key === "reddit" ? "Reddit" : key,
      count,
    }))
    .sort((a, b) => {
      if (a.key === "reddit") return -1;
      if (b.key === "reddit") return 1;
      return a.label.localeCompare(b.label);
    });
  return [{ key: "all", label: "All", count: communities.length }, ...rest];
}

export function filterByOrigin(
  communities: Community[],
  key: string,
): Community[] {
  if (key === "all") return communities;
  return communities.filter((c) => originKeyOf(c) === key);
}

/** Stable, case-insensitive sort by name so the merged list reads as one. */
export function sortCommunities(communities: Community[]): Community[] {
  return [...communities].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
  );
}

/** Dedupe by JanusId (defensive — the same id shouldn't arrive twice). */
export function dedupeCommunities(communities: Community[]): Community[] {
  const seen = new Set<string>();
  const out: Community[] = [];
  for (const c of communities) {
    if (seen.has(c.id)) continue;
    seen.add(c.id);
    out.push(c);
  }
  return out;
}

/** Case-insensitive match on a community's name or handle (the drawer filter). */
export function matchesQuery(
  c: { name: string; handle: string; title?: string },
  query: string,
): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return (
    c.name.toLowerCase().includes(q) ||
    c.handle.toLowerCase().includes(q) ||
    (!!c.title && c.title.toLowerCase().includes(q))
  );
}

/** The A–Z section a community sorts under: its first letter, or "#". */
export function letterOf(name: string): string {
  const ch = name
    .trim()
    .charAt(0)
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase();
  return ch >= "A" && ch <= "Z" ? ch : "#";
}

export interface LetterSection<T> {
  letter: string;
  items: T[];
}

/**
 * Bucket an (already sorted) list into A–Z sections for the drawer's letter
 * headers + scrubber. Order within a section is preserved; non-letters
 * (digits, emoji, symbols) collect under a trailing "#", the iOS Contacts rule.
 */
export function groupByLetter<T extends { name: string }>(
  items: T[],
): LetterSection<T>[] {
  const map = new Map<string, T[]>();
  for (const it of items) {
    const l = letterOf(it.name);
    const list = map.get(l);
    if (list) list.push(it);
    else map.set(l, [it]);
  }
  return Array.from(map.entries())
    .sort(([a], [b]) => {
      if (a === "#") return 1;
      if (b === "#") return -1;
      return a.localeCompare(b);
    })
    .map(([letter, list]) => ({ letter, items: list }));
}

/**
 * Cap the origin chips so a federated follower doesn't get a dozen: "All",
 * "Reddit", then the `max` busiest Lemmy origins (ties alphabetical). The rest
 * go to `overflow` (a "More…" chip). The currently-selected origin is always
 * kept visible so the active filter can't hide behind "More…".
 */
export function capOriginChips(
  chips: OriginChip[],
  selected: string,
  max = 4,
): { visible: OriginChip[]; overflow: OriginChip[] } {
  const fixed = chips.filter((c) => c.key === "all" || c.key === "reddit");
  const lemmy = chips
    .filter((c) => c.key !== "all" && c.key !== "reddit")
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  const top = lemmy.slice(0, max);
  let overflow = lemmy.slice(max);
  const sel = overflow.find((c) => c.key === selected);
  if (sel) {
    top.push(sel);
    overflow = overflow.filter((c) => c.key !== selected);
  }
  return { visible: [...fixed, ...top], overflow };
}

/** One account's `getSubscriptions` outcome, as fed to {@link mergeSubscriptionResults}. */
export interface SubscriptionFetch {
  source: SourceKind;
  instance: string;
  ok: boolean;
  value?: Community[];
}

/**
 * Merge per-account subscription fetches WITHOUT letting a failure wipe the
 * cache (D1): if every account failed this throws (so the SWR cache keeps its
 * last good list), and for each account that failed, its rows from `previous`
 * are carried over. `failed` names the accounts to offer a retry for.
 */
export function mergeSubscriptionResults(
  results: SubscriptionFetch[],
  previous: Community[] | undefined,
): {
  communities: Community[];
  failed: { source: SourceKind; instance: string }[];
} {
  if (results.length === 0) return { communities: [], failed: [] };
  const failed = results
    .filter((r) => !r.ok)
    .map((r) => ({ source: r.source, instance: r.instance }));
  if (failed.length === results.length) {
    throw new Error("Couldn't load your communities");
  }
  const fresh = results.flatMap((r) => (r.ok ? (r.value ?? []) : []));
  const kept = (previous ?? []).filter((c) =>
    failed.some((f) => f.source === c.source && f.instance === c.instance),
  );
  return { communities: dedupeCommunities([...fresh, ...kept]), failed };
}

/** How many "Your active communities" rows the drawer shows at most. */
export const ACTIVE_COMMUNITIES_LIMIT = 8;

/**
 * The drawer's "Your active communities" mini-section: subscriptions you
 * post, comment or vote in most (learned history, app/historyAffinity), best
 * first — skipping any already shown in Pinned/Frequent (by id or community
 * identity) and NSFW ones when Frequent hides NSFW. Matched by federated
 * identity, so a Lemmy community you post in via one instance lights up the
 * subscription fetched through another. Pure.
 */
export function pickActiveCommunities(
  subscriptions: readonly Community[],
  history: readonly { key: string; score: number }[],
  opts: {
    /** Ids already shown above (Pinned + Frequent). */
    shownIds: ReadonlySet<string>;
    /** Identities already shown above. */
    shownKeys: ReadonlySet<string>;
    excludeNsfw: boolean;
    limit?: number;
  },
): Community[] {
  if (history.length === 0) return [];
  const score = new Map(history.map((h) => [h.key, h.score]));
  const seen = new Set<string>();
  return subscriptions
    .map((c) => ({ c, key: communityKey(c) }))
    .filter(
      ({ c, key }) =>
        (score.get(key) ?? 0) > 0 &&
        !opts.shownIds.has(c.id) &&
        !opts.shownKeys.has(key) &&
        !(opts.excludeNsfw && c.isNSFW),
    )
    .sort((a, b) => (score.get(b.key) ?? 0) - (score.get(a.key) ?? 0))
    .filter(({ key }) => !seen.has(key) && !!seen.add(key))
    .slice(0, opts.limit ?? ACTIVE_COMMUNITIES_LIMIT)
    .map(({ c }) => c);
}

/** Federation-stable community identity (same rule as Frequent / Plane Mode). */
export function communityKey(c: { id: string; handle: string }): string {
  return federatedAddress(c.id, c.handle, "community") ?? c.id;
}
