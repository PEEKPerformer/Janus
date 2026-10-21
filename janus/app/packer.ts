import type { Comment, Post } from "../core/model";
import {
  subjectFromComment,
  subjectFromPost,
  type AiStrikeSubject,
} from "./aiLensAutoMute";
import type { FeedQuery, SourceAdapter } from "../core/adapter";
import type { TimeWindow } from "../core/capabilities";
import type { PackPrefs, PackSort } from "./packPrefs";
import { parseId, type JanusId, type SourceKind } from "../core/ids";
import { listReadLater } from "./readLater";
import { listAllSeries } from "./threadSeries";
import { resolveSeriesEdition } from "./seriesResolve";
import { COMMENTS_CACHE, commentsCacheKey } from "./contentCaches";
import { communityFeedCacheKey, seedCommunityFeedPage } from "./feedCache";
import {
  beginManifestBatch,
  beginPackSession,
  endManifestBatch,
  finishPackSession,
  getPackedItem,
  isFeedOrigin,
  isPackedSince,
  rowBytes,
  upsertPackedItem,
  savePackedPost,
  type PackedItem,
  type PackOrigin,
  type PackStatus,
  type PackStopReason,
} from "./offlinePack";
import { settlePackImages } from "./packImages";
import { track } from "./analytics";

/**
 * The plane-mode packer. Bulk-warms the stores the app ALREADY reads — the
 * shared comments cache (so PostScreen paints offline through its normal
 * path) — and downloads images into the pack's own durable files
 * (packImages.ts; offline renders resolve a packed URL to its file) — for a
 * chosen scope: the Read Later queue, your Saved posts, the newest edition of
 * every followed thread series, chosen communities, and a snapshot of the home
 * feed. Cross-network by construction: every target routes through
 * `adapterForEntity` on its JanusId, so a Lemmy thread packs exactly like a
 * subreddit's.
 *
 * Refresh-in-place: a run never wipes the previous pack up front. Rows are
 * upserted as they land; only a run that works through its whole list (or
 * hits its size budget) prunes the rows it didn't touch. A run that's stopped,
 * backgrounded or loses signal keeps old + new rows and leaves its session
 * open, so "Continue" (`resume`) picks up where it left off.
 *
 * Pure orchestration over injected effects (prefetch, sleep, clock), so the
 * whole flight-bag flow is testable without a device. Pacing keeps Reddit
 * happy: one API call ~every `paceMs`, with the transport's 429/Retry-After
 * backoff underneath as the hard floor.
 */

const MB = 1024 * 1024;
/** Image bytes assumed per file when the disk cache can't tell us. */
export const EST_BYTES_PER_IMAGE = 120_000;
/** Largest page each source serves (Lemmy rejects limit > 50). */
const SOURCE_PAGE_CAP: Record<string, number> = { reddit: 100, lemmy: 50 };

export interface PackScope {
  readLater: boolean;
  /** Each signed-in account's server-side Saved posts (deps.savedSources). */
  saved?: boolean;
  series: boolean;
  feedSnapshot: boolean;
  /** Specific communities to pack (JanusId + handle), beyond the home feed. */
  communities?: { id: string; handle: string }[];
  /** Posts packed per chosen community. */
  communityLimit?: number;
  /**
   * The listing the feed snapshot and communities pack from (see PackSort).
   * Unset = each feed's own sort: the home feed's default, a community's
   * remembered sort.
   */
  sort?: PackSort;
  /** False = text-only pack (no image prefetch). */
  includeImages?: boolean;
  /**
   * Judge packed text with AI Lens while packing (deps.judgeText required).
   * The pack session is the one place "auto-scan" is honest about its cost —
   * the user already agreed to leave the phone open and working.
   */
  aiScan?: boolean;
  /** Stop adding threads once the pack holds this many bytes (unset = no limit). */
  budgetBytes?: number;
}

