import {
  COMMUNITY_CAP,
  PACK_COMMUNITY_LIMITS,
  PACK_FEED_LIMITS,
  type PackCommunity,
  type PackPrefs,
} from "./packPrefs";
import {
  packContentAt,
  type PackedItem,
  type PackManifest,
} from "./offlinePack";
import { PACK_STALE_MS } from "./packAutoRefresh";

/**
 * Plane-mode planning math, all pure: how big a pack will be, the one-tap
 * "Get ready for a flight" plan sized to a budget, a live ETA, freshness
 * labels and auto-expiry. The screen and the background refresher share it.
 */

export const MB = 1024 * 1024;
const DAY = 24 * 60 * 60 * 1000;

/** Defaults until a real pack teaches us better (post + ~100 comments; images). */
export const DEFAULT_TEXT_BYTES_PER_THREAD = 45_000;
export const DEFAULT_IMAGE_BYTES_PER_THREAD = 300_000;
/** Below this many measured rows, keep the defaults (one gallery skews it). */
const MIN_SAMPLE = 10;
/**
 * Wall-clock per thread (pace + comments call + images), from real packs:
 * the first full pack took 1717 s for 424 threads with images (~4 s each,
 * the request budget's pacing included).
 */
export const MS_PER_THREAD_IMAGES = 4000;
export const MS_PER_THREAD_TEXT = 2500;

const FEED_LIMIT_OPTIONS = PACK_FEED_LIMITS;
const COMMUNITY_LIMIT_OPTIONS = PACK_COMMUNITY_LIMITS;

export interface PerThreadBytes {
  text: number;
  /** Image bytes per thread when images are included. */
  images: number;
  /** Learned from your last pack (vs. defaults). */
  learned: boolean;
}

/**
 * Average bytes per thread, learned from the measured rows of the current pack
 * (text from every measured row; images only from rows that packed images).
 */
export function bytesPerThread(items: PackedItem[]): PerThreadBytes {
  const measured = items.filter(
    (i) => i.status !== "failed" && typeof i.textBytes === "number",
  );
  const withImages = measured.filter(
    (i) => !i.imagesSkipped && typeof i.imageBytes === "number",
  );
  const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const text =
    measured.length >= MIN_SAMPLE
      ? avg(measured.map((i) => i.textBytes!))
      : DEFAULT_TEXT_BYTES_PER_THREAD;
  const images =
    withImages.length >= MIN_SAMPLE
      ? avg(withImages.map((i) => i.imageBytes!))
      : DEFAULT_IMAGE_BYTES_PER_THREAD;
  return {
    text: Math.round(text),
    images: Math.round(images),
    learned: measured.length >= MIN_SAMPLE,
  };
}

export interface PackEstimate {
  threads: number;
  bytes: number;
  minutes: number;
  /** The budget caps the thread count. */
  capped: boolean;
}

/** Threads → size and time, honouring an optional budget. */
export function estimatePack(args: {
  threads: number;
  includeImages: boolean;
  perThread: PerThreadBytes;
  budgetBytes?: number;
}): PackEstimate {
  const per =
    args.perThread.text + (args.includeImages ? args.perThread.images : 0);
  let threads = Math.max(0, args.threads);
  let capped = false;
  if (args.budgetBytes && per > 0) {
    const fit = Math.floor(args.budgetBytes / per);
    if (fit < threads) {
      threads = fit;
      capped = true;
    }
  }
  const ms = args.includeImages ? MS_PER_THREAD_IMAGES : MS_PER_THREAD_TEXT;
  return {
    threads,
    bytes: threads * per,
    minutes:
      threads === 0 ? 0 : Math.max(1, Math.ceil((threads * ms) / 60_000)),
    capped,
  };
}

/** Largest option ≤ `n` (or the smallest option when none fit). */
function largestFitting(options: readonly number[], n: number): number {
  const fit = options.filter((o) => o <= n);
  return fit.length ? fit[fit.length - 1] : options[0];
}

export interface SmartPlanInput<C extends PackCommunity = PackCommunity> {
  budgetMB: number;
  /**
   * Favorites, best first (pins, then most-visited). Plane Mode passes the
   * auto-included favorites resolved by packCommunities.ts (empty when
   * "Include my frequent communities" is off).
   */
  favorites: C[];
  /** Communities the user hand-picked (kept first). */
  current: C[];
  readLaterCount: number;
  seriesCount: number;
  /**
   * Accounts whose Saved posts pack (each contributes its Saved list): the
   * signed-in accounts when the Saved toggle is on, else 0.
   */
  savedSources: number;
  savedLimit?: number;
  perThread: PerThreadBytes;
}

/**
 * The one-tap "Get ready for a flight" plan: everything you deliberately set
 * aside (Read Later, followed series) always comes, then the budget is split
 * between your home feed and your favorite communities. Saved posts are your
 * reference shelf, not flight reading: they come only when you switched them
 * on, and the plan leaves that toggle alone. Images come along unless the
 * budget can't fit a modest pack with them. Returns a prefs patch — the
 * budget itself is enforced again by the packer at run time.
 */
