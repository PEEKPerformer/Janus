import { useEffect, useMemo, useRef, useState } from "react";
import { useAdapters, type FeedScope } from "./AdapterContext";
import { interleaveN } from "./unifiedFeed";
import { originKeyOf } from "./drawerData";
import type { Community } from "../core/model";
import type { SourceAdapter } from "../core/adapter";

export interface CommunitySearchState {
  results: Community[];
  /** A search for the current query is in flight. */
  loading: boolean;
  /** Every source failed (nothing to show). */
  error?: string;
  /** The query is long enough to search (≥ 2 chars). */
  active: boolean;
}

/** Minimum query length before we hit the network. */
export const MIN_SEARCH_CHARS = 2;

/**
 * Pick which copy of a federated community to keep when several instances
 * return it: one fetched through a signed-in account (you can follow/post with
 * it) beats the copy from the community's own home instance (accurate counts),
 * which beats any other mirror.
 */
function copyRank(c: Community, signedIn: ReadonlySet<string>): number {
  if (c.source === "lemmy" && signedIn.has(c.instance)) return 2;
  if (c.source === "reddit") return 2;
  return originKeyOf(c) === c.instance ? 1 : 0;
}

/**
 * Merge per-source result lists round-robin (each source's relevance order is
 * preserved) and collapse federated duplicates by `dedupKey`.
 */
export function mergeSearchResults(
  lists: Community[][],
  signedInLemmy: ReadonlySet<string> = new Set(),
): Community[] {
  const out: Community[] = [];
  const at = new Map<string, number>();
  for (const c of interleaveN(lists)) {
    const k = c.dedupKey || c.id;
    const i = at.get(k);
    if (i === undefined) {
      at.set(k, out.length);
      out.push(c);
    } else if (copyRank(c, signedInLemmy) > copyRank(out[i], signedInLemmy)) {
      out[i] = c;
    }
  }
  return out;
}

/**
 * Debounced remote community search across Reddit AND every known Lemmy
 * instance (not just the focused one — D17), shared by the drawer's
 * "Everywhere" section and the community picker. `scope` narrows the sources
 * (the picker's local tabs); it never touches the global feed scope.
 *
 * Stale responses are dropped (request id), the previous results stay on
 * screen while a new query loads (no full-list spinner flash — D23), and a
 * failing instance just contributes nothing.
 */
export function useCommunitySearch(
  query: string,
  {
    scope = "all",
    enabled = true,
    limit = 15,
    debounceMs = 300,
  }: {
    scope?: FeedScope;
    enabled?: boolean;
    limit?: number;
    debounceMs?: number;
  } = {},
): CommunitySearchState {
  const { manager, accountVersion } = useAdapters();
  const q = query.trim();
  const active = enabled && q.length >= MIN_SEARCH_CHARS;
  const [results, setResults] = useState<Community[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const reqId = useRef(0);

  const sources = useMemo(() => {
    const list: SourceAdapter[] = [];
    if (scope !== "lemmy") list.push(manager.reddit());
    if (scope !== "reddit") list.push(...manager.lemmyAdapters());
    return list;
  }, [manager, scope, accountVersion]);

  useEffect(() => {
    const id = ++reqId.current;
    if (!active) {
      setResults([]);
      setLoading(false);
      setError(undefined);
      return;
    }
    setLoading(true);
    setError(undefined);
    const timer = setTimeout(async () => {
      const settled = await Promise.allSettled(
        sources.map((a) =>
          Promise.resolve().then(() => a.searchCommunities(q, { limit })),
        ),
      );
      if (id !== reqId.current) return;
      const lists = settled.map((r) =>
        r.status === "fulfilled" ? r.value.items : [],
      );
      const signedInLemmy = new Set(
        sources
          .filter((a) => a.source === "lemmy" && !a.account.isGuest)
          .map((a) => a.instance),
      );
      const merged = mergeSearchResults(lists, signedInLemmy);
      setResults(merged);
      setError(
        merged.length === 0 && settled.every((r) => r.status === "rejected")
          ? "Couldn't search communities. Check your connection."
          : undefined,
      );
      setLoading(false);
    }, debounceMs);
    return () => clearTimeout(timer);
  }, [q, active, sources, limit, debounceMs]);

  return { results, loading, error, active };
}