/**
 * The PackScope the user's saved prefs describe. Shared by the Plane Mode screen
 * and the background refresher so the two never drift. `aiReady` gates AI Lens
 * scanning on the model actually being loaded. `communities` is the RESOLVED
 * target list (manual picks + auto-included favorites, packCommunities.ts);
 * without it only the manual picks are packed — real pack runs go through
 * `resolvePackScope`, which always passes it.
 */
export function buildPackScope(
  prefs: PackPrefs,
  aiReady: boolean,
  communities: PackScope["communities"] = prefs.communities,
): PackScope {
  return {
    readLater: prefs.readLater,
    saved: prefs.saved,
    series: prefs.series,
    feedSnapshot: prefs.feedSnapshot,
    communities,
    communityLimit: prefs.communityLimit,
    sort: prefs.packSort,
    includeImages: prefs.includeImages,
    aiScan: aiReady && prefs.aiScan,
    budgetBytes: prefs.budgetMB > 0 ? prefs.budgetMB * MB : undefined,
  };
}

export interface PackProgress {
  /** gather = resolving the target list; pack = downloading thread N of M. */
  phase: "gather" | "pack";
  done: number;
  total: number;
  title: string;
  /** Bytes packed so far this run. */
  bytes?: number;
  /**
   * The measured pack rate (drives the live ETA): threads actually fetched
   * this run — not ones skipped on Continue — and the wall time they took,
   * excluding gathering and time paused in the background.
   */
  fetched?: number;
  workMs?: number;
  /** Threads still to fetch (the ones a resume will skip don't count). */
  toFetch?: number;
  /** Clock time this progress was reported (the packer's `now`). */
  at?: number;
}

export interface PackSummary {
  total: number;
  packed: number;
  partial: number;
  failed: number;
  /** The run ended before its list did (see `interrupted` for why). */
  cancelled: boolean;
  /** Why the run ended early (unset when it finished). */
  interrupted?: PackStopReason;
  /** Threads already packed earlier in a resumed session (not re-fetched). */
  skipped: number;
  /** Bytes packed this run (text measured; images measured or estimated). */
  bytes: number;
  /** Images stored this run. */
  images?: number;
  /** The size budget stopped the run (the pack is complete at that size). */
  budgetReached: boolean;
}

/**
 * `pack_completed` / `pack_stopped` for a finished run — counts, size and
 * duration only (no titles, communities or URLs). `auto` = the automatic
 * refresh, not the Plane Mode button.
 */
export function trackPackRun(
  summary: PackSummary,
  durationMs: number,
  auto: boolean,
): void {
  track(summary.cancelled ? "pack_stopped" : "pack_completed", {
    threads: summary.packed,
    partial: summary.partial,
    failed: summary.failed,
    images: summary.images ?? 0,
    mb: Math.round((summary.bytes / MB) * 10) / 10,
    duration_s: Math.round(durationMs / 1000),
    reason: summary.interrupted ?? (summary.budgetReached ? "budget" : "done"),
    auto,
    budget_reached: summary.budgetReached,
  });
}

