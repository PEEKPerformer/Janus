/**
 * Small data-fetching hooks shared by the screens. Adapter-agnostic, so they
 * work identically for Reddit and Lemmy.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { Page, PageRequest, PageCursor } from "../core/pagination";
import type { SwrCache } from "../app/swrCache";
import { subscribePack, getPackState } from "../app/packLock";
import {
  initOffline,
  isOffline,
  subscribeOffline,
  reportConnectivityFailure,
  reportConnectivitySuccess,
} from "../app/offline";
import { JanusError } from "../core/errors";
import { track } from "../app/analytics";
import { seedCommunityIcons } from "../app/communityIcons";
import { hasSeenHint, subscribeHints } from "../app/hints";
import { isFeedConnectivityError, type SourceFailure } from "./feedFailures";

/** Feed a fetch outcome into the offline-inference signal. */
function reportOutcome(error?: unknown): void {
  if (error === undefined) reportConnectivitySuccess();
  else if (isFeedConnectivityError(error)) reportConnectivityFailure();
}

/**
 * The process-wide packing state (manual button OR background refresher), so a
 * screen reflects whichever started a pack. `getPackState` returns a stable ref
 * until the state actually changes, which is what useSyncExternalStore needs.
 */
export function usePackState() {
  return useSyncExternalStore(subscribePack, getPackState, getPackState);
}

/**
 * Whether one-time hint `id` was seen — live across every mounted screen, so a
 * tip dismissed (or taught) on a pushed Community screen is gone from the root
 * feed underneath too. Settings → "Reset tips" brings it back everywhere.
 */
export function useHintSeen(id: string): boolean {
  const get = useCallback(() => hasSeenHint(id), [id]);
  return useSyncExternalStore(subscribeHints, get, get);
}

/** App-wide connectivity. True only when the device is definitely offline. */
export function useOffline(): boolean {
  const [off, setOff] = useState(isOffline());
  useEffect(() => {
    initOffline();
    setOff(isOffline());
    return subscribeOffline(setOff);
  }, []);
  return off;
}

export interface AggregateSource<T> {
  /** Stable key (e.g. "reddit:www.reddit.com") for per-source cursor tracking. */
  key: string;
  fetch: (page: PageRequest) => Promise<Page<T>>;
}

export interface AsyncState<T> {
  data?: T;
  loading: boolean;
  error?: Error;
  reload: () => void;
}

/** One-shot async load with loading/error and a manual reload. */
export function useAsync<T>(
  fn: () => Promise<T>,
  deps: unknown[],
): AsyncState<T> {
  const [data, setData] = useState<T>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error>();
  const [nonce, setNonce] = useState(0);
  const reload = useCallback(() => setNonce((n) => n + 1), []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(undefined);
    fn()
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e : new Error(String(e)));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [...deps, nonce]);

  return { data, loading, error, reload };
}

export interface CachedAsyncState<T> extends AsyncState<T> {
  /** A background refetch is in flight (cached data is already shown). */
  revalidating: boolean;
  /** Showing cached data that's past its TTL (until the refetch lands). */
  stale: boolean;
  /**
   * Network loads settled (success or failure) since mount. 0 means what's
   * shown is only the disk cache — it may predate something you expect.
   */
  networkLoads: number;
}

/**
 * Stale-while-revalidate async load. Paints any disk-cached value INSTANTLY
 * (MMKV is synchronous, so the very first render already has data — no spinner
 * on a warm launch), then refetches in the background and writes through. Errors
 * never blow away cached data. Pass `cacheKey: null` to disable caching/fetching
 * (e.g. before the user is ready) — the hook then sits idle with no data.
 *
 * Built for slow-changing, list-shaped data (subscriptions, a community's about,
 * a profile). NOT for feeds.
 */
export interface CachedAsyncOptions {
  /**
   * When true, a cache hit that's still FRESH (within ttl) short-circuits the
   * network entirely — no refetch until it goes stale. This is the knob that
   * actually cuts request volume (re-opening a thread within the TTL costs
   * zero Reddit calls). A manual `reload()` always forces a refetch regardless.
   * Default false = classic stale-while-revalidate (always refetches on mount).
   */
  cacheFirst?: boolean;
}

