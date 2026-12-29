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
import { GatedContentError, JanusError } from "../core/errors";
import type { SourceKind } from "../core/ids";
import { runAtPriority, type RequestPriority } from "../core/requestBudget";
import { track, trackError } from "../app/analytics";
import { foregroundElapsed, foregroundMark } from "../app/foregroundClock";
import { seedCommunityIcons } from "../app/communityIcons";
import { hasSeenHint, subscribeHints } from "../app/hints";
import {
  AggregateFeedError,
  isFeedConnectivityError,
  rateLimitInfo,
  type SourceFailure,
} from "./feedFailures";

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
  /** Whose source this is, so a failure can be named (`partialFailures`). */
  origin?: { source: SourceKind; instance: string };
  /**
   * One page, at `priority` in the request budget. Pass it on with atPriority:
   * a Reddit inbox read looks up its session before it sends anything, and
   * runAtPriority's hint is gone by then.
   */
  fetch: (page: PageRequest, priority: RequestPriority) => Promise<Page<T>>;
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
 * a profile). Feeds use `useFeed`'s page-1 `cache` option instead.
 */
export interface CachedAsyncOptions<T = unknown> {
  /**
   * When true, a cache hit that's still FRESH (within ttl) short-circuits the
   * network entirely — no refetch until it goes stale. This is the knob that
   * actually cuts request volume (re-opening a thread within the TTL costs
   * zero Reddit calls). A manual `reload()` always forces a refetch regardless.
   * Default false = classic stale-while-revalidate (always refetches on mount).
   */
  cacheFirst?: boolean;
  /**
   * Softer than `cacheFirst`: a cached value younger than this is used as is
   * (no background refetch); older but within the TTL still revalidates.
   * For data that should stay current but not cost a request on every mount
   * (subscriptions, a profile you just looked at). Default 0.
   */
  revalidateAfterMs?: number;
  /**
   * What to keep when the fetch fails: it's shown and cached as fresh, so the
   * next try waits out the TTL as after any load, and the failure says
   * nothing about the connection. For a small check that every screen makes
   * (the bell's count): one dead server would otherwise be asked again on
   * each screen, and two of those failures take the whole app offline.
   */
  fallback?: () => T;
}