export interface PackDeps {
  reddit: SourceAdapter;
  lemmy: SourceAdapter;
  adapterForEntity: (e: {
    source: SourceKind;
    instance: string;
  }) => SourceAdapter;
  /** The sort PostScreen will resolve for this post — cache-key parity. */
  resolveSort: (adapter: SourceAdapter, communityId: string) => Promise<string>;
  /**
   * Pull image bytes into expo-image's disk cache (Image.prefetch). Resolving
   * `false` counts as a failure (that's how expo-image reports one).
   */
  prefetchImage: (url: string) => Promise<unknown>;
  /** Size of a prefetched image on disk, or null when unknown. */
  imageBytes?: (url: string) => Promise<number | null>;
  /**
   * Download one image into the pack's DURABLE files for `postId` (see
   * packImages.ts — expo-image's cache evicts after 7 days), resolving with
   * its bytes; rejects on failure. When set, it replaces `prefetchImage`.
   */
  storeImage?: (url: string, postId: string) => Promise<number>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  onProgress?: (p: PackProgress) => void;
  shouldStop?: () => boolean;
  /**
   * Why `shouldStop` fires (recorded on the session). Default "stopped". A
   * function is asked when the stop lands (one run can stop for different
   * reasons — the automatic refresh: backgrounded vs. the user's Stop).
   */
  stopReason?: PackStopReason | (() => PackStopReason);
  /** Connectivity probe: going offline mid-pack ends the run cleanly. */
  isOffline?: () => boolean;
  /** Awaited before each thread — e.g. wait while the app is backgrounded. */
  gate?: () => Promise<void>;
  /** Continue the open (interrupted) session instead of starting a new one. */
  resume?: boolean;
  /** Signed-in adapters whose Saved posts pack when `scope.saved`. */
  savedSources?: SourceAdapter[];
  /** Saved posts per account. */
  savedLimit?: number;
  /**
   * The post sort a community feed opens with (FeedScreen parity), so the
   * packed page can seed the page-1 feed cache under the key it'll read.
   */
  feedSortFor?: (
    adapter: SourceAdapter,
    communityId: string,
  ) => Promise<string>;
  /**
   * The Top/Controversial window a feed opens with (Settings' default — the
   * screen's `topWindow` seed). A windowed community sort fetches and seeds
   * under it, so the seeded page sits at the key the screen reads.
   */
  topTimeWindow?: TimeWindow;
  /** Signed-in account ids — set to seed the page-1 feed cache. */
  accountIds?: readonly string[];
  /** Posts per source in the feed snapshot. */
  feedLimit?: number;
  /** Max gallery images packed per post (thumbnails always pack). */
  galleryCap?: number;
  /** Delay between API-bound steps. */
  paceMs?: number;
  /**
   * AI Lens hook: judge one text on-device (verdicts land in the detector's
   * own cache — nothing to thread back). Failures are swallowed per text.
   */
  judgeText?: (
    text: string,
    subject?: AiStrikeSubject | null,
  ) => Promise<unknown>;
  /** Root comments judged per thread when aiScan is on. */
  aiRootsCap?: number;
}

/**
 * Image URLs worth packing for a post: its thumbnail, every media thumbnail,
 * full-size stills, and gallery images up to the cap. Videos pack only their
 * poster frame — an HLS stream can't be cached as a file.
 */
export function imageUrlsFor(post: Post, galleryCap = 10): string[] {
  const urls: string[] = [];
  const push = (u?: string) => {
    if (u && /^https?:/i.test(u) && !urls.includes(u)) urls.push(u);
  };
  push(post.thumbnail?.thumbnailUrl ?? post.thumbnail?.url);
  let galleryUsed = 0;
  for (const m of post.media) {
    push(m.thumbnailUrl);
    if (m.kind === "image") push(m.url);
    else if (m.kind === "gallery" && galleryUsed < galleryCap) {
      push(m.url);
      galleryUsed++;
    }
  }
  return urls;
}

/** Rough item count for the scope (drives the "~N items · ~M min" estimate). */
export function estimatePackTotal(
  scope: PackScope,
  feedLimit = 50,
  opts: { savedSources?: number; savedLimit?: number } = {},
): number {
  let n = 0;
  if (scope.readLater) n += listReadLater().length;
  if (scope.saved) n += (opts.savedSources ?? 0) * (opts.savedLimit ?? 50);
  if (scope.series) n += listAllSeries().length;
  n += (scope.communities?.length ?? 0) * (scope.communityLimit ?? 25);
  if (scope.feedSnapshot) n += feedLimit * 2;
  return n;
}

/**
 * Up to `limit` posts from one listing, paging at the source's cap — a single
 * `limit: 100` request is rejected by Lemmy (max 50), which used to sink the
 * whole Lemmy side of a 100-post snapshot.
 */
