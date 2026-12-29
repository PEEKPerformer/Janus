import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAdapters, type FeedScope } from "./AdapterContext";
import { interleaveN } from "./unifiedFeed";
import { originKeyOf } from "./drawerData";
import { sourceFailure, type SourceFailure } from "./feedFailures";
import type { Community } from "../core/model";
import type { SourceAdapter } from "../core/adapter";
import type { SourceKind } from "../core/ids";
import {
  ForbiddenError,
  NetworkError,
  NotAuthenticatedError,
} from "../core/errors";

export interface CommunitySearchState {
  results: Community[];
  /** A search for the current query is in flight. */
  loading: boolean;
  /** Every source that goes out to look failed (nothing to show). */
  error?: string;
  /** Every source that couldn't be searched, a guest's Reddit included. */
  failures: SourceFailure[];
  /** None of the sources could be searched, and nothing was found. */
  allFailed: boolean;
  retry: () => void;
  /**
   * The reader started scrolling these results: whatever arrives for this
   * query from here on goes below them, not in at its rank.
   */
  hold: () => void;
  /** The query is long enough to search (≥ 2 chars). */
  active: boolean;
  /**
   * The (trimmed) query `results` answer. While a new query debounces or
   * loads, the previous query's results stay on screen — compare this to the
   * current query before acting on them (e.g. opening a lone result on Return).
   */
  resultsQuery?: string;
}

const NO_FAILURES: SourceFailure[] = [];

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
  if (c.source !== "lemmy") return 2;
  return originKeyOf(c) === c.instance ? 1 : 0;
}

/**
 * Lowercased bare name: drops "r/", "/r/", "c/", "!" prefixes (which say
 * which network is meant) and "@host".
 */
function bareName(s: string): {
  name: string;
  host?: string;
  source?: SourceKind;
} {
  const raw = s.trim().toLowerCase();
  const prefix = /^\/?([rc])\/|^!/.exec(raw);
  const source = prefix ? (prefix[1] === "r" ? "reddit" : "lemmy") : undefined;
  const t = prefix ? raw.slice(prefix[0].length) : raw;
  const at = t.indexOf("@");
  return at >= 0
    ? { name: t.slice(0, at), host: t.slice(at + 1) || undefined, source }
    : { name: t, source };
}

/**
 * How well a community's name answers the query: 0 = exact name ("linux" for
 * "linux", "r/linux", "!linux" or "linux@lemmy.ml" from lemmy.ml), 1 = the name
 * starts with it, 2 = anything else the source thought relevant. A query that
 * names a host ("linux@lemmy.ml") or a network ("r/linux") only gives an exact
 * match to that home.
 */
export function nameMatchTier(
  c: Pick<Community, "source" | "instance" | "name" | "handle">,
  query: string,
): 0 | 1 | 2 {
  const q = bareName(query);
  if (!q.name) return 2;
  // Hacker News' lists go by "Ask HN": plain "ask" or "new" isn't one of them.
  const name = bareName(c.source === "hn" ? c.handle : c.name || c.handle).name;
  if (
    name === q.name &&
    (!q.host || originKeyOf(c) === q.host) &&
    (!q.source || c.source === q.source)
  )
    return 0;
  return name.startsWith(q.name) ? 1 : 2;
}

/** A positive member count, or -1 when unknown (mappers coerce missing → 0). */
function members(c: Community): number {
  const n = c.subscriberCount;
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : -1;
}

/**
 * Merge per-source result lists and collapse federated duplicates by
 * `dedupKey`, then rank: exact name match, then prefix match, then by member
 * count (largest first; unknown/zero counts after known ones). Ties keep the
 * round-robin order (each source's own relevance order, sources interleaved).
 *
 * Every key is a property of the community itself (or its fixed position in
 * its own source's list), so as later sources answer, their results slot in
 * at their rank rather than reshuffling what's already on screen.
 */
export function mergeSearchResults(
  lists: Community[][],
  signedInLemmy: ReadonlySet<string> = new Set(),
  query = "",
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
  const ranked = out.map((c, order) => ({
    c,
    order,
    tier: nameMatchTier(c, query),
    members: members(c),
  }));
  ranked.sort(
    (a, b) => a.tier - b.tier || b.members - a.members || a.order - b.order,
  );
  return ranked.map((r) => r.c);
}

