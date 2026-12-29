import { createSwrCache, type SwrCache } from "./swrCache";
import { parseId, type JanusId, type SourceKind } from "../core/ids";
import type { SourceAdapter } from "../core/adapter";
import { atPriority } from "../core/requestBudget";

/**
 * Community-icon resolver: a disk cache of community id → icon URL, so a row
 * that names a community WITHOUT its icon can still show it.
 *
 * Why: Reddit only expands `sr_detail` on links, so /user comment rows (the
 * profile's Comments/Overview/Saved tabs) arrive with a bare subreddit name,
 * and archive-recovered history carries no icons at all. Posts elsewhere do
 * carry icons, so:
 *  (a) every page the app already loads seeds the cache for free
 *      ({@link seedCommunityIcons} — feeds via useFeed, subscriptions), and
 *  (b) a remaining miss is batch-resolved through the owning adapter's
 *      optional `getCommunityIcons` ({@link requestCommunityIcon}): requests
 *      made in the same tick are coalesced per adapter, an id already queued or
 *      in flight is never fetched twice, at most {@link MAX_CONCURRENT_BATCHES}
 *      batches run at once, one origin flushes at most every
 *      {@link MIN_BATCH_INTERVAL_MS} (at background priority in its request
 *      budget), and a batch nobody is waiting for any more (every row
 *      unmounted) is aborted.
 *
 * Entries carry their own TTL: a known icon lives a week, "has no icon" a
 * day, and a failed/unknown lookup only {@link FAILURE_TTL_MS} so a flaky
 * network can't pin a community iconless — but also can't trigger a refetch
 * on every re-render. An id the adapter says it didn't look up (Reddit's
 * app API asks a few names a call) is neither: it waits, uncached, for the
 * lane's next batch.
 */

export const COMMUNITY_ICON_CACHE: SwrCache = createSwrCache(
  "janus.communityIcons.v1",
);
export const ICON_TTL_MS = 7 * 24 * 60 * 60_000;
export const NO_ICON_TTL_MS = 24 * 60 * 60_000;
export const FAILURE_TTL_MS = 10 * 60_000;
/** Coalescing window: rows mounting in one render pass share a request. */
export const BATCH_DELAY_MS = 30;
export const MAX_BATCH = 100;
export const MAX_CONCURRENT_BATCHES = 2;
/**
 * At most one batch per origin this often: scrolling a profile mounts rows
 * a few at a time, and each render pass used to cost its own /api/info call.
 * Misses arriving in between pile into the next batch instead.
 */
export const MIN_BATCH_INTERVAL_MS = 3_000;

interface IconEntry {
  /** URL; null = no icon (known, or lookup failed — see `ttl`). */
  icon: string | null;
  ttl: number;
}

/** What the cache knows: `{ icon }` (icon may be undefined = none) or nothing. */
export interface KnownIcon {
  icon?: string;
}

/** Cache key: the community's JanusId; Reddit names are case-insensitive. */
export function communityIconKey(id: string): string {
  return id.startsWith("reddit:") ? id.toLowerCase() : id;
}

function isIconUrl(v: unknown): v is string {
  return typeof v === "string" && /^https?:\/\//i.test(v);
}

/** Synchronous cache read; undefined when unknown or expired. */
export function peekCommunityIcon(
  id: string,
  now: number = Date.now(),
): KnownIcon | undefined {
  const hit = COMMUNITY_ICON_CACHE.read<IconEntry>(
    communityIconKey(id),
    now,
    Number.MAX_SAFE_INTEGER,
  );
  if (!hit || typeof hit.value?.ttl !== "number") return undefined;
  if (hit.ageMs > hit.value.ttl) return undefined;
  return { icon: hit.value.icon ?? undefined };
}

function writeEntry(id: string, icon: string | null, ttl: number, now: number) {
  COMMUNITY_ICON_CACHE.write<IconEntry>(
    communityIconKey(id),
    { icon, ttl },
    now,
  );
}