export async function fetchPostsUpTo(
  adapter: SourceAdapter,
  query: FeedQuery,
  limit: number,
  pace: () => Promise<void> = async () => {},
): Promise<{ items: Post[]; nextCursor?: string | number }> {
  const cap = SOURCE_PAGE_CAP[adapter.source] ?? 50;
  const items: Post[] = [];
  let cursor: string | number | undefined;
  while (items.length < limit) {
    const page = await adapter.getFeed(query, {
      limit: Math.min(cap, limit - items.length),
      ...(cursor !== undefined ? { cursor } : {}),
    });
    items.push(...page.items);
    cursor = page.nextCursor as string | number | undefined;
    if (cursor === undefined || page.items.length === 0) break;
    if (items.length < limit) await pace();
  }
  return { items: items.slice(0, limit), nextCursor: cursor };
}

/** One listing a pack fetches: a feed sort plus its window, if it takes one. */
export interface PackListing {
  sort: string;
  timeWindow?: TimeWindow;
}

/** The listings a pack sort fetches, in order (Mix: Top this week, then Hot). */
export function packListings(sort: PackSort): PackListing[] {
  switch (sort) {
    case "hot":
      return [{ sort: "hot" }];
    case "topDay":
      return [{ sort: "top", timeWindow: "day" }];
    case "topWeek":
      return [{ sort: "top", timeWindow: "week" }];
    case "mix":
      return [{ sort: "top", timeWindow: "week" }, { sort: "hot" }];
  }
}

/**
 * Up to `limit` posts across `listings`, split evenly (the first takes any
 * remainder), one page result per listing.
 */
async function fetchListings(
  adapter: SourceAdapter,
  query: FeedQuery,
  listings: PackListing[],
  limit: number,
  pace: () => Promise<void>,
): Promise<{ items: Post[]; nextCursor?: string | number }[]> {
  const each = Math.floor(limit / listings.length);
  const pages: { items: Post[]; nextCursor?: string | number }[] = [];
  for (const [i, l] of listings.entries()) {
    const n = i === 0 ? limit - each * (listings.length - 1) : each;
    if (n <= 0) continue;
    if (i > 0) await pace();
    pages.push(
      await fetchPostsUpTo(
        adapter,
        {
          ...query,
          sort: l.sort,
          ...(l.timeWindow ? { timeWindow: l.timeWindow } : {}),
        },
        n,
        pace,
      ),
    );
  }
  return pages;
}

/**
 * Round-robin the listings' posts (so neither half of a Mix crowds the top
 * of the offline feed), keeping the first copy of a post in more than one.
 */
export function interleavePosts(lists: Post[][]): Post[] {
  const out: Post[] = [];
  const seen = new Set<string>();
  const longest = Math.max(0, ...lists.map((l) => l.length));
  for (let i = 0; i < longest; i++)
    for (const list of lists) {
      const post = list[i];
      if (!post) continue;
      const k = post.dedupKey ?? post.id;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(post);
    }
  return out;
}

interface PackTarget {
  post: Post;
  origin: PackOrigin;
  /** Saved posts: whose Saved list (logout removes them). */
  account?: string;
  /** Also gathered from a feed (see PackedItem.inFeed). */
  inFeed?: boolean;
}

const isPost = (x: Post | Comment): x is Post =>
  typeof (x as Post).title === "string" && Array.isArray((x as Post).media);

/** A gather step that failed: its old rows are kept, not pruned. */
type FailedGather = (row: PackedItem) => boolean;