export function useCachedAsync<T>(
  cache: SwrCache,
  cacheKey: string | null,
  ttlMs: number,
  fetcher: () => Promise<T>,
  deps: unknown[],
  opts: CachedAsyncOptions = {},
): CachedAsyncState<T> {
  // Read the cache once for the initial key, synchronously, so first paint has it.
  const initial = useMemo(
    () => (cacheKey ? cache.read<T>(cacheKey, Date.now(), ttlMs) : null),

    [],
  );
  const [data, setData] = useState<T | undefined>(initial?.value);
  const [loading, setLoading] = useState(!!cacheKey && !initial);
  const [stale, setStale] = useState(initial ? !initial.fresh : false);
  const [revalidating, setRevalidating] = useState(false);
  const [networkLoads, setNetworkLoads] = useState(0);
  const [error, setError] = useState<Error>();
  const [nonce, setNonce] = useState(0);
  // A manual reload forces the next fetch past the cache-first short-circuit.
  const forced = useRef(false);
  const reload = useCallback(() => {
    forced.current = true;
    setNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!cacheKey) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    // Surface any cached value for the (possibly new) key right away.
    const cached = cache.read<T>(cacheKey, Date.now(), ttlMs);
    if (cached) {
      setData(cached.value);
      setLoading(false);
      setStale(!cached.fresh);
    } else {
      setLoading(true);
      setStale(false);
    }
    const wasForced = forced.current;
    forced.current = false;
    // Offline with anything cached — fresh OR stale — serve it and skip the
    // doomed fetch: a packed thread opens in airplane mode with no error. A
    // manual reload still tries the network (connectivity signals can lie).
    if (isOffline() && cached && !wasForced) {
      setRevalidating(false);
      return;
    }
    // Cache-first: a fresh hit means we skip the network — Reddit stays happy.
    if (opts.cacheFirst && cached?.fresh && !wasForced) {
      setRevalidating(false);
      return;
    }
    setRevalidating(true);
    setError(undefined);
    fetcher()
      .then((res) => {
        reportOutcome();
        if (cancelled) return;
        setData(res);
        setStale(false);
        cache.write(cacheKey, res, Date.now());
      })
      .catch((e) => {
        reportOutcome(e);
        if (!cancelled) {
          setError(e instanceof Error ? e : new Error(String(e)));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
          setRevalidating(false);
          setNetworkLoads((n) => n + 1);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [...deps, nonce, cacheKey]);

  return { data, loading, error, reload, revalidating, stale, networkLoads };
}

export interface FeedState<T> {
  items: T[];
  loading: boolean; // first page only
  refreshing: boolean;
  loadingMore: boolean;
  error?: Error; // first-page error (drives the empty/error state)
  loadMoreError?: Error; // pagination error (drives a retry footer, never latches)
  atEnd: boolean;
  /**
   * Sources of an aggregate feed that failed while the page still rendered
   * (see unifiedFeed's `partialFailures`). Replaced on (re)load, accumulated
   * across load-more pages. Always [] for single-source fetchers.
   */
  partialFailures: SourceFailure[];
  refresh: () => void;
  loadMore: () => void;
}

/**
 * Cursor-paginated feed with first-load / pull-to-refresh / append-on-scroll.
 *
 * Correctness guards:
 *  - a GENERATION counter: when `deps` change (e.g. the user switches source)
 *    or on refresh, in-flight responses from the old generation are discarded,
 *    so a slow request can never paint the previous source's posts under the
 *    new tab.
 *  - first-page error and pagination error are SEPARATE: a single transient
 *    load-more failure surfaces as `loadMoreError` (retryable) and does not
 *    permanently dead-end infinite scroll.
 */
export function useFeed<T>(
  fetchPage: (page: PageRequest) => Promise<Page<T>>,
  deps: unknown[],
  /** When set, page loads emit a `feed_page` analytics event under this label. */
  analyticsSurface?: string,
): FeedState<T> {
  const [items, setItems] = useState<T[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<Error>();
  const [loadMoreError, setLoadMoreError] = useState<Error>();
  const [atEnd, setAtEnd] = useState(false);
  const [partialFailures, setPartialFailures] =
    useState<SourceFailure[]>(NO_FAILURES);

  const cursorRef = useRef<PageCursor | undefined>(undefined);
  const inFlight = useRef(false);
  const atEndRef = useRef(false);
  const genRef = useRef(0);
  const fetchRef = useRef(fetchPage);
  fetchRef.current = fetchPage;
  const surfaceRef = useRef(analyticsSurface);
  surfaceRef.current = analyticsSurface;

  const run = useCallback(async (mode: "initial" | "refresh" | "more") => {
    if (mode === "more" && (inFlight.current || atEndRef.current)) return;
    const gen = genRef.current;
    const startedAt = Date.now();
    const report = (count: number, error?: unknown) => {
      if (!surfaceRef.current) return;
      track("feed_page", {
        surface: surfaceRef.current,
        mode,
        ok: error === undefined,
        error_code: error instanceof JanusError ? error.code : undefined,
        duration_ms: Date.now() - startedAt,
        count,
      });
    };
    inFlight.current = true;
    if (mode === "initial") setLoading(true);
    if (mode === "refresh") setRefreshing(true);
    if (mode === "more") {
      setLoadingMore(true);
      setLoadMoreError(undefined);
    } else {
      setError(undefined);
    }
    try {
      const cursor = mode === "more" ? cursorRef.current : undefined;
      const page = await fetchRef.current({ cursor, limit: 25 });
      reportOutcome();
      report(page.items.length);
      // Every loaded page feeds the shared community-icon cache (posts carry
      // icons; profile comment rows and archive history often don't).
      seedCommunityIcons(page.items);
      if (gen !== genRef.current) return; // stale generation — discard
      cursorRef.current = page.nextCursor;
      atEndRef.current = page.nextCursor === undefined;
      setAtEnd(atEndRef.current);
      setItems((prev) =>
        mode === "more" ? [...prev, ...page.items] : page.items,
      );
      const { partialFailures: failed, okKeys } = page as Page<T> & {
        partialFailures?: SourceFailure[];
        okKeys?: string[];
      };
      setPartialFailures((prev) => {
        if (mode !== "more") return failed?.length ? failed : NO_FAILURES;
        // Load-more: a source that failed earlier but succeeded on this page
        // has recovered — drop it; a re-failure replaces its old entry.
        const kept = prev.filter(
          (p) =>
            !okKeys?.includes(p.key) && !failed?.some((f) => f.key === p.key),
        );
        const merged = failed?.length ? [...kept, ...failed] : kept;
        if (merged.length === 0) return NO_FAILURES;
        return merged.length === prev.length &&
          merged.every((f, i) => f === prev[i])
          ? prev
          : merged;
      });
    } catch (e) {
      reportOutcome(e);
      report(0, e);
      if (gen !== genRef.current) return;
      const err = e instanceof Error ? e : new Error(String(e));
      if (mode === "more") setLoadMoreError(err);
      else setError(err);
    } finally {
      if (gen === genRef.current) {
        inFlight.current = false;
        setLoading(false);
        setRefreshing(false);
        setLoadingMore(false);
      }
    }
  }, []);

  const resetAndLoad = useCallback(
    (mode: "initial" | "refresh") => {
      genRef.current++;
      inFlight.current = false;
      cursorRef.current = undefined;
      atEndRef.current = false;
      setAtEnd(false);
      if (mode === "initial") {
        setItems([]);
        setError(undefined);
        setLoadMoreError(undefined);
        setPartialFailures(NO_FAILURES);
      }
      run(mode);
    },
    [run],
  );

  useEffect(() => {
    resetAndLoad("initial");
  }, deps);

  const refresh = useCallback(() => resetAndLoad("refresh"), [resetAndLoad]);
  const loadMore = useCallback(() => run("more"), [run]);

  return {
    items,
    loading,
    refreshing,
    loadingMore,
    error,
    loadMoreError,
    atEnd,
    partialFailures,
    refresh,
    loadMore,
  };
}

const NO_FAILURES: SourceFailure[] = [];

/**
 * Fans a feed across SEVERAL sources (e.g. Reddit + each signed-in Lemmy
 * instance for the unified inbox) and merges them into one time-sorted stream.
 *
 *  - Each source paginates independently; a per-source cursor is tracked, and a
 *    source drops out of `loadMore` once it returns `nextCursor === undefined`.
 *  - The merged list is re-sorted by `sortDesc` (newest first) and de-duped by
 *    `keyOf` on every change, so cross-source interleaving stays correct across
 *    page boundaries.
 *  - First-page error only latches when EVERY source failed; a single source
 *    failing still shows the others (best-effort, like the search screen).
 */
export function useAggregateFeed<T>(
  sources: AggregateSource<T>[],
  keyOf: (item: T) => string,
  sortDesc: (item: T) => number,
  deps: unknown[],
): FeedState<T> {
  const [items, setItems] = useState<T[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<Error>();
  const [loadMoreError, setLoadMoreError] = useState<Error>();
  const [atEnd, setAtEnd] = useState(false);

  // Per-source cursor; a key absent from the map means "not yet at end".
  const cursors = useRef<Map<string, PageCursor | undefined>>(new Map());
  const done = useRef<Set<string>>(new Set());
  const merged = useRef<Map<string, T>>(new Map());
  const inFlight = useRef(false);
  const genRef = useRef(0);
  const sourcesRef = useRef(sources);
  sourcesRef.current = sources;

  const recompute = useCallback(() => {
    const list = [...merged.current.values()].sort(
      (a, b) => sortDesc(b) - sortDesc(a),
    );
    setItems(list);
  }, []);

  const run = useCallback(
    async (mode: "initial" | "refresh" | "more") => {
      if (mode === "more" && (inFlight.current || atEnd)) return;
      const gen = genRef.current;
      inFlight.current = true;
      if (mode === "initial") setLoading(true);
      if (mode === "refresh") setRefreshing(true);
      if (mode === "more") {
        setLoadingMore(true);
        setLoadMoreError(undefined);
      } else {
        setError(undefined);
      }

      const active = sourcesRef.current.filter((s) => !done.current.has(s.key));
      const settled = await Promise.allSettled(
        active.map((s) =>
          s
            .fetch({ cursor: cursors.current.get(s.key), limit: 25 })
            .then((page) => ({ key: s.key, page })),
        ),
      );
      if (gen !== genRef.current) return;

      let anyOk = false;
      let firstErr: Error | undefined;
      for (const r of settled) {
        if (r.status === "fulfilled") {
          anyOk = true;
          const { key, page } = r.value;
          for (const item of page.items) merged.current.set(keyOf(item), item);
          cursors.current.set(key, page.nextCursor);
          if (page.nextCursor === undefined) done.current.add(key);
        } else if (!firstErr) {
          firstErr =
            r.reason instanceof Error ? r.reason : new Error(String(r.reason));
        }
      }
      // Offline inference: any source answering proves connectivity.
      if (anyOk) reportOutcome();
      else if (firstErr) reportOutcome(firstErr);

      recompute();
      const allDone =
        sourcesRef.current.length > 0 &&
        sourcesRef.current.every((s) => done.current.has(s.key));
      setAtEnd(allDone);
      if (mode === "more") {
        if (!anyOk && firstErr) setLoadMoreError(firstErr);
      } else if (!anyOk && firstErr) {
        setError(firstErr);
      }
      inFlight.current = false;
      setLoading(false);
      setRefreshing(false);
      setLoadingMore(false);
    },
    [atEnd, keyOf, recompute],
  );

  const resetAndLoad = useCallback(
    (mode: "initial" | "refresh") => {
      genRef.current++;
      inFlight.current = false;
      cursors.current = new Map();
      done.current = new Set();
      merged.current = new Map();
      setAtEnd(false);
      if (mode === "initial") {
        setItems([]);
        setError(undefined);
        setLoadMoreError(undefined);
      }
      run(mode);
    },
    [run],
  );

  useEffect(() => {
    resetAndLoad("initial");
  }, deps);

  const refresh = useCallback(() => resetAndLoad("refresh"), [resetAndLoad]);
  const loadMore = useCallback(() => run("more"), [run]);

  return {
    items,
    loading,
    refreshing,
    loadingMore,
    error,
    loadMoreError,
    atEnd,
    partialFailures: NO_FAILURES,
    refresh,
    loadMore,
  };
}