export function useCachedAsync<T>(
  cache: SwrCache,
  cacheKey: string | null,
  ttlMs: number,
  fetcher: () => Promise<T>,
  deps: unknown[],
  opts: CachedAsyncOptions<T> = {},
): CachedAsyncState<T> {
  // Read the cache once for the initial key, synchronously, so first paint has it.
  const initial = useMemo(
    () => (cacheKey ? cache.read<T>(cacheKey, Date.now(), ttlMs) : null),

    [],
  );
  const boot = useRef<{ key: string | null; hit: typeof initial } | null>({
    key: cacheKey,
    hit: initial,
  });
  // The value is tagged with the key it belongs to: on a key change (another
  // account set's bell count, another user's profile) the previous key's
  // value must never show — not even for the render before the effect runs.
  const [shown, setShown] = useState<{
    key: string | null;
    value: T | undefined;
  }>(() => ({ key: cacheKey, value: initial?.value }));
  const setData = (value: T | undefined, key: string | null) =>
    setShown({ key, value });
  // A new key's cached value, read synchronously so it paints this render.
  const keyHit = useMemo(
    () =>
      cacheKey && shown.key !== cacheKey
        ? cache.read<T>(cacheKey, Date.now(), ttlMs)
        : null,
    [cacheKey, shown.key],
  );
  const data = shown.key === cacheKey ? shown.value : keyHit?.value;
  const [loadingState, setLoading] = useState(!!cacheKey && !initial);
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
    // Surface any cached value for the (possibly new) key right away. What
    // this very mount already read and painted is reused: reading it again
    // would parse the whole value twice, and hand every row an equal but new
    // object to draw again, just as the screen slides in.
    const first = boot.current;
    boot.current = null;
    const cached =
      first?.key === cacheKey
        ? first.hit
        : cache.read<T>(cacheKey, Date.now(), ttlMs);
    if (cached) {
      if (cached !== first?.hit) setData(cached.value, cacheKey);
      setLoading(false);
      setStale(!cached.fresh);
    } else {
      setShown((cur) =>
        cur.key === cacheKey ? cur : { key: cacheKey, value: undefined },
      );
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
    // Fetched moments ago (another mount, a quick back-and-forth): reuse it.
    if (
      cached &&
      !wasForced &&
      cached.ageMs >= 0 &&
      cached.ageMs < (opts.revalidateAfterMs ?? 0)
    ) {
      setRevalidating(false);
      return;
    }
    setRevalidating(true);
    setError(undefined);
    // Behind cached data it's a revalidation: the `visible` request tier.
    // (Only requests issued synchronously are tagged — see runAtPriority.)
    (cached && !wasForced ? runAtPriority("visible", fetcher) : fetcher())
      .then((res) => {
        reportOutcome();
        if (cancelled) return;
        setData(res, cacheKey);
        setStale(false);
        cache.write(cacheKey, res, Date.now());
      })
      .catch((e) => {
        if (opts.fallback) {
          if (cancelled) return;
          const kept = opts.fallback();
          setData(kept, cacheKey);
          setStale(false);
          cache.write(cacheKey, kept, Date.now());
          return;
        }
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

  // Until the effect settles a new key, it's loading unless its cache hit.
  const loading = shown.key === cacheKey ? loadingState : !!cacheKey && !keyHit;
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
  /**
   * A refresh failed while posts stay on screen (they're the earlier ones).
   * Cleared when the next refresh starts. An empty list gets `error` instead.
   */
  refreshError?: Error;
  /**
   * The runaway guard stopped a back-to-back run of automatic page loads
   * (see {@link MAX_AUTO_CHAIN}); more pages exist. {@link loadMoreNow}
   * carries on.
   */
  morePaused?: boolean;
  /** `loadMore` because the reader asked: starts a fresh automatic run. */
  loadMoreNow?: () => void;
  /**
   * The reader came back to this feed (the app returned to the foreground, a
   * post on top was closed). If its latest page 1 is older than the cache's
   * `catchUpAfterMs`, refetch it behind the list; an error screen tries
   * again. Costs nothing otherwise, nothing without `cache`, and nothing for
   * a minute (or the rate limit's wait) after page 1 failed.
   */
  catchUp?: () => void;
  /**
   * `refresh` without the spinner: the list stays put, and `canSwap` decides
   * whether the fresh page replaces it or waits behind {@link applyPending}.
   * Resolves (never rejects) with how it went, since nothing on screen may
   * show it.
   */
  refreshQuietly?: () => Promise<QuietRefreshResult>;
  /** Showing the disk-cached page 1 (not yet replaced by a fresh fetch). */
  fromCache?: boolean;
  /** A background refetch of page 1 is in flight over the cached page. */
  revalidating?: boolean;
  /**
   * Fresh page 1 landed while the user was reading the cached one, and was
   * HELD rather than reflowing the list under them: this many of its rows
   * aren't in the list. 0 = nothing held. {@link applyPending} swaps it in.
   */
  pendingCount?: number;
  /** Swap the held fresh page in (the list should jump to the top). */
  applyPending?: () => void;
  /**
   * Bumps whenever the list's content is replaced wholesale while it stays on
   * screen (another feed painted from cache, a held page applied) — key the
   * list on it so it remounts at the top instead of keeping the old offset.
   */
  listGen?: number;
  /**
   * Bumps whenever `items` starts over from a page 1, including the refresh
   * or silent swap `listGen` leaves alone. Pages appended don't count.
   */
  firstPageGen?: number;
}

/**
 * How a {@link FeedState.refreshQuietly} went:
 * - "new": posts that weren't there are in the list, or held behind the pill;
 * - "same": nothing new;
 * - "partial": nothing new, but not every source answered;
 * - "failed": `refreshError` says why;
 * - "superseded": another load of page 1 has it now (a pull-to-refresh, or a
 *   different feed).
 */
export type QuietRefreshResult =
  | "new"
  | "same"
  | "partial"
  | "failed"
  | "superseded";

/**
 * Optional page-1 disk cache for {@link useFeed} (stale-while-revalidate).
 *
 * - FRESH hit (≤ `freshMs`): page 1 paints on the very first render (no
 *   skeleton), the cursor continues from it, and page 1 is refetched in the
 *   background.
 * - STALE hit: not painted (unless `paintStale`) — the skeleton shows — but if
 *   the fetch fails, the stale page beats an error screen.
 * - When the fresh page lands over a painted cache: if `canSwap()` says the
 *   user isn't engaged (default: always), it replaces the list; otherwise it's
 *   held (`pendingCount`/`applyPending`) so nothing moves under the reader.
 * - Every successful page-1 fetch writes through. `key: null` disables it.
 * - A list left on screen goes stale too: `catchUp()` applies the same rules
 *   to it when the reader returns after `catchUpAfterMs`.
 */
export interface FeedPageCacheOptions<T> {
  cache: SwrCache;
  key: string | null;
  freshMs: number;
  /** Paint past-TTL entries instantly too (profiles; not feeds). */
  paintStale?: boolean;
  /** Item identity, for "new posts" counting and load-more de-duplication. */
  keyOf: (item: T) => string;
  /**
   * Would the list show this item? Fresh posts the reader's filters hide
   * aren't counted as new. Default: yes.
   */
  wouldShow?: (item: T) => boolean;
  /**
   * What the list draws as one row: "new posts" counts these, so another copy
   * of something already listed isn't new. Default: `keyOf`.
   */
  rowKeyOf?: (item: T) => string;
  /**
   * May fresh data replace the painted cache right now? Default: yes —
   * unless the reader has already loaded more pages past the cached one
   * (swapping would cut the list back to page 1 under them).
   */
  canSwap?: () => boolean;
  /**
   * A painted page younger than this is NOT revalidated: re-entering a feed
   * (popping back to it, re-opening a community) within a few minutes costs
   * no request. Default 0 = always revalidate.
   */
  revalidateAfterMs?: number;
  /** How old page 1 must be for `catchUp` to refetch it. Default `freshMs`. */
  catchUpAfterMs?: number;
}

interface CachedPage<T> {
  items: T[];
  nextCursor?: PageCursor;
}

/**
 * `items` without a second copy of any of them, nor of what's in `have`. One
 * page can repeat a post: Hacker News lists overlap, so a custom feed of two
 * of them has a story once from each. A list keyed by id leaves holes where
 * two rows share one.
 */
function withoutRepeats<T>(
  items: T[],
  keyOf: ((item: T) => string) | undefined,
  have: readonly T[] = [],
): T[] {
  if (!keyOf) return items;
  const seen = new Set(have.map(keyOf));
  return items.filter((i) => {
    const key = keyOf(i);
    return !seen.has(key) && seen.add(key);
  });
}

function readCachedPage<T>(
  opts: FeedPageCacheOptions<T> | undefined,
): { page: CachedPage<T>; paint: boolean; ageMs: number } | null {
  if (!opts?.key) return null;
  const hit = opts.cache.read<CachedPage<T>>(
    opts.key,
    Date.now(),
    opts.freshMs,
  );
  if (!hit || !Array.isArray(hit.value?.items) || hit.value.items.length === 0)
    return null;
  return {
    page: hit.value,
    paint: hit.fresh || !!opts.paintStale,
    ageMs: hit.ageMs,
  };
}

/**
 * Runaway auto-pagination guard. A load-more that starts within
 * {@link AUTO_CHAIN_GAP_MS} of the previous one finishing wasn't asked for by
 * a reader (25 posts can't be read that fast) — it's a list re-firing
 * onEndReached because a page added little (a sparse-media gallery or Reel,
 * heavy filters). The 2026-10-14 Reddit 429s followed ~35 such pages in
 * ~35 s. After {@link MAX_AUTO_CHAIN} back-to-back loads the chain stops until
 * the user scrolls again (the next onEndReached after a pause) or asks for
 * more (`loadMoreNow`): a list too short to scroll never re-fires on its own.
 */
export const AUTO_CHAIN_GAP_MS = 1000;
export const MAX_AUTO_CHAIN = 3;

/** `catchUp` leaves a feed alone for at least this long after page 1 failed. */
export const CATCH_UP_RETRY_MS = 60_000;

/** What to persist as page 1: the page's own cache cursor when it has one
 * (aggregate feeds: a failed source is cached as "retry", not exhausted). */
function cacheablePage<T>(page: Page<T>): CachedPage<T> {
  const c = (page as Page<T> & { cacheCursor?: PageCursor }).cacheCursor;
  return { items: page.items, nextCursor: c ?? page.nextCursor };
}

function failuresOf<T>(page: Page<T>): {
  failed?: SourceFailure[];
  okKeys?: string[];
} {
  const p = page as Page<T> & {
    partialFailures?: SourceFailure[];
    okKeys?: string[];
  };
  return { failed: p.partialFailures, okKeys: p.okKeys };
}

/**
 * Analytics shape of a page load — which networks it touched (from the items'
 * and failures' `source`, never ids or names) and how many sources failed.
 */
export function feedPageShape<T>(
  page: Page<T> | null,
  error?: unknown,
): { source?: SourceKind | "mixed"; failed: number } {
  const failures =
    error instanceof AggregateFeedError
      ? error.failures
      : page
        ? (failuresOf(page).failed ?? [])
        : [];
  const kinds = new Set<SourceKind>();
  for (const f of failures) kinds.add(f.source);
  for (const item of page?.items ?? []) {
    const src = (item as { source?: unknown } | null)?.source;
    if (src === "reddit" || src === "lemmy" || src === "hn") kinds.add(src);
    if (kinds.size > 1) break;
  }
  const [only] = kinds;
  const source = kinds.size > 1 ? "mixed" : only;
  return {
    source,
    failed: failures.length || (error !== undefined ? 1 : 0),
  };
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
 *  - a failed refresh leaves the list it was refreshing untouched (posts,
 *    cursor, end mark) and surfaces as `refreshError`.
 *
 * With `cache` (see {@link FeedPageCacheOptions}) page 1 is painted from disk
 * and revalidated. The cache key is read from the latest render at each
 * (re)load, so it must change together with `deps`.
 */
export function useFeed<T>(
  fetchPage: (page: PageRequest) => Promise<Page<T>>,
  deps: unknown[],
  /** When set, page loads emit a `feed_page` analytics event under this label. */
  analyticsSurface?: string,
  cache?: FeedPageCacheOptions<T>,
): FeedState<T> {
  const cacheRef = useRef(cache);
  cacheRef.current = cache;
  // Read the disk cache synchronously so the FIRST render already has posts.
  const [bootHit] = useState(() => {
    const hit = readCachedPage(cache);
    return hit?.paint ? hit : null;
  });
  const boot = bootHit?.page ?? null;
  const bootPending = useRef(true);
  const [items, setItems] = useState<T[]>(() =>
    withoutRepeats(boot?.items ?? [], cache?.keyOf),
  );
  const [loading, setLoading] = useState(!boot);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<Error>();
  const [loadMoreError, setLoadMoreError] = useState<Error>();
  const [refreshError, setRefreshError] = useState<Error>();
  const [atEnd, setAtEnd] = useState(false);
  const [morePaused, setMorePaused] = useState(false);
  const [partialFailures, setPartialFailures] =
    useState<SourceFailure[]>(NO_FAILURES);
  const [fromCache, setFromCache] = useState(!!boot);
  const [revalidating, setRevalidating] = useState(false);
  const [pending, setPending] = useState<{
    page: Page<T>;
    count: number;
  } | null>(null);
  const [listGen, setListGen] = useState(0);
  const [firstPageGen, setFirstPageGen] = useState(0);
  const startOver = useCallback((next: T[]) => {
    setItems(withoutRepeats(next, cacheRef.current?.keyOf));
    setFirstPageGen((g) => g + 1);
  }, []);

  const cursorRef = useRef<PageCursor | undefined>(undefined);
  const inFlight = useRef<"page1" | "more" | false>(false);
  const atEndRef = useRef(false);
  const genRef = useRef(0);
  const fetchRef = useRef(fetchPage);
  fetchRef.current = fetchPage;
  const surfaceRef = useRef(analyticsSurface);
  surfaceRef.current = analyticsSurface;
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const errorRef = useRef(error);
  errorRef.current = error;
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  // The cache key this generation reads/writes, and its unpainted stale page.
  const keyRef = useRef<string | null>(null);
  const staleRef = useRef<CachedPage<T> | null>(null);
  // The background page-1 refetch in flight (never rejects). Load-more waits
  // for it instead of racing it from the cached page's (maybe days-old)
  // cursor — whose page the landing revalidation would then throw away.
  const revalidation = useRef<Promise<QuietRefreshResult> | null>(null);
  const moreQueued = useRef(false);
  // When the latest page 1 was fetched (the cached one's time while that's
  // what is showing; a held page counts).
  const fetchedAt = useRef(0);
  // After a failed page 1, when `catchUp` may ask again: every post you close
  // brings you back to the feed, and each one would be another request and
  // another toast. A rate limit's own wait counts when it's longer.
  const catchUpFrom = useRef(0);
  const holdCatchUp = (e: unknown) => {
    const wait = (rateLimitInfo(e)?.retryAfterSeconds ?? 0) * 1000;
    catchUpFrom.current = Date.now() + Math.max(CATCH_UP_RETRY_MS, wait);
  };
  // Pages appended past page 1 since the list was (re)built.
  const extraPages = useRef(0);
  // Runaway auto-pagination guard (see AUTO_CHAIN_GAP_MS).
  const lastMoreEnd = useRef(-Infinity);
  const moreChain = useRef(0);

  /**
   * Make `page` THE page 1: a new generation (any in-flight load-more from
   * the old list is discarded), its cursor, its failures.
   */
  const adoptFirstPage = useCallback((page: Page<T>) => {
    genRef.current++;
    inFlight.current = false;
    extraPages.current = 0;
    moreChain.current = 0;
    lastMoreEnd.current = -Infinity;
    setMorePaused(false);
    cursorRef.current = page.nextCursor;
    atEndRef.current = page.nextCursor === undefined;
    setAtEnd(atEndRef.current);
    startOver(page.items);
    const { failed } = failuresOf(page);
    setPartialFailures(failed?.length ? failed : NO_FAILURES);
    // A pull-to-refresh still running belongs to the old generation: its
    // `finally` won't stop the spinner.
    setRefreshing(false);
    setLoadingMore(false);
    setLoadMoreError(undefined);
    setRefreshError(undefined);
    setError(undefined);
    setPending(null);
    setFromCache(false);
    setRevalidating(false);
  }, []);

  const run = useCallback(
    async (
      mode: "initial" | "refresh" | "more" | "revalidate",
      /**
       * A revalidation the reader is owed an answer to, so it says so if it
       * fails: they came "back" to posts from hours ago, or pressed "retry".
       * The one behind a page cached minutes ago isn't worth a word.
       */
      owed?: "back" | "retry",
    ) => {
      if (mode === "more") {
        if (moreQueued.current) return;
        let waited = false;
        while (revalidation.current && !inFlight.current && !atEndRef.current) {
          // Page 1 is being refetched: continue from ITS cursor once it
          // lands (or the cached one if it's held), never alongside it.
          waited = true;
          moreQueued.current = true;
          setLoadingMore(true);
          try {
            await revalidation.current;
          } finally {
            moreQueued.current = false;
          }
        }
        if (inFlight.current || atEndRef.current) {
          if (waited && !inFlight.current) setLoadingMore(false);
          return;
        }
        const startAt = Date.now();
        moreChain.current =
          startAt - lastMoreEnd.current < AUTO_CHAIN_GAP_MS
            ? moreChain.current + 1
            : 0;
        if (moreChain.current >= MAX_AUTO_CHAIN) {
          if (waited) setLoadingMore(false);
          setMorePaused(true);
          return; // a runaway chain: wait for the reader to scroll or ask
        }
      }
      const gen = genRef.current;
      const key = mode === "more" ? null : keyRef.current;
      const startedAt = foregroundMark();
      const report = (page: Page<T> | null, error?: unknown) => {
        if (!surfaceRef.current) return;
        // Foreground time only: a load that waited out a locked phone
        // isn't latency (it's flagged `backgrounded` instead).
        const took = foregroundElapsed(startedAt);
        const shape = feedPageShape(page, error);
        track("feed_page", {
          surface: surfaceRef.current,
          mode,
          ok: error === undefined,
          error_code: error instanceof JanusError ? error.code : undefined,
          duration_ms: took.ms,
          backgrounded: took.backgrounded || undefined,
          count: page?.items.length ?? 0,
          source: shape.source,
          sources_failed: shape.failed,
        });
        // Typed failures are already in feed_page; anything else is a bug.
        if (
          error !== undefined &&
          !(error instanceof JanusError) &&
          !(error instanceof AggregateFeedError)
        )
          trackError("feed", error);
      };
      // A background revalidation leaves the list alone (load-more waits).
      if (mode === "revalidate") {
        let result: QuietRefreshResult = "superseded";
        let settle!: (r: QuietRefreshResult) => void;
        const done = new Promise<QuietRefreshResult>((r) => (settle = r));
        revalidation.current = done;
        setRevalidating(true);
        setRefreshError(undefined);
        try {
          // Refreshing what's on screen behind a painted cache: `visible`
          // tier of the request budget (behind the reader's own requests,
          // which a Retry is).
          const page = await runAtPriority(
            owed === "retry" ? "interactive" : "visible",
            () => fetchRef.current({ limit: 25 }),
          );
          reportOutcome();
          report(page);
          seedCommunityIcons(page.items);
          if (key && cacheRef.current)
            cacheRef.current.cache.write(key, cacheablePage(page), Date.now());
          if (gen !== genRef.current) return;
          fetchedAt.current = Date.now();
          catchUpFrom.current = 0;
          const c = cacheRef.current;
          const rowKeyOf = c?.rowKeyOf ?? c?.keyOf;
          const rowsOf = (list: T[]) =>
            new Set(
              rowKeyOf
                ? list.filter((i) => c?.wouldShow?.(i) ?? true).map(rowKeyOf)
                : [],
            );
          const have = rowsOf(itemsRef.current);
          const count = [...rowsOf(page.items)].filter(
            (row) => !have.has(row),
          ).length;
          result =
            count > 0
              ? "new"
              : failuresOf(page).failed?.length
                ? "partial"
                : "same";
          const canSwap =
            cacheRef.current?.canSwap?.() ?? extraPages.current === 0;
          if (canSwap) {
            adoptFirstPage(page);
            return;
          }
          // The reader is engaged: hold the fresh page, if it has anything new.
          setPending(count > 0 ? { page, count } : null);
          setRevalidating(false);
        } catch (e) {
          reportOutcome(e);
          report(null, e);
          // The cached page stays; load-more / pull-to-refresh still work.
          if (gen !== genRef.current) return;
          result = "failed";
          holdCatchUp(e);
          setRevalidating(false);
          if (owed)
            setRefreshError(e instanceof Error ? e : new Error(String(e)));
        } finally {
          if (revalidation.current === done) revalidation.current = null;
          settle(result);
        }
        return;
      }
      inFlight.current = mode === "more" ? "more" : "page1";
      if (mode === "initial") setLoading(true);
      if (mode === "refresh") setRefreshing(true);
      if (mode === "more") {
        setLoadingMore(true);
        setLoadMoreError(undefined);
        setMorePaused(false);
      } else {
        setError(undefined);
        setRefreshError(undefined);
      }
      try {
        const cursor = mode === "more" ? cursorRef.current : undefined;
        const page = await fetchRef.current({ cursor, limit: 25 });
        reportOutcome();
        report(page);
        // Every loaded page feeds the shared community-icon cache (posts carry
        // icons; profile comment rows and archive history often don't).
        seedCommunityIcons(page.items);
        if (key && cacheRef.current)
          cacheRef.current.cache.write(key, cacheablePage(page), Date.now());
        if (gen !== genRef.current) return; // stale generation — discard
        if (mode !== "more") {
          fetchedAt.current = Date.now();
          catchUpFrom.current = 0;
        }
        extraPages.current = mode === "more" ? extraPages.current + 1 : 0;
        cursorRef.current = page.nextCursor;
        atEndRef.current = page.nextCursor === undefined;
        setAtEnd(atEndRef.current);
        const keyOf = cacheRef.current?.keyOf;
        if (mode !== "more") startOver(page.items);
        else
          setItems((prev) => [
            ...prev,
            // A cursor carried over from a cached page can overlap what's shown.
            ...withoutRepeats(page.items, keyOf, prev),
          ]);
        if (mode !== "more") {
          setFromCache(false);
          setPending(null);
          // The page it was about is gone with the old list.
          setLoadMoreError(undefined);
        }
        const { failed, okKeys } = failuresOf(page);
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
        report(null, e);
        if (gen !== genRef.current) return;
        const err = e instanceof Error ? e : new Error(String(e));
        if (mode !== "more") holdCatchUp(e);
        // A stale cached page beats an error screen (never over a list).
        const stale = mode === "initial" ? staleRef.current : null;
        if (mode === "more") setLoadMoreError(err);
        else if (stale || (mode === "refresh" && itemsRef.current.length > 0))
          setRefreshError(err);
        else setError(err);
        if (stale) {
          staleRef.current = null;
          cursorRef.current = stale.nextCursor;
          atEndRef.current = stale.nextCursor === undefined;
          setAtEnd(atEndRef.current);
          startOver(stale.items);
          setFromCache(true);
        }
      } finally {
        if (mode === "more") lastMoreEnd.current = Date.now();
        if (gen === genRef.current) {
          inFlight.current = false;
          setLoading(false);
          setRefreshing(false);
          setLoadingMore(false);
        }
      }
    },
    [adoptFirstPage],
  );

  const resetAndLoad = useCallback(
    (mode: "initial" | "refresh") => {
      genRef.current++;
      inFlight.current = false;
      moreChain.current = 0;
      lastMoreEnd.current = -Infinity;
      setMorePaused(false);
      revalidation.current = null; // a waiting load-more re-checks the new list
      setRevalidating(false);
      keyRef.current = cacheRef.current?.key ?? null;
      staleRef.current = null;
      // A refresh keeps the list it's refreshing whole — posts, cursor, end
      // mark, a held page — until the new page lands and replaces them. If it
      // fails, paging carries on from where it was (nothing can page in the
      // meantime: `run` marks the refresh in flight).
      if (mode === "initial") {
        // The last feed's pull-to-refresh belongs to the old generation now:
        // its `finally` won't stop the spinner, and this feed may not fetch.
        setRefreshing(false);
        extraPages.current = 0;
        cursorRef.current = undefined;
        atEndRef.current = false;
        setAtEnd(false);
        setPending(null);
        setRefreshError(undefined);
        catchUpFrom.current = 0; // another feed's failure isn't this one's
        const first = bootPending.current;
        bootPending.current = false;
        const hit =
          first && bootHit ? bootHit : readCachedPage(cacheRef.current);
        fetchedAt.current = hit ? Date.now() - hit.ageMs : 0;
        if (hit?.paint) {
          // Paint page 1 from disk now; refetch it behind the scenes.
          cursorRef.current = hit.page.nextCursor;
          atEndRef.current = hit.page.nextCursor === undefined;
          setAtEnd(atEndRef.current);
          // The first render already shows the boot page.
          if (!first || !boot) startOver(hit.page.items);
          setError(undefined);
          setLoadMoreError(undefined);
          setPartialFailures(NO_FAILURES);
          setLoading(false);
          setLoadingMore(false);
          setFromCache(true);
          // Another feed's list may be on screen: start this one at the top.
          if (!first) setListGen((g) => g + 1);
          // Fetched moments ago (popping back to this feed): no request.
          const young = cacheRef.current?.revalidateAfterMs ?? 0;
          if (hit.ageMs >= 0 && hit.ageMs < young) {
            setFromCache(false);
            return;
          }
          run("revalidate");
          return;
        }
        staleRef.current = hit?.page ?? null;
        startOver([]);
        setError(undefined);
        setLoadMoreError(undefined);
        setPartialFailures(NO_FAILURES);
        setFromCache(false);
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
  const loadMoreNow = useCallback(() => {
    moreChain.current = 0;
    lastMoreEnd.current = -Infinity;
    return run("more");
  }, [run]);
  const refreshQuietly = useCallback(async () => {
    if (inFlight.current === "page1") return "superseded";
    // One already on its way answers for this one too. A page loading at the
    // end of the list is no reason to turn the reader's Retry down.
    if (!revalidation.current) void run("revalidate", "retry");
    return revalidation.current ?? "superseded";
  }, [run]);
  const catchUp = useCallback(() => {
    const c = cacheRef.current;
    // Not this list's cache yet (its reload is about to run), or none at all
    // (offline: the pack doesn't go stale by itself).
    if (!c?.key || c.key !== keyRef.current) return;
    if (inFlight.current || moreQueued.current || revalidation.current) return;
    const now = Date.now();
    if (now < catchUpFrom.current) return;
    const failed = errorRef.current;
    if (failed && itemsRef.current.length === 0) {
      // A gate needs an answer, not a retry.
      if (!(failed instanceof GatedContentError)) resetAndLoad("refresh");
      return;
    }
    if (now - fetchedAt.current >= (c.catchUpAfterMs ?? c.freshMs))
      void run("revalidate", "back");
  }, [run, resetAndLoad]);
  const applyPending = useCallback(() => {
    const held = pendingRef.current;
    if (!held) return;
    adoptFirstPage(held.page);
    setListGen((g) => g + 1);
  }, [adoptFirstPage]);

  return {
    items,
    loading,
    refreshing,
    loadingMore,
    error,
    loadMoreError,
    refreshError,
    atEnd,
    partialFailures,
    refresh,
    loadMore,
    morePaused,
    loadMoreNow,
    catchUp,
    refreshQuietly,
    fromCache,
    revalidating,
    pendingCount: pending?.count ?? 0,
    applyPending,
    listGen,
    firstPageGen,
  };
}

const NO_FAILURES: SourceFailure[] = [];

/** {@link useAggregateFeed}'s page-1 disk cache. */
export interface AggregateCacheOptions<T> {
  cache: SwrCache;
  key: string | null;
  /**
   * What to paint when nothing is cached under `key` yet: rows already on the
   * device that belong in this list (the inbox's unread ones, out of its All
   * tab). The refetch replaces them.
   */
  seed?: () => T[] | null;
}

/** {@link useAggregateFeed}'s state: a feed, plus its runaway guard. */
export interface AggregateFeedState<T> extends FeedState<T> {
  /**
   * The runaway guard (see {@link AUTO_CHAIN_GAP_MS}) stopped paging with
   * more to load. A list too short to scroll never asks again by itself, so
   * the screen offers a button that calls {@link loadMoreNow}.
   */
  morePaused: boolean;
  /** Load the next page because the reader asked: past the guard. */
  loadMoreNow: () => void;
  /** Lay items the app already has over the list; returns the new ones. */
  lay: (news: readonly T[]) => T[];
  /** Ask for page 1 again (of one source, or all) and lay it over the list. */
  catchUp: (only?: string) => Promise<void>;
}

function readAggregateCache<T>(
  opts: AggregateCacheOptions<T> | undefined,
): T[] | null {
  if (!opts?.key) return null;
  // Any live entry paints (the store's own max age bounds it).
  const hit = opts.cache.read<{ items: T[] }>(
    opts.key,
    Date.now(),
    Number.MAX_SAFE_INTEGER,
  );
  const list = hit?.value?.items;
  return Array.isArray(list) && list.length > 0 ? list : null;
}

/**
 * Fans a feed across SEVERAL sources (e.g. Reddit + each signed-in Lemmy
 * instance for the unified inbox) and merges them into one time-sorted stream.
 *
 *  - Each source paginates independently; a per-source cursor is tracked, and a
 *    source drops out of `loadMore` once it returns `nextCursor === undefined`.
 *  - The merged list is re-sorted by `sortDesc` (newest first) and de-duped by
 *    `keyOf` on every change, so cross-source interleaving stays correct across
 *    page boundaries.
 *  - An item that comes back on a later page goes through `merge` (default:
 *    the later copy wins).
 *  - First-page error only latches when EVERY source failed; a single source
 *    failing still shows the others, and is named in `partialFailures`.
 *  - The same runaway guard as useFeed: see {@link AggregateFeedState}.
 */
export function useAggregateFeed<T>(
  sources: AggregateSource<T>[],
  keyOf: (item: T) => string,
  sortDesc: (item: T) => number,
  deps: unknown[],
  /**
   * Page-1 disk cache (the inbox): any hit within the cache's lifetime paints
   * instantly and is replaced wholesale when the refetch lands. Must change
   * together with `deps`; `key: null` disables it.
   */
  cache?: AggregateCacheOptions<T>,
  merge?: (held: T, next: T) => T,
): AggregateFeedState<T> {
  const cacheRef = useRef(cache);
  cacheRef.current = cache;
  const [boot] = useState(() => readAggregateCache<T>(cache));
  const bootPending = useRef(true);
  const [items, setItems] = useState<T[]>(() => boot ?? []);
  const [loading, setLoading] = useState(!boot);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<Error>();
  const [loadMoreError, setLoadMoreError] = useState<Error>();
  const [atEnd, setAtEnd] = useState(false);
  const [partialFailures, setPartialFailures] =
    useState<SourceFailure[]>(NO_FAILURES);
  const [revalidating, setRevalidating] = useState(false);
  const [morePaused, setMorePaused] = useState(false);

  // Per-source cursor; a key absent from the map means "not yet at end".
  const cursors = useRef<Map<string, PageCursor | undefined>>(new Map());
  const done = useRef<Set<string>>(new Set());
  const merged = useRef<Map<string, T>>(new Map());
  const inFlight = useRef<"page1" | "more" | null>(null);
  const genRef = useRef(0);
  const sourcesRef = useRef(sources);
  sourcesRef.current = sources;
  const keyOfRef = useRef(keyOf);
  keyOfRef.current = keyOf;
  const mergeRef = useRef(merge);
  mergeRef.current = merge;
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const atEndRef = useRef(false);
  // The list a pull-to-refresh replaces, put back when nobody answers it.
  const before = useRef<{
    cursors: Map<string, PageCursor | undefined>;
    done: Set<string>;
    merged: Map<string, T>;
    atEnd: boolean;
  } | null>(null);
  // Runaway auto-pagination guard (see AUTO_CHAIN_GAP_MS).
  const lastMoreEnd = useRef(-Infinity);
  const moreChain = useRef(0);
  // Nobody answered for the next page (`loadMoreError`): the footer's button
  // asks again, not the list, which would do it at once.
  const moreFailed = useRef(false);

  const recompute = useCallback(() => {
    const list = [...merged.current.values()].sort(
      (a, b) => sortDesc(b) - sortDesc(a),
    );
    setItems(list);
    return list;
  }, []);

  const run = useCallback(
    async (mode: "initial" | "refresh" | "more" | "revalidate") => {
      if (mode === "more") {
        if (inFlight.current || atEndRef.current || moreFailed.current) return;
        moreChain.current =
          Date.now() - lastMoreEnd.current < AUTO_CHAIN_GAP_MS
            ? moreChain.current + 1
            : 0;
        if (moreChain.current >= MAX_AUTO_CHAIN) {
          setMorePaused(true);
          return;
        }
        setMorePaused(false);
      }
      const gen = genRef.current;
      const cacheKey = mode === "more" ? null : (cacheRef.current?.key ?? null);
      inFlight.current = mode === "more" ? "more" : "page1";
      if (mode === "initial") setLoading(true);
      if (mode === "refresh") setRefreshing(true);
      if (mode === "revalidate") setRevalidating(true);
      if (mode === "more") {
        setLoadingMore(true);
        setLoadMoreError(undefined);
      } else {
        setError(undefined);
      }

      const active = sourcesRef.current.filter((s) => !done.current.has(s.key));
      // A revalidation behind a painted cache runs at the `visible` tier.
      const priority = mode === "revalidate" ? "visible" : "interactive";
      const settled = await Promise.allSettled(
        active.map((s) =>
          s
            .fetch({ cursor: cursors.current.get(s.key), limit: 25 }, priority)
            .then((page) => ({ key: s.key, page })),
        ),
      );
      if (gen !== genRef.current) return;

      let anyOk = false;
      let firstErr: Error | undefined;
      const failed: SourceFailure[] = [];
      for (const [i, r] of settled.entries()) {
        if (r.status === "fulfilled") {
          anyOk = true;
          const { key, page } = r.value;
          for (const item of page.items) {
            const id = keyOfRef.current(item);
            const held = merged.current.get(id);
            merged.current.set(
              id,
              held !== undefined && mergeRef.current
                ? mergeRef.current(held, item)
                : item,
            );
          }
          cursors.current.set(key, page.nextCursor);
          if (page.nextCursor === undefined) done.current.add(key);
          continue;
        }
        const reason =
          r.reason instanceof Error ? r.reason : new Error(String(r.reason));
        firstErr ??= reason;
        const { key, origin } = active[i];
        if (origin)
          failed.push({ key, ...origin, guest: false, error: reason });
      }
      // Every source still paging was asked this time, so what failed now is
      // the whole list: a source that answered (or had finished) is fine. A
      // later page nobody answered is the footer's to say (loadMoreError).
      if (mode !== "more" || anyOk)
        setPartialFailures(failed.length ? failed : NO_FAILURES);
      // Offline inference: any source answering proves connectivity.
      if (anyOk) reportOutcome();
      else if (firstErr) reportOutcome(firstErr);

      // A failed background refetch keeps the cached page on screen (and
      // load-more then starts from page 1 again, de-duplicated by keyOf).
      if (mode === "revalidate" && !anyOk) {
        inFlight.current = null;
        setRevalidating(false);
        return;
      }
      // Nor does a failed pull-to-refresh empty the list it was meant to
      // renew: it stays, pages on from where it was, and `error` says why.
      const held = before.current;
      if (mode === "refresh" && !anyOk && held && itemsRef.current.length) {
        cursors.current = held.cursors;
        done.current = held.done;
        merged.current = held.merged;
        atEndRef.current = held.atEnd;
        setAtEnd(held.atEnd);
        setError(firstErr);
        inFlight.current = null;
        setRefreshing(false);
        return;
      }
      if (mode === "more" && firstErr && !anyOk) {
        // The rows stay the same array: a new one reads as a new page, and
        // the list asks for the next.
        moreFailed.current = true;
        setLoadMoreError(firstErr);
        lastMoreEnd.current = Date.now();
        inFlight.current = null;
        setLoadingMore(false);
        return;
      }
      const list = recompute();
      if (cacheKey && anyOk && cacheRef.current)
        cacheRef.current.cache.write(cacheKey, { items: list }, Date.now());
      const allDone =
        sourcesRef.current.length > 0 &&
        sourcesRef.current.every((s) => done.current.has(s.key));
      atEndRef.current = allDone;
      setAtEnd(allDone);
      if (!anyOk && firstErr) setError(firstErr);
      if (mode === "more") lastMoreEnd.current = Date.now();
      inFlight.current = null;
      setLoading(false);
      setRefreshing(false);
      setLoadingMore(false);
      setRevalidating(false);
    },
    [recompute],
  );

  const resetAndLoad = useCallback(
    (mode: "initial" | "refresh") => {
      genRef.current++;
      inFlight.current = null;
      if (mode === "initial") before.current = null;
      // (Pulled again mid-refresh: there is only the first list to go back to.)
      else if (merged.current.size || !before.current)
        before.current = {
          cursors: cursors.current,
          done: done.current,
          merged: merged.current,
          atEnd: atEndRef.current,
        };
      cursors.current = new Map();
      done.current = new Set();
      merged.current = new Map();
      lastMoreEnd.current = -Infinity;
      moreChain.current = 0;
      moreFailed.current = false;
      atEndRef.current = false;
      setAtEnd(false);
      setMorePaused(false);
      setLoadMoreError(undefined);
      // The load this replaces ends without tidying up after itself.
      setLoadingMore(false);
      setRevalidating(false);
      if (mode === "initial") {
        const first = bootPending.current;
        bootPending.current = false;
        const cached =
          first && boot
            ? boot
            : (readAggregateCache<T>(cacheRef.current) ??
              cacheRef.current?.seed?.() ??
              null);
        setError(undefined);
        setPartialFailures(NO_FAILURES);
        setRefreshing(false);
        if (cached?.length) {
          // Paint the cached page 1 now; the refetch replaces it wholesale.
          if (!first || !boot) setItems(cached);
          setLoading(false);
          run("revalidate");
          return;
        }
        setItems([]);
      }
      run(mode);
    },
    [run],
  );

  useEffect(() => {
    resetAndLoad("initial");
  }, deps);

  /**
   * Lay items over the list: nothing leaves, nothing spins, and older pages
   * stay loaded. For news that turned up while the list was open. Returns the
   * ones that weren't in it.
   */
  const lay = useCallback(
    (news: readonly T[]): T[] => {
      // A page 1 already on its way brings the same news.
      if (inFlight.current === "page1" || news.length === 0) return [];
      const id = keyOfRef.current;
      // Rows painted from the cache aren't in `merged` until a page 1 lands.
      if (merged.current.size === 0)
        for (const item of itemsRef.current) merged.current.set(id(item), item);
      const added = news.filter((item) => !merged.current.has(id(item)));
      for (const item of news) merged.current.set(id(item), item);
      const list = recompute();
      const c = cacheRef.current;
      if (c?.key) {
        // Added to the saved page, not written over it: what you read since
        // it was saved is marked there (patchInboxReadState) and not here.
        const saved = c.cache.read<{ items: T[] }>(
          c.key,
          Date.now(),
          Number.MAX_SAFE_INTEGER,
        )?.value?.items;
        const page = new Map(
          (Array.isArray(saved) ? saved : list).map((item) => [id(item), item]),
        );
        for (const item of news) page.set(id(item), item);
        const items = [...page.values()]
          .sort((a, b) => sortDesc(b) - sortDesc(a))
          .slice(0, 50);
        c.cache.write(c.key, { items }, Date.now());
      }
      return added;
    },
    [recompute],
  );

  /**
   * Ask for page 1 again and {@link lay} it over the list. `only` asks one
   * source; one that fails is left as it was, without a word. (One already
   * named in `partialFailures` stays there, with what went wrong this time.)
   */
  const catchUp = useCallback(
    async (only?: string): Promise<void> => {
      if (inFlight.current === "page1") return;
      const gen = genRef.current;
      const asked = sourcesRef.current.filter((s) => !only || s.key === only);
      const settled = await Promise.allSettled(
        asked.map((s) => s.fetch({ limit: 25 }, "visible")),
      );
      if (gen !== genRef.current) return;
      const answered = new Set<string>();
      const errors = new Map<string, Error>();
      const news: T[] = [];
      for (const [i, r] of settled.entries()) {
        const { key } = asked[i];
        if (r.status !== "fulfilled") {
          if (r.reason instanceof Error) errors.set(key, r.reason);
          continue;
        }
        answered.add(key);
        news.push(...r.value.items);
        // Its first answer (page 1 had failed): page on from here.
        if (!cursors.current.has(key)) {
          cursors.current.set(key, r.value.nextCursor);
          if (r.value.nextCursor === undefined) done.current.add(key);
        }
      }
      lay(news);
      // (Nobody answered page 1, and now someone has.)
      if (answered.size > 0) setError(undefined);
      setPartialFailures((prev) => {
        if (!prev.some((f) => answered.has(f.key) || errors.has(f.key)))
          return prev;
        const still = prev
          .filter((f) => !answered.has(f.key))
          .map((f) => ({ ...f, error: errors.get(f.key) ?? f.error }));
        return still.length ? still : NO_FAILURES;
      });
    },
    [lay],
  );

  const refresh = useCallback(() => resetAndLoad("refresh"), [resetAndLoad]);
  const loadMore = useCallback(() => run("more"), [run]);
  const loadMoreNow = useCallback(() => {
    lastMoreEnd.current = -Infinity;
    moreChain.current = 0;
    moreFailed.current = false;
    return run("more");
  }, [run]);

  return {
    items,
    loading,
    refreshing,
    loadingMore,
    error,
    loadMoreError,
    atEnd,
    partialFailures,
    revalidating,
    morePaused,
    refresh,
    loadMore,
    loadMoreNow,
    lay,
    catchUp,
  };
}