async function collectTargets(
  scope: PackScope,
  deps: Required<Pick<PackDeps, "sleep" | "paceMs" | "feedLimit" | "now">> &
    PackDeps,
): Promise<{
  targets: PackTarget[];
  unreachable: number;
  keepStale: FailedGather[];
}> {
  const targets: PackTarget[] = [];
  const keepStale: FailedGather[] = [];
  let unreachable = 0;
  const stopped = () => deps.shouldStop?.() === true;
  const gather = (title: string) =>
    deps.onProgress?.({
      phase: "gather",
      done: targets.length,
      total: 0,
      title,
    });

  if (scope.readLater) {
    for (const entry of listReadLater()) {
      if (stopped()) break;
      gather(entry.title);
      try {
        const parts = parseId(entry.id as JanusId);
        const adapter = deps.adapterForEntity({
          source: parts.source as SourceKind,
          instance: parts.instance,
        });
        targets.push({
          post: await adapter.getPost(entry.id as JanusId),
          origin: "readLater",
        });
      } catch {
        unreachable++;
        const prior = getPackedItem(entry.id);
        if (prior && prior.status !== "failed") {
          // Still on the list — keep the copy we have rather than losing it
          // to a transient failure.
          upsertPackedItem({ ...prior, packedAt: deps.now() });
        } else {
          upsertPackedItem({
            id: entry.id,
            title: entry.title,
            community: entry.community,
            source: entry.source,
            commentCount: entry.commentCount,
            origin: "readLater",
            status: "failed",
            packedAt: deps.now(),
          });
        }
      }
      await deps.sleep(deps.paceMs);
    }
  }

  if (scope.saved) {
    for (const adapter of deps.savedSources ?? []) {
      if (stopped()) break;
      gather("your saved posts");
      try {
        const page = await adapter.getUserContent(adapter.account.id, "saved", {
          limit: deps.savedLimit ?? 50,
        });
        for (const item of page.items)
          if (isPost(item))
            targets.push({
              post: item,
              origin: "saved",
              account: adapter.account.id,
            });
      } catch {
        unreachable++;
        keepStale.push(
          (r) => r.origin === "saved" && r.source === adapter.source,
        );
      }
      await deps.sleep(deps.paceMs);
    }
  }

  if (scope.series) {
    for (const series of listAllSeries()) {
      if (stopped()) break;
      gather(series.label);
      try {
        const parts = parseId(series.communityId as JanusId);
        const adapter = deps.adapterForEntity({
          source: parts.source as SourceKind,
          instance: parts.instance,
        });
        // Same resolution as comment watches: newest post in the community
        // whose title normalizes into this series.
        const newest = await resolveSeriesEdition(
          adapter,
          series.communityId,
          series.label,
          series.seriesKey,
        );
        if (newest) targets.push({ post: newest, origin: "series" });
      } catch {
        unreachable++;
        keepStale.push(
          (r) => r.origin === "series" && r.communityId === series.communityId,
        );
      }
      await deps.sleep(deps.paceMs);
    }
  }

  if (scope.communities?.length) {
    for (const c of scope.communities) {
      if (stopped()) break;
      gather(c.handle);
      try {
        const parts = parseId(c.id as JanusId);
        const adapter = deps.adapterForEntity({
          source: parts.source as SourceKind,
          instance: parts.instance,
        });
        // The sort the community screen opens with.
        const sort =
          (await deps.feedSortFor?.(adapter, c.id).catch(() => "")) ||
          adapter.capabilities.sorts.feed[0]?.id;
        // Top/Controversial compose with a window (useFeedSort parity: the
        // screen seeds it from Settings). Without it the fetch and the seeded
        // key would both miss what the screen asks for.
        const timeWindow = adapter.capabilities.sorts.feed.find(
          (s) => s.id === sort,
        )?.needsTimeWindow
          ? (deps.topTimeWindow ?? "day")
          : undefined;
        const listings = scope.sort
          ? packListings(scope.sort)
          : [{ sort, timeWindow }];
        const pages = await fetchListings(
          adapter,
          { communityId: c.id as JanusId },
          listings,
          scope.communityLimit ?? 25,
          () => deps.sleep(deps.paceMs),
        );
        for (const post of interleavePosts(pages.map((p) => p.items)))
          targets.push({ post, origin: "community" });
        // Seed the page-1 feed cache under the key the community screen
        // reads, so it opens instantly after landing (and offline) — only
        // when what was fetched IS that page (one listing, the screen's sort).
        if (
          deps.accountIds &&
          sort &&
          listings.length === 1 &&
          listings[0].sort === sort &&
          listings[0].timeWindow === timeWindow
        )
          seedCommunityFeedPage(
            communityFeedCacheKey({
              accountIds: deps.accountIds,
              communityId: c.id,
              sort,
              timeWindow,
            }),
            pages[0],
            deps.now(),
          );
      } catch {
        unreachable++;
        keepStale.push(
          (r) => r.origin === "community" && r.communityId === c.id,
        );
      }
      await deps.sleep(deps.paceMs);
    }
  }

  if (scope.feedSnapshot && !stopped()) {
    for (const adapter of [deps.reddit, deps.lemmy]) {
      if (stopped()) break;
      gather("your feed");
      try {
        // Mirrors feedSources' "subscribed" mode per source.
        const listingType = adapter.source === "reddit" ? "home" : "Subscribed";
        const listings = scope.sort
          ? packListings(scope.sort)
          : [{ sort: adapter.capabilities.sorts.feed[0]?.id ?? "hot" }];
        const pages = await fetchListings(
          adapter,
          { listingType },
          listings,
          deps.feedLimit,
          () => deps.sleep(deps.paceMs),
        );
        for (const post of interleavePosts(pages.map((p) => p.items)))
          targets.push({ post, origin: "feed" });
      } catch {
        unreachable++;
        keepStale.push(
          (r) => r.origin === "feed" && r.source === adapter.source,
        );
      }
      await deps.sleep(deps.paceMs);
    }
  }

  // De-dupe: a read-later thread also in the feed packs once (under the
  // earlier, more intentional origin). dedupKey folds federated echoes too.
  // The kept copy remembers it was ALSO gathered from a feed, so the offline
  // home feed still shows it (packedFeedPage skips Saved/Read Later rows).
  const seen = new Map<string, PackTarget>();
  const deduped = targets.filter((t) => {
    const k = t.post.dedupKey ?? t.post.id;
    const kept = seen.get(k);
    if (kept) {
      if (isFeedOrigin(t.origin)) kept.inFeed = true;
      return false;
    }
    seen.set(k, t);
    return true;
  });
  return { targets: deduped, unreachable, keepStale };
}

