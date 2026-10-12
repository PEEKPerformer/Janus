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
  /**
   * The (trimmed) query `results` answer. While a new query debounces or
   * loads, the previous query's results stay on screen — compare this to the
   * current query before acting on them (e.g. opening a lone result on Return).
   */
  resultsQuery?: string;
}

/** Minimum query length before we hit the network. */
export const MIN_SEARCH_CHARS = 2;

/** Each source gets this long to answer before it's aborted (counted as failed). */
export const SOURCE_TIMEOUT_MS = 6000;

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
 * Stale responses are dropped (request id) and in-flight ones aborted, the
 * previous results stay on screen until the new query's first source answers
 * (no full-list spinner flash — D23), results then grow as each source
 * answers, and a failing or slow (> {@link SOURCE_TIMEOUT_MS}) instance just
 * contributes nothing.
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
  const [resultsQuery, setResultsQuery] = useState<string>();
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
      setResultsQuery(undefined);
      setLoading(false);
      setError(undefined);
      return;
    }
    setLoading(true);
    setError(undefined);
    const controllers = sources.map(() => new AbortController());
    const signedInLemmy = new Set(
      sources
        .filter((a) => a.source === "lemmy" && !a.account.isGuest)
        .map((a) => a.instance),
    );
    const timer = setTimeout(() => {
      // Results land per source as each one answers (one slow or unreachable
      // Lemmy instance no longer holds back Reddit's), and every source gets
      // SOURCE_TIMEOUT_MS before it's aborted and counted as failed.
      const lists: Community[][] = sources.map(() => []);
      let pending = sources.length;
      let failed = 0;
      let shown = false;
      const settle = (i: number, items: Community[] | null) => {
        if (id !== reqId.current) return;
        pending--;
        if (items) lists[i] = items;
        else failed++;
        // Swap in the new query's results on its first answer (the previous
        // ones stay up until then), then grow as more sources answer.
        if (items?.length || (!shown && pending === 0)) {
          shown = true;
          setResults(mergeSearchResults(lists, signedInLemmy));
          setResultsQuery(q);
        }
        if (pending > 0) return;
        setError(
          failed === sources.length
            ? "Couldn't search communities. Check your connection."
            : undefined,
        );
        setLoading(false);
      };
      if (sources.length === 0) {
        setResults([]);
        setResultsQuery(q);
        setLoading(false);
        return;
      }
      sources.forEach((a, i) => {
        const ctl = controllers[i];
        const deadline = setTimeout(() => ctl.abort(), SOURCE_TIMEOUT_MS);
        const aborted = new Promise<never>((_, reject) =>
          ctl.signal.addEventListener("abort", () =>
            reject(new Error("aborted")),
          ),
        );
        Promise.race([
          Promise.resolve().then(() =>
            a.searchCommunities(q, { limit, signal: ctl.signal }),
          ),
          // An adapter that ignores the signal still can't stall the search.
          aborted,
        ])
          .then(
            (page) => settle(i, page.items),
            () => settle(i, null),
          )
          .finally(() => clearTimeout(deadline));
      });
    }, debounceMs);
    return () => {
      clearTimeout(timer);
      for (const c of controllers) c.abort();
    };
  }, [q, active, sources, limit, debounceMs]);

  return { results, loading, error, active, resultsQuery };
}