/**
 * Record icons the app already has in hand. Only positive (http) icons are
 * written — a ref without an icon isn't proof the community has none — and an
 * unchanged entry younger than half its TTL isn't rewritten (no write churn
 * while scrolling a feed).
 */
export function rememberCommunityIcons(
  refs: Iterable<{ id?: string; icon?: string } | undefined | null>,
  now: number = Date.now(),
): void {
  for (const ref of refs) {
    if (!ref?.id || !isIconUrl(ref.icon)) continue;
    const hit = COMMUNITY_ICON_CACHE.read<IconEntry>(
      communityIconKey(ref.id),
      now,
      Number.MAX_SAFE_INTEGER,
    );
    if (hit?.value?.icon === ref.icon && hit.ageMs < ICON_TTL_MS / 2) continue;
    writeEntry(ref.id, ref.icon, ICON_TTL_MS, now);
  }
}

/**
 * Seed from any loaded items: Posts (`community`), profile/saved Comments
 * (`context.community`) and Communities themselves (an id of kind
 * "community" plus `icon`). Duck-typed so generic hooks can call it on
 * whatever page they just loaded; never throws.
 */
export function seedCommunityIcons(
  items: readonly unknown[],
  now: number = Date.now(),
): void {
  try {
    const refs: { id?: string; icon?: string }[] = [];
    for (const raw of items) {
      if (!raw || typeof raw !== "object") continue;
      const item = raw as {
        id?: unknown;
        icon?: unknown;
        community?: { id?: string; icon?: string };
        context?: { community?: { id?: string; icon?: string } };
        crossPost?: { community?: { id?: string; icon?: string } };
      };
      if (item.community) refs.push(item.community);
      if (item.context?.community) refs.push(item.context.community);
      if (item.crossPost?.community) refs.push(item.crossPost.community);
      if (
        typeof item.id === "string" &&
        item.id.includes(":community:") &&
        isIconUrl(item.icon)
      ) {
        refs.push({ id: item.id, icon: item.icon });
      }
    }
    if (refs.length) rememberCommunityIcons(refs, now);
  } catch {
    /* best-effort */
  }
}

// --- Network resolution ------------------------------------------------------

/**
 * SourceAdapter.getCommunityIcons, plus `notAsked`: an adapter that looks
 * up only some ids a call names the rest there. They're absent from its
 * result like an id it couldn't tell about, but they were never asked, so
 * they go to the next batch instead of the failure TTL. Adapters that
 * always look up every id ignore it.
 */
type IconLookup = (
  ids: JanusId[],
  opts?: { signal?: AbortSignal; notAsked?: (ids: JanusId[]) => void },
) => Promise<Record<string, string | null>>;
type IconAdapter = Pick<SourceAdapter, "source" | "instance"> & {
  getCommunityIcons?: IconLookup;
};
type Listener = (icon: string | undefined) => void;

interface Pending {
  id: JanusId;
  waiters: Set<Listener>;
  batch?: Batch;
}
interface Batch {
  keys: string[];
  controller: AbortController;
}
interface Lane {
  adapter: IconAdapter;
  queued: Map<string, Pending>;
  timer?: ReturnType<typeof setTimeout>;
  /** When this lane last flushed a batch (rate-limits the next one). */
  lastFlushAt?: number;
}

/** Every key queued or in flight, across adapters (the de-dupe table). */
const pending = new Map<string, Pending>();
const lanes = new Map<string, Lane>();
let running = 0;
const waitingBatches: (() => void)[] = [];

function laneKey(a: IconAdapter): string {
  return `${a.source}:${a.instance.toLowerCase()}`;
}

function settle(key: string, icon: string | undefined) {
  const p = pending.get(key);
  if (!p) return;
  pending.delete(key);
  for (const w of p.waiters) {
    try {
      w(icon);
    } catch {
      /* a listener's failure is its own */
    }
  }
}