export async function runPack(
  scope: PackScope,
  deps: PackDeps,
): Promise<PackSummary> {
  const sleep =
    deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = deps.now ?? Date.now;
  const full = {
    ...deps,
    sleep,
    now,
    paceMs: deps.paceMs ?? 600,
    feedLimit: deps.feedLimit ?? 50,
  };
  const stopped = () => deps.shouldStop?.() === true;
  const stopWhy = (): PackStopReason =>
    (typeof deps.stopReason === "function"
      ? deps.stopReason()
      : deps.stopReason) ?? "stopped";

  const sessionStart = beginPackSession(now(), { resume: deps.resume });
  // From here the manifest is written per thread: coalesce (offlinePack).
  beginManifestBatch();
  try {
    return await packTargets(scope, deps, full, sessionStart, stopped, stopWhy);
  } finally {
    endManifestBatch();
  }
}

async function packTargets(
  scope: PackScope,
  deps: PackDeps,
  full: Required<Pick<PackDeps, "sleep" | "paceMs" | "feedLimit" | "now">> &
    PackDeps,
  sessionStart: number,
  stopped: () => boolean,
  stopWhy: () => PackStopReason,
): Promise<PackSummary> {
  const { now, sleep } = full;
  const { targets, unreachable, keepStale } = await collectTargets(scope, full);
  // A stop during gathering cuts the target list short: the run is
  // interrupted, never "complete" — a complete run prunes every row it
  // didn't touch, which would wipe the pack (an early Stop, or backgrounding
  // a background refresh, before the first thread was gathered).
  const gatherCut = stopped();

  const summary: PackSummary = {
    total: targets.length,
    packed: 0,
    partial: 0,
    failed: unreachable,
    cancelled: false,
    skipped: 0,
    bytes: 0,
    images: 0,
    budgetReached: false,
  };
  let reason: PackStopReason | undefined = gatherCut ? stopWhy() : undefined;

  // The live ETA's rate: only threads actually fetched, timed from the first
  // one (gathering excluded), minus time parked at the gate (backgrounded).
  const willSkip = (id: string) =>
    !!deps.resume && isPackedSince(id, sessionStart);
  let toFetch = gatherCut
    ? 0
    : targets.filter((t) => !willSkip(t.post.id)).length;
  let fetched = 0;
  let workStart: number | null = null;
  let pausedMs = 0;
  const rate = () => ({
    fetched,
    workMs: workStart === null ? 0 : Math.max(0, now() - workStart - pausedMs),
    toFetch,
    at: now(),
  });

  let done = 0;
  for (const target of gatherCut ? [] : targets) {
    if (deps.gate) {
      const parked = now();
      await deps.gate();
      if (workStart !== null) pausedMs += now() - parked;
    }
    if (stopped()) {
      reason = stopWhy();
      break;
    }
    if (deps.isOffline?.()) {
      // Signal's gone (boarding): stop cleanly rather than overwrite good
      // rows with comment-less "partial" ones.
      reason = "offline";
      break;
    }
    if (scope.budgetBytes && summary.bytes >= scope.budgetBytes) {
      summary.budgetReached = true;
      break;
    }
    const { post, origin, account, inFeed } = target;
    if (willSkip(post.id)) {
      // Landed before the interruption — don't fetch it twice.
      summary.skipped++;
      summary.bytes += rowBytes(getPackedItem(post.id)!);
      done++;
      continue;
    }
    if (workStart === null) workStart = now();
    deps.onProgress?.({
      phase: "pack",
      done,
      total: targets.length,
      title: post.title,
      bytes: summary.bytes,
      ...rate(),
    });

    const parts = parseId(post.id as JanusId);
    const adapter = deps.adapterForEntity({
      source: parts.source as SourceKind,
      instance: parts.instance,
    });

    let status: PackStatus = "packed";
    savePackedPost(post);
    let textBytes = JSON.stringify(post).length;
    let packedSort: string | undefined;
    let commentsPacked: number | undefined;
    // `subject` lets a pack-time verdict count toward AI Lens auto-mute
    // (opt-in; the mute is local, so it applies offline just the same).
    const judge = async (text?: string, subject?: AiStrikeSubject | null) => {
      if (!scope.aiScan || !deps.judgeText) return;
      if (!text?.trim() || stopped()) return;
      try {
        await deps.judgeText(text, subject);
      } catch {
        /* judging is best-effort garnish on the pack */
      }
    };
    await judge(post.body?.text, subjectFromPost(post));
    try {
      const sort = await deps.resolveSort(adapter, post.community.id);
      const page = await adapter.getComments(post.id as JanusId, {
        sort: sort || undefined,
        limit: 100,
      });
      COMMENTS_CACHE.write(
        commentsCacheKey(post.source, post.id, sort),
        page,
        now(),
      );
      packedSort = sort;
      commentsPacked = page.items.length;
      textBytes += JSON.stringify(page).length;
      if (scope.aiScan && deps.judgeText) {
        // Pre-judge the thread's highest-leverage comments so the pack opens
        // with chips (and the user's policy) already applied, fully offline.
        const roots = page.items
          .filter((c) => !c.parentId)
          .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
          .slice(0, deps.aiRootsCap ?? 10);
        for (const c of roots) await judge(c.body?.text, subjectFromComment(c));
      }
    } catch {
      status = "partial";
      // The fetch failed, but an earlier pack's page may still be in the
      // comments cache: keep pointing at it rather than losing the row's
      // sort hint (and with it, the offline thread).
      const prior = getPackedItem(post.id);
      if (prior?.sort !== undefined) {
        packedSort = prior.sort;
        commentsPacked = prior.commentsPacked;
      }
    }
    let imagesPacked = 0;
    let imagesFailed = 0;
    let imageBytes = 0;
    const stored: string[] = [];
    let imagesInterrupted = false;
    let imagesBudgetCut = false;
    if (scope.includeImages !== false) {
      for (const url of imageUrlsFor(post, full.galleryCap ?? 10)) {
        if (stopped()) {
          imagesInterrupted = true;
          break;
        }
        // Checked before EVERY image, not just per thread: one big gallery
        // used to blow straight through the budget. The overshoot is now at
        // most the one image in flight.
        if (
          scope.budgetBytes &&
          summary.bytes + textBytes + imageBytes >= scope.budgetBytes
        ) {
          imagesBudgetCut = true;
          break;
        }
        try {
          let measured: number | null;
          if (deps.storeImage) {
            measured = await deps.storeImage(url, post.id);
            stored.push(url);
          } else {
            if ((await deps.prefetchImage(url)) === false)
              throw new Error("prefetch failed");
            measured = deps.imageBytes
              ? await deps.imageBytes(url).catch(() => null)
              : null;
          }
          imagesPacked++;
          imageBytes +=
            typeof measured === "number" && measured > 0
              ? measured
              : EST_BYTES_PER_IMAGE;
        } catch {
          imagesFailed++;
          if (status === "packed") status = "partial";
        }
      }
    }
    // The post now owns exactly the files that landed this run: drop any it
    // owned before (a changed gallery, a text-only re-pack). An interrupted
    // image loop keeps the old ones — they may be the only copies.
    if (deps.storeImage && !imagesInterrupted)
      settlePackImages(post.id, stored);
    // Cut off mid-images: not fully packed, so "Continue" re-packs it.
    if (imagesInterrupted && status === "packed") status = "partial";
    // Out of room mid-gallery: what landed is kept, the row says it's partial.
    if (imagesBudgetCut) {
      if (status === "packed") status = "partial";
      summary.budgetReached = true;
    }

    upsertPackedItem({
      id: post.id,
      title: post.title,
      community: post.community.handle,
      source: post.source,
      commentCount: post.commentCount,
      origin,
      status,
      packedAt: now(),
      communityId: post.community.id,
      sort: packedSort,
      commentsPacked,
      imagesPacked,
      imagesFailed,
      imagesSkipped: scope.includeImages === false,
      ...(imagesBudgetCut ? { imagesBudgetCut: true } : {}),
      textBytes,
      imageBytes,
      ...(account ? { account } : {}),
      ...(inFeed ? { inFeed: true } : {}),
    });
    summary.bytes += textBytes + imageBytes;
    summary.images = (summary.images ?? 0) + imagesPacked;
    if (status === "packed") summary.packed++;
    else summary.partial++;

    done++;
    fetched++;
    toFetch = Math.max(0, toFetch - 1);
    deps.onProgress?.({
      phase: "pack",
      done,
      total: targets.length,
      title: post.title,
      bytes: summary.bytes,
      ...rate(),
    });
    if (imagesInterrupted) {
      // The stop landed inside this thread's images: the run is interrupted
      // (even on the last thread), never a "complete" run that prunes.
      reason = stopWhy();
      break;
    }
    // The budget ran out inside this thread's images: the pack is full.
    if (imagesBudgetCut) break;
    if (done < targets.length) await sleep(full.paceMs);
  }

  if (reason) {
    summary.cancelled = true;
    summary.interrupted = reason;
  }
  finishPackSession(now(), {
    complete: !reason,
    reason,
    keep: (row) => keepStale.some((k) => k(row)),
  });
  return summary;
}
