import type { Comment, MediaItem, Post } from "../core/model";
import {
  subjectFromComment,
  subjectFromPost,
  type AiStrikeSubject,
} from "./aiLensAutoMute";
import type { FeedQuery, SourceAdapter } from "../core/adapter";
import type { TimeWindow } from "../core/capabilities";
import { RateLimitError } from "../core/errors";
import { packRenditionUrl } from "../core/mediaRenditions";
import type { PackPrefs, PackSort } from "./packPrefs";
import {
  originName,
  parseId,
  type JanusId,
  type SourceKind,
} from "../core/ids";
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
  /**
   * Set while the run waits out a rate limit: when it resumes (the packer's
   * clock) and who asked it to slow down ("Reddit", a Lemmy host).
   */
  waitUntil?: number;
  waitingOn?: string;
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
  /** `interrupted === "rateLimited"`: who limited it ("Reddit", a Lemmy host). */
  rateLimitedBy?: string;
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
  storeImage?: (
    url: string,
    postId: string,
    /** The full-size URL `url` is a smaller copy of (see packImageTargets). */
    original?: string,
  ) => Promise<number>;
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
  /**
   * On a rate limit: "wait" it out — paused with a countdown, then the same
   * request again (the manual pack: you're watching it) — or "stop" the run
   * as interrupted (the automatic refresh: a later check continues it).
   * Either way nothing is marked missing for it. Default "wait".
   */
  onRateLimit?: "wait" | "stop";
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
   * The Top/Controversial window a feed opens with (Settings' default). A
   * windowed community sort fetches and seeds under it, so the seeded page
   * sits at the key the screen reads.
   */
  topTimeWindow?: TimeWindow;
  /** The window remembered for a community; it beats `topTimeWindow`. */
  feedWindowFor?: (communityId: string) => Promise<TimeWindow | undefined>;
  /** Signed-in account ids — set to seed the page-1 feed cache. */
  accountIds?: readonly string[];
  /**
   * A post the user's filters keep out of feeds (muted, a filtered keyword,
   * hidden NSFW). Asked of posts from the home feed and from communities, so
   * a pack doesn't spend its size on threads the offline feed won't show.
   * Read Later, Saved and followed series are the user's own picks and are
   * never asked. `pickedCommunity`: the post is in a community the pack was
   * told to include, whose own mute shouldn't empty it.
   */
  exclude?: (post: Post, where: { pickedCommunity: boolean }) => boolean;
  /** Posts per source in the feed snapshot. */
  feedLimit?: number;
  /** Max gallery images packed per post (thumbnails always pack). */
  galleryCap?: number;
  /** The pictures a post's text draws, which pack up to the same cap. */
  bodyImages?: (markdown: string) => PackImageTarget[];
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

/** One image a pack downloads. */
export interface PackImageTarget {
  url: string;
  /**
   * The original this is a smaller copy of ({@link packRenditionUrl}):
   * offline, a render asking for the original gets this file.
   */
  original?: string;
}

/**
 * Images worth packing for a post: its thumbnail, every media thumbnail,
 * stills, and gallery images up to the cap. Stills pack screen-sized
 * (`original` names the full-size URL they stand in for). Videos pack only
 * their poster frame — an HLS stream can't be cached as a file. `inText`: the
 * pictures its text draws (deps.bodyImages), which take the same cap.
 */
export function packImageTargets(
  post: Post,
  galleryCap = 10,
  inText: PackImageTarget[] = [],
): PackImageTarget[] {
  const out: PackImageTarget[] = [];
  const http = (u?: string): u is string => !!u && /^https?:/i.test(u);
  const push = (u?: string) => {
    if (http(u) && !out.some((t) => t.url === u)) out.push({ url: u });
  };
  const pushStill = (m: MediaItem) => {
    if (!http(m.url)) return;
    const url = packRenditionUrl(m);
    if (url === m.url || !http(url)) return push(m.url);
    const seen = out.find((t) => t.url === url);
    if (!seen) out.push({ url, original: m.url });
    else seen.original ??= m.url;
  };
  // Lemmy sends an image post's own URL as its thumbnail. The packed still
  // answers for it (see `original`), so don't download the full-size file too.
  const pushThumb = (m: MediaItem) => {
    if (m.kind !== "image" || m.thumbnailUrl !== m.url) push(m.thumbnailUrl);
  };
  if (post.thumbnail?.thumbnailUrl) pushThumb(post.thumbnail);
  else push(post.thumbnail?.url);
  let galleryUsed = 0;
  for (const m of post.media) {
    pushThumb(m);
    if (m.kind === "image") pushStill(m);
    else if (m.kind === "gallery" && galleryUsed < galleryCap) {
      pushStill(m);
      galleryUsed++;
    }
  }
  for (const pic of inText.slice(0, galleryCap)) {
    const whole = pic.original ?? pic.url;
    // Not twice, when the text shows the post's own picture again.
    if (!out.some((t) => t.url === pic.url || (t.original ?? t.url) === whole))
      out.push(pic);
  }
  return out;
}

/** The URLs {@link packImageTargets} downloads. */
export function imageUrlsFor(post: Post, galleryCap = 10): string[] {
  return packImageTargets(post, galleryCap).map((t) => t.url);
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
 * Some posts may turn out to be excluded, so a page asks for this many more
 * than it's short of: they ride along for free, where replacing even one
 * afterwards is a whole request.
 */
const EXCLUDE_SPARE = 10;
/** Smallest page asked for with exclusions. */
const EXCLUDE_MIN_PAGE = 25;
/** A listing this close to its limit isn't worth another request. */
const EXCLUDE_SHORT_OK = 0.2;
/** Pages past the usual number a listing may cost to replace excluded posts. */
const EXCLUDE_EXTRA_PAGES = 1;

export interface PackPage {
  /** The posts to pack. */
  items: Post[];
  /** The listing as the server sent it, excluded posts and all. */
  raw: Post[];
  nextCursor?: string | number;
}

/**
 * Up to `limit` posts from one listing, paging at the source's cap — a single
 * `limit: 100` request is rejected by Lemmy (max 50), which used to sink the
 * whole Lemmy side of a 100-post snapshot. Posts `exclude` turns down don't
 * count toward the limit: spare ones come along to stand in for them, and if
 * that leaves the listing well short, one more page is read.
 */
export async function fetchPostsUpTo(
  adapter: SourceAdapter,
  query: FeedQuery,
  limit: number,
  pace: () => Promise<void> = async () => {},
  exclude?: (post: Post) => boolean,
): Promise<PackPage> {
  const cap = SOURCE_PAGE_CAP[adapter.source] ?? 50;
  const raw: Post[] = [];
  const items: Post[] = [];
  let cursor: string | number | undefined;
  let extraPages = 0;
  while (items.length < limit) {
    const want = limit - items.length;
    // Short only because of exclusions: that's a page this listing wouldn't
    // have cost otherwise.
    if (
      raw.length >= limit &&
      (want <= limit * EXCLUDE_SHORT_OK || ++extraPages > EXCLUDE_EXTRA_PAGES)
    )
      break;
    const page = await adapter.getFeed(query, {
      limit: Math.min(
        cap,
        exclude ? Math.max(want + EXCLUDE_SPARE, EXCLUDE_MIN_PAGE) : want,
      ),
      ...(cursor !== undefined ? { cursor } : {}),
    });
    raw.push(...page.items);
    items.push(
      ...(exclude ? page.items.filter((p) => !exclude(p)) : page.items),
    );
    cursor = page.nextCursor as string | number | undefined;
    if (cursor === undefined || page.items.length === 0) break;
    if (items.length < limit) await pace();
  }
  return { items: items.slice(0, limit), raw, nextCursor: cursor };
}

/**
 * The longest single rate-limit wait a pack sits through (Reddit's window is
 * 10 minutes); a server asking for longer ends the run as interrupted.
 */
export const MAX_RATE_LIMIT_WAIT_MS = 10 * 60_000;
/** Waits in a row on one request before the run ends as rate-limited. */
export const MAX_RATE_LIMIT_WAITS = 3;
/** The wait when a rate limit doesn't say how long. */
const DEFAULT_RATE_LIMIT_WAIT_MS = 60_000;

/**
 * The run ends mid-request: a rate limit it won't wait out, or a stop / lost
 * signal during the wait. Never counted as a missing thread.
 */
class PackCut extends Error {
  constructor(
    readonly reason: PackStopReason,
    readonly by?: string,
  ) {
    super(reason);
  }
}

/** Who a rate limit came from, in the words the UI shows. */
const serverName = (adapter: SourceAdapter): string => originName(adapter);

/** Runs one request, waiting out (or ending the run on) a rate limit. */
type RateLimitGuard = <T>(
  adapter: SourceAdapter,
  fetch: () => Promise<T>,
) => Promise<T>;

/** Everything a run's steps share: the deps with defaults filled in. */
type PackRun = PackDeps &
  Required<
    Pick<PackDeps, "sleep" | "paceMs" | "feedLimit" | "now" | "onProgress">
  > & { guard: RateLimitGuard };

/**
 * The run's rate-limit guard. A RateLimitError — a real 429, or the request
 * budget declining to send (RequestDeferredError: nothing hit the network) —
 * used to fail the thread as "partial", so a pack that ran into the limit
 * raced through the rest of its list leaving comment-less rows and still
 * called itself complete. Now it waits for the window (the error's
 * retryAfterSeconds), reporting a countdown, and asks again; Stop and lost
 * signal still land within a second. `waitedMs` totals the time spent waiting
 * (kept out of the ETA's rate).
 */
function rateLimitGuard(
  full: Omit<PackRun, "guard">,
  stopped: () => boolean,
  stopWhy: () => PackStopReason,
  lastProgress: () => PackProgress | null,
): { guard: RateLimitGuard; waitedMs: () => number } {
  let waitedMs = 0;
  const guard: RateLimitGuard = async (adapter, fetch) => {
    for (let waits = 0; ; waits++) {
      try {
        return await fetch();
      } catch (e) {
        if (!(e instanceof RateLimitError)) throw e;
        const by = serverName(adapter);
        const ms =
          e.retryAfterSeconds !== undefined
            ? Math.max(1000, e.retryAfterSeconds * 1000)
            : DEFAULT_RATE_LIMIT_WAIT_MS;
        if (
          full.onRateLimit === "stop" ||
          waits >= MAX_RATE_LIMIT_WAITS ||
          ms > MAX_RATE_LIMIT_WAIT_MS
        )
          throw new PackCut("rateLimited", by);
        const base = lastProgress() ?? {
          phase: "gather" as const,
          done: 0,
          total: 0,
          title: "",
        };
        full.onProgress({
          ...base,
          waitUntil: full.now() + ms,
          waitingOn: by,
        });
        for (let left = ms; left > 0; left -= 1000) {
          if (stopped()) throw new PackCut(stopWhy());
          if (full.isOffline?.()) throw new PackCut("offline");
          await full.sleep(Math.min(1000, left));
        }
        waitedMs += ms;
        full.onProgress(base);
      }
    }
  };
  return { guard, waitedMs: () => waitedMs };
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
  guard: RateLimitGuard,
  exclude?: (post: Post) => boolean,
): Promise<PackPage[]> {
  const each = Math.floor(limit / listings.length);
  const pages: PackPage[] = [];
  for (const [i, l] of listings.entries()) {
    const n = i === 0 ? limit - each * (listings.length - 1) : each;
    if (n <= 0) continue;
    if (i > 0) await pace();
    pages.push(
      await guard(adapter, () =>
        fetchPostsUpTo(
          adapter,
          {
            ...query,
            sort: l.sort,
            ...(l.timeWindow ? { timeWindow: l.timeWindow } : {}),
          },
          n,
          pace,
          exclude,
        ),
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
  deps: PackRun,
): Promise<{
  targets: PackTarget[];
  unreachable: number;
  keepStale: FailedGather[];
}> {
  const targets: PackTarget[] = [];
  const keepStale: FailedGather[] = [];
  let unreachable = 0;
  const stopped = () => deps.shouldStop?.() === true;
  const { exclude } = deps;
  const excludeIn = (pickedCommunity: boolean) =>
    exclude && ((p: Post) => exclude(p, { pickedCommunity }));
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
          post: await deps.guard(adapter, () =>
            adapter.getPost(entry.id as JanusId),
          ),
          origin: "readLater",
        });
      } catch (e) {
        if (e instanceof PackCut) throw e;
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
        const page = await deps.guard(adapter, () =>
          adapter.getUserContent(adapter.account.id, "saved", {
            limit: deps.savedLimit ?? 50,
          }),
        );
        for (const item of page.items)
          if (isPost(item))
            targets.push({
              post: item,
              origin: "saved",
              account: adapter.account.id,
            });
      } catch (e) {
        if (e instanceof PackCut) throw e;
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
        const newest = await deps.guard(adapter, () =>
          resolveSeriesEdition(
            adapter,
            series.communityId,
            series.label,
            series.seriesKey,
          ),
        );
        if (newest) targets.push({ post: newest, origin: "series" });
      } catch (e) {
        if (e instanceof PackCut) throw e;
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
        // community's remembered one, else Settings'). Without it the fetch
        // and the seeded key would both miss what the screen asks for.
        const timeWindow = adapter.capabilities.sorts.feed.find(
          (s) => s.id === sort,
        )?.needsTimeWindow
          ? ((await deps.feedWindowFor?.(c.id).catch(() => undefined)) ??
            deps.topTimeWindow ??
            "day")
          : undefined;
        // A Hacker News section has one order: a mix would be the same list
        // twice, and half a pack.
        const listings =
          scope.sort && adapter.source !== "hn"
            ? packListings(scope.sort)
            : [{ sort, timeWindow }];
        const pages = await fetchListings(
          adapter,
          { communityId: c.id as JanusId },
          listings,
          scope.communityLimit ?? 25,
          () => deps.sleep(deps.paceMs),
          deps.guard,
          excludeIn(true),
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
            // Unfiltered: the screen applies the filters itself, and they
            // can change while the page is cached.
            { items: pages[0].raw, nextCursor: pages[0].nextCursor },
            deps.now(),
          );
      } catch (e) {
        if (e instanceof PackCut) throw e;
        unreachable++;
        keepStale.push(
          (r) =>
            r.origin === "community" &&
            // Hacker News posts all say "front page", whichever list had them.
            (r.communityId === c.id ||
              (r.source === "hn" && c.id.startsWith("hn:"))),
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
          deps.guard,
          excludeIn(false),
        );
        for (const post of interleavePosts(pages.map((p) => p.items)))
          targets.push({ post, origin: "feed" });
      } catch (e) {
        if (e instanceof PackCut) throw e;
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
  // The latest progress, so a rate-limit wait can re-report it with its
  // countdown.
  let last: PackProgress | null = null;
  const base = {
    ...deps,
    sleep,
    now,
    paceMs: deps.paceMs ?? 600,
    feedLimit: deps.feedLimit ?? 50,
    onProgress: (p: PackProgress) => {
      if (p.waitUntil === undefined) last = p;
      deps.onProgress?.(p);
    },
  };
  const stopped = () => deps.shouldStop?.() === true;
  const stopWhy = (): PackStopReason =>
    (typeof deps.stopReason === "function"
      ? deps.stopReason()
      : deps.stopReason) ?? "stopped";
  const { guard, waitedMs } = rateLimitGuard(
    base,
    stopped,
    stopWhy,
    () => last,
  );
  const full: PackRun = { ...base, guard };

  const sessionStart = beginPackSession(now(), { resume: deps.resume });
  // From here the manifest is written per thread: coalesce (offlinePack).
  beginManifestBatch();
  try {
    return await packTargets(
      scope,
      deps,
      full,
      sessionStart,
      stopped,
      stopWhy,
      waitedMs,
    );
  } finally {
    endManifestBatch();
  }
}

async function packTargets(
  scope: PackScope,
  deps: PackDeps,
  full: PackRun,
  sessionStart: number,
  stopped: () => boolean,
  stopWhy: () => PackStopReason,
  waitedMs: () => number,
): Promise<PackSummary> {
  const { now, sleep } = full;
  // A rate limit the run won't wait out (or a stop during the wait) ends
  // gathering early.
  let cut: PackCut | undefined;
  const collected = await collectTargets(scope, full).catch((e: unknown) => {
    if (!(e instanceof PackCut)) throw e;
    cut = e;
    return { targets: [], unreachable: 0, keepStale: [] };
  });
  const { targets, unreachable, keepStale } = collected;
  // A stop during gathering cuts the target list short: the run is
  // interrupted, never "complete" — a complete run prunes every row it
  // didn't touch, which would wipe the pack (an early Stop, or backgrounding
  // a background refresh, before the first thread was gathered).
  const gatherCut = !!cut || stopped();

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
  let reason: PackStopReason | undefined = gatherCut
    ? (cut?.reason ?? stopWhy())
    : undefined;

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
  // Rate-limit waits before the first thread (gathering) aren't work time.
  let waitedBeforeWork = 0;
  const rate = () => ({
    fetched,
    workMs:
      workStart === null
        ? 0
        : Math.max(
            0,
            now() - workStart - pausedMs - (waitedMs() - waitedBeforeWork),
          ),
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
    if (workStart === null) {
      workStart = now();
      waitedBeforeWork = waitedMs();
    }
    full.onProgress({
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
    let cutHere: PackCut | undefined;
    try {
      const sort = await deps.resolveSort(adapter, post.community.id);
      // No limit of its own: this is the page the thread will open with, so
      // it asks for as many comments as the thread does.
      const page = await full.guard(adapter, () =>
        adapter.getComments(post.id as JanusId, { sort: sort || undefined }),
      );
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
    } catch (e) {
      if (e instanceof PackCut) cutHere = e;
      else {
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
    }
    if (cutHere) {
      // Rate-limited (or stopped mid-wait): end the run interrupted before
      // this row is written, so Continue fetches this thread again.
      cut = cutHere;
      reason = cutHere.reason;
      break;
    }
    let imagesPacked = 0;
    let imagesFailed = 0;
    let imageBytes = 0;
    const stored: string[] = [];
    let imagesInterrupted = false;
    let imagesBudgetCut = false;
    if (scope.includeImages !== false) {
      const inText = deps.bodyImages?.(post.body?.text ?? "");
      for (const img of packImageTargets(post, full.galleryCap ?? 10, inText)) {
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
            let url = img.url;
            try {
              measured = await deps.storeImage(url, post.id, img.original);
            } catch (e) {
              // A server can refuse a resize and still send the whole file
              // (usePackImage falls back the same way).
              if (!img.original || stopped() || deps.isOffline?.()) throw e;
              url = img.original;
              measured = await deps.storeImage(url, post.id);
            }
            stored.push(url);
          } else {
            // expo-image's cache is keyed by URL and renders ask for the
            // original, so this fallback still prefetches the original.
            const url = img.original ?? img.url;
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
    full.onProgress({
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
    if (reason === "rateLimited" && cut?.by) summary.rateLimitedBy = cut.by;
  }
  finishPackSession(now(), {
    complete: !reason,
    reason,
    keep: (row) => keepStale.some((k) => k(row)),
  });
  return summary;
}