function runNext() {
  while (running < MAX_CONCURRENT_BATCHES && waitingBatches.length) {
    running++;
    waitingBatches.shift()!();
  }
}

async function runBatch(adapter: IconAdapter, batch: Batch) {
  // Everyone may have left while this batch waited for a slot.
  const live = batch.keys.filter((k) => pending.get(k)?.batch === batch);
  if (live.length === 0 || batch.controller.signal.aborted) return;
  const ids = live.map((k) => pending.get(k)!.id);
  const now = Date.now;
  const notAsked = new Set<string>();
  try {
    // Cosmetic and deferrable: background tier of the origin's budget.
    const result = await atPriority(adapter, "background").getCommunityIcons!(
      ids,
      {
        signal: batch.controller.signal,
        notAsked: (later) => {
          for (const id of later) notAsked.add(communityIconKey(id));
        },
      },
    );
    const byKey = new Map<string, string | null>();
    for (const [id, icon] of Object.entries(result ?? {}))
      byKey.set(communityIconKey(id), icon);
    // A call that looked up nothing at all can't hand its ids back: they'd
    // go round forever.
    const progressed = live.some((k) => !notAsked.has(k));
    for (const key of live) {
      const id = pending.get(key)?.id ?? key;
      if (byKey.has(key)) {
        const icon = byKey.get(key);
        if (isIconUrl(icon)) {
          writeEntry(id, icon, ICON_TTL_MS, now());
          settle(key, icon);
        } else {
          writeEntry(id, null, NO_ICON_TTL_MS, now());
          settle(key, undefined);
        }
      } else if (progressed && notAsked.has(key)) {
        requeue(adapter, key, batch);
      } else {
        writeEntry(id, null, FAILURE_TTL_MS, now());
        settle(key, undefined);
      }
    }
  } catch {
    if (batch.controller.signal.aborted) {
      // Nobody is waiting; drop without caching so a later visit retries.
      for (const key of live)
        if (pending.get(key)?.batch === batch) pending.delete(key);
      return;
    }
    for (const key of live) {
      writeEntry(pending.get(key)?.id ?? key, null, FAILURE_TTL_MS, now());
      settle(key, undefined);
    }
  }
}

/**
 * An id the adapter didn't look up goes back in its lane's queue for the
 * next batch, its waiters still waiting. Only if it is still this batch's:
 * a waiter that left has dropped it.
 */
function requeue(adapter: IconAdapter, key: string, batch: Batch) {
  const p = pending.get(key);
  if (p?.batch !== batch) return;
  p.batch = undefined;
  const lane = laneFor(adapter);
  lane.queued.set(key, p);
  scheduleFlush(lane);
}

function laneFor(adapter: IconAdapter): Lane {
  const lk = laneKey(adapter);
  let lane = lanes.get(lk);
  if (!lane) {
    lane = { adapter, queued: new Map() };
    lanes.set(lk, lane);
  }
  return lane;
}

/** Flush the lane after the coalescing window, and not sooner than its interval. */
function scheduleFlush(lane: Lane) {
  if (lane.timer) return;
  const sinceLast =
    lane.lastFlushAt === undefined ? Infinity : Date.now() - lane.lastFlushAt;
  lane.timer = setTimeout(
    () => flush(lane),
    Math.max(BATCH_DELAY_MS, MIN_BATCH_INTERVAL_MS - sinceLast),
  );
}

function flush(lane: Lane) {
  lane.timer = undefined;
  lane.lastFlushAt = Date.now();
  const keys = [...lane.queued.keys()];
  lane.queued.clear();
  for (let i = 0; i < keys.length; i += MAX_BATCH) {
    const batch: Batch = {
      keys: keys.slice(i, i + MAX_BATCH),
      controller: new AbortController(),
    };
    for (const k of batch.keys) {
      const p = pending.get(k);
      if (p) p.batch = batch;
    }
    waitingBatches.push(() => {
      void runBatch(lane.adapter, batch).finally(() => {
        running--;
        runNext();
      });
    });
  }
  runNext();
}