/** `ranked`, with the rows already on screen left where they are. */
export function keepPlaces(
  onScreen: Community[],
  ranked: Community[],
): Community[] {
  const keyOf = (c: Community) => c.dedupKey || c.id;
  const left = new Map(ranked.map((c) => [keyOf(c), c]));
  const kept = onScreen.map((c) => {
    // A better copy of the same community may have come in since.
    const best = left.get(keyOf(c)) ?? c;
    left.delete(keyOf(c));
    return best;
  });
  return [...kept, ...left.values()];
}

/**
 * Reddit's anonymous web API refuses subreddit search (403) for some clients.
 * For a guest that's "Reddit search is unavailable", not a failed search: the
 * source is skipped quietly instead of counting toward the error state.
 */
export function isQuietlyUnavailable(a: SourceAdapter, e: unknown): boolean {
  return (
    a.source === "reddit" &&
    !!a.account.isGuest &&
    (e instanceof ForbiddenError || e instanceof NotAuthenticatedError)
  );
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
    hn = null,
  }: {
    scope?: FeedScope;
    enabled?: boolean;
    limit?: number;
    debounceMs?: number;
    /**
     * Find Hacker News sections too (pass `useHackerNews()`). Not for
     * picking somewhere to post.
     */
    hn?: SourceAdapter | null;
  } = {},
): CommunitySearchState {
  const { manager, accountVersion } = useAdapters();
  const q = query.trim();
  const active = enabled && q.length >= MIN_SEARCH_CHARS;
  const [results, setResults] = useState<Community[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [resultsQuery, setResultsQuery] = useState<string>();
  const [failures, setFailures] = useState<SourceFailure[]>(NO_FAILURES);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const reqId = useRef(0);
  const held = useRef(false);
  const hold = useCallback(() => {
    held.current = true;
  }, []);

  const sources = useMemo(() => {
    const list: SourceAdapter[] = [];
    if (scope !== "lemmy") list.push(manager.reddit());
    if (scope !== "reddit") list.push(...manager.lemmyAdapters());
    if (scope === "all" && hn) list.push(hn);
    return list;
  }, [manager, scope, accountVersion, hn]);
  // Hacker News names its few lists from memory, offline too: its answer says
  // nothing about whether the search got through.
  const asked = sources.filter((s) => s.source !== "hn").length;

  useEffect(() => {
    const id = ++reqId.current;
    if (!active) {
      setResults([]);
      setResultsQuery(undefined);
      setLoading(false);
      setError(undefined);
      setFailures(NO_FAILURES);
      return;
    }
    setLoading(true);
    setError(undefined);
    setFailures(NO_FAILURES);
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
      // Sources that can't search at all (guest Reddit): neither results nor
      // failures — "every source failed" is judged over the rest.
      let unavailable = 0;
      let shown = false;
      let onScreen: Community[] = [];
      const refused: SourceFailure[] = [];
      const settle = (i: number, items: Community[] | null, e?: unknown) => {
        if (id !== reqId.current) return;
        pending--;
        if (items) lists[i] = items;
        else {
          refused.push(sourceFailure(sources[i], e));
          if (isQuietlyUnavailable(sources[i], e)) unavailable++;
          else failed++;
        }
        // Swap in the new query's results on its first answer (the previous
        // ones stay up until then), then grow as more sources answer.
        if (items?.length || (!shown && pending === 0)) {
          const ranked = mergeSearchResults(lists, signedInLemmy, q);
          // A drag before now was over the previous query's results.
          if (!shown) held.current = false;
          shown = true;
          onScreen = held.current ? keepPlaces(onScreen, ranked) : ranked;
          setResults(onScreen);
          setResultsQuery(q);
        }
        if (pending > 0) return;
        if (refused.length > 0) setFailures(refused);
        setError(
          failed > 0 &&
            failed + unavailable === asked &&
            !lists.some((l) => l.length > 0)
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
            reject(new NetworkError("Took too long to answer")),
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
            (e: unknown) => settle(i, null, e),
          )
          .finally(() => clearTimeout(deadline));
      });
    }, debounceMs);
    return () => {
      clearTimeout(timer);
      for (const c of controllers) c.abort();
    };
  }, [q, active, sources, asked, limit, debounceMs, attempt]);

  return {
    results,
    loading,
    error,
    active,
    resultsQuery,
    failures,
    allFailed:
      failures.length > 0 && failures.length === asked && results.length === 0,
    retry,
    hold,
  };
}