export function planSmartPack<C extends PackCommunity>(
  input: SmartPlanInput<C>,
): Partial<PackPrefs> & { communities: C[] } {
  const budget = input.budgetMB * MB;
  const fixed =
    input.readLaterCount +
    input.seriesCount +
    input.savedSources * (input.savedLimit ?? 50);
  const withImages = input.perThread.text + input.perThread.images;
  // Images unless they'd squeeze the flexible part under ~60 threads.
  const includeImages = Math.floor(budget / withImages) - fixed >= 60;
  const per = includeImages ? withImages : input.perThread.text;
  const flexible = Math.max(0, Math.floor(budget / per) - fixed);

  // Hand-picked communities first, then favorites, de-duplicated.
  const pool: C[] = [];
  for (const c of [...input.current, ...input.favorites])
    if (!pool.some((p) => p.id === c.id)) pool.push(c);

  const feedShare = pool.length ? Math.floor(flexible / 2) : flexible;
  const communityShare = flexible - feedShare;
  // Two networks share the home snapshot.
  const feedLimit = largestFitting(
    FEED_LIMIT_OPTIONS,
    Math.floor(feedShare / 2),
  );
  const count = Math.min(
    pool.length,
    COMMUNITY_CAP,
    Math.max(pool.length ? 1 : 0, Math.floor(communityShare / 10)),
  );
  const communityLimit = count
    ? largestFitting(
        COMMUNITY_LIMIT_OPTIONS,
        Math.floor(communityShare / count),
      )
    : 25;

  return {
    readLater: true,
    series: true,
    feedSnapshot: true,
    feedLimit,
    communities: pool.slice(0, count),
    communityLimit,
    includeImages,
    budgetMB: input.budgetMB,
  };
}

/**
 * Milliseconds left, from the MEASURED per-thread rate (null until a thread
 * has been fetched). The rate counts only threads actually fetched and the
 * time they took — gathering the list, threads a Continue skips, and time
 * paused in the background don't skew it (they used to: a resumed pack that
 * skipped 80 threads in a second read as nearly done at a blistering rate).
 * `now` past the last report (`at`) counts toward the thread in flight.
 */
export function packEtaMs(
  rate: { fetched?: number; workMs?: number; toFetch?: number; at?: number },
  now?: number,
): number | null {
  const { fetched = 0, workMs = 0, toFetch } = rate;
  if (fetched <= 0 || workMs <= 0 || toFetch === undefined) return null;
  const perThread = workMs / fetched;
  const inFlight =
    now !== undefined && rate.at !== undefined
      ? Math.min(perThread, Math.max(0, now - rate.at))
      : 0;
  return Math.max(0, Math.round(perThread * toFetch - inFlight));
}

/** "about 4 minutes left" / "less than a minute left" (spoken-friendly). */
export function etaLabel(ms: number | null): string | null {
  if (ms === null) return null;
  if (ms < 60_000) return "less than a minute left";
  const mins = Math.round(ms / 60_000);
  return `about ${mins} minute${mins === 1 ? "" : "s"} left`;
}

/** 1.2 GB / 148 MB / 820 KB — decimal-ish rounding a person reads at a glance. */
export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0 KB";
  if (n >= 1000 * MB)
    return `${(n / (1024 * MB)).toFixed(1).replace(/\.0$/, "")} GB`;
  if (n >= MB) return `${Math.round(n / MB)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

/**
 * How fresh a pack is:
 *  - fresh: inside the auto-refresh window (6h);
 *  - aging: under 2 days;
 *  - stale: older;
 *  - old: 6+ days — rows packed before durable pack files (packImages.ts)
 *    lean on iOS's image cache (SDWebImage, 7-day max age), which may start
 *    clearing their images.
 */
export type PackFreshness = "fresh" | "aging" | "stale" | "old" | "incomplete";

export function packFreshness(packedAt: number, now: number): PackFreshness {
  const age = now - packedAt;
  if (age <= PACK_STALE_MS) return "fresh";
  if (age < 2 * DAY) return "aging";
  if (age < 6 * DAY) return "stale";
  return "old";
}

/**
 * A manifest's freshness. A first pack that never finished is "incomplete",
 * never "fresh" — its run started recently, but it's missing most of what
 * was asked for. (An interrupted REFRESH keeps the previous completed pack's
 * age, so it already reads as old as it is.)
 */
export function manifestFreshness(
  manifest: PackManifest,
  now: number,
): PackFreshness {
  if (!manifest.packedAt) return "incomplete";
  return packFreshness(manifest.packedAt, now);
}

/**
 * Whether to delete the pack now under the user's auto-delete choice. Never
 * while offline (a long trip must not lose its pack) or while packing.
 */
export function shouldExpirePack(args: {
  manifest: PackManifest | null;
  expireDays: number;
  now: number;
  online: boolean;
  packing: boolean;
}): boolean {
  const { manifest, expireDays, now, online, packing } = args;
  if (!expireDays || !online || packing) return false;
  if (!manifest || manifest.items.length === 0) return false;
  const at = packContentAt(manifest);
  if (!at) return false;
  return now - at > expireDays * DAY;
}