/**
 * Ask for one community's icon. Calls `onResult` once (icon URL, or undefined
 * when it has none / couldn't be resolved) — synchronously-cached answers are
 * NOT delivered here; check {@link peekCommunityIcon} first. Returns a cancel
 * function (call on unmount); cancelling the last waiter of a queued id drops
 * it, and of an in-flight batch aborts the request.
 */
export function requestCommunityIcon(
  adapter: IconAdapter,
  id: JanusId,
  onResult: Listener,
): () => void {
  if (typeof adapter.getCommunityIcons !== "function") return () => {};
  const key = communityIconKey(id);
  let p = pending.get(key);
  if (!p) {
    p = { id, waiters: new Set() };
    pending.set(key, p);
    const lane = laneFor(adapter);
    lane.adapter = adapter; // latest instance (account switches)
    lane.queued.set(key, p);
    scheduleFlush(lane);
  }
  // Wrap so the same callback can wait on two keys and cancel independently.
  const waiter: Listener = (icon) => onResult(icon);
  p.waiters.add(waiter);
  const entry = p;
  return () => {
    entry.waiters.delete(waiter);
    if (entry.waiters.size > 0 || pending.get(key) !== entry) return;
    if (!entry.batch) {
      // Still queued: just forget it.
      pending.delete(key);
      for (const lane of lanes.values()) lane.queued.delete(key);
      return;
    }
    const batch = entry.batch;
    const anyoneLeft = batch.keys.some((k) => {
      const other = pending.get(k);
      return other?.batch === batch && other.waiters.size > 0;
    });
    if (!anyoneLeft) {
      batch.controller.abort();
      for (const k of batch.keys)
        if (pending.get(k)?.batch === batch) pending.delete(k);
    }
  };
}

/**
 * Promise form: resolve many ids at once (cache first, then one coalesced
 * network pass). Missing / failed ids map to undefined. Aborting `signal`
 * cancels the outstanding requests.
 */
export function resolveCommunityIcons(
  adapter: IconAdapter,
  ids: JanusId[],
  signal?: AbortSignal,
): Promise<Record<string, string | undefined>> {
  const out: Record<string, string | undefined> = {};
  const misses: JanusId[] = [];
  for (const id of ids) {
    const known = peekCommunityIcon(id);
    if (known) out[id] = known.icon;
    else misses.push(id);
  }
  if (misses.length === 0 || typeof adapter.getCommunityIcons !== "function") {
    for (const id of misses) out[id] = undefined;
    return Promise.resolve(out);
  }
  return new Promise((resolve) => {
    let left = misses.length;
    const cancels: (() => void)[] = [];
    const done = () => {
      signal?.removeEventListener("abort", onAbort);
      resolve(out);
    };
    const onAbort = () => {
      for (const c of cancels) c();
      for (const id of misses) if (!(id in out)) out[id] = undefined;
      done();
    };
    if (signal?.aborted) return onAbort();
    signal?.addEventListener("abort", onAbort);
    for (const id of misses) {
      cancels.push(
        requestCommunityIcon(adapter, id, (icon) => {
          out[id] = icon;
          if (--left === 0) done();
        }),
      );
    }
  });
}

/** The origin (source + instance) a community id belongs to. */
export function communityOrigin(id: JanusId): {
  source: SourceKind;
  instance: string;
} {
  const { source, instance } = parseId(id);
  return { source, instance };
}

/** Test hook: forget queued/in-flight work (the disk cache is cleared by jest). */
export function __resetCommunityIconResolver(): void {
  for (const lane of lanes.values()) if (lane.timer) clearTimeout(lane.timer);
  lanes.clear();
  pending.clear();
  waitingBatches.length = 0;
  running = 0;
}
