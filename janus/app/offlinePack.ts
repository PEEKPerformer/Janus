import { createMMKV } from "react-native-mmkv";
import type { Post } from "../core/model";
import type { Page, PageRequest } from "../core/pagination";
import { communityKey, parseId, type JanusId } from "../core/ids";
import { inHnSection } from "../sources/hn/ids";
import { noteUsage } from "./usageStats";
import {
  COMMENTS_CACHE,
  commentsCacheKey,
  registerAccountCache,
  setCommentPageKeeper,
} from "./contentCaches";
import {
  clearPackImages,
  packImageUrlsOf,
  releasePackImages,
} from "./packImages";

/**
 * The plane-mode pack manifest — what's onboard. The pack itself lives in the
 * stores the app already reads (comments in the shared SWR cache) plus the
 * pack's own durable image files (packImages.ts — expo-image's disk cache
 * evicts after 7 days, so images are downloaded into the documents dir; rows
 * packed before that still lean on the cache); this records WHICH threads were packed, their
 * per-item status, and a full Post snapshot per thread so a packed thread can
 * be opened with zero network (`navigate("Post", { post })` needs the object).
 *
 * MMKV (not SecureStore): nothing here is secret, snapshots are too big for
 * the keychain, and synchronous reads mean no init step.
 *
 * Format history:
 *  - v1 (no `version`): `{ packedAt, items }`; every pack wiped the last one
 *    up front, so an interrupted pack lost the previous good one.
 *  - v2: refresh-in-place. Rows carry their own `packedAt` plus what actually
 *    landed (comments, images, bytes, comment sort); the manifest carries the
 *    current pack `session`, so an interrupted run keeps old + new rows and can
 *    be continued. v1 manifests are read as a completed v2 session (see
 *    {@link migrateManifest}) — no data is dropped.
 */

const store = createMMKV({ id: "janus.offlinePack.v1" });
const MANIFEST_KEY = "manifest";

export const MANIFEST_VERSION = 2;

export type PackOrigin =
  | "readLater"
  | "saved"
  | "series"
  | "community"
  | "feed";
/** packed = comments + images landed; partial = some piece failed; failed = post itself unreachable. */
export type PackStatus = "packed" | "partial" | "failed";

export interface PackedItem {
  /** Post JanusId. */
  id: string;
  title: string;
  community: string;
  source: string;
  commentCount: number;
  origin: PackOrigin;
  status: PackStatus;
  // --- v2 (absent on rows packed by v1) ------------------------------------
  /** When this row was (re)packed. */
  packedAt?: number;
  /** Community JanusId (for the per-community breakdown). */
  communityId?: string;
  /** The comment sort the thread was packed under (its comments-cache key). */
  sort?: string;
  /** Comments in the packed page (the thread may have more). */
  commentsPacked?: number;
  /** Image files that landed on disk. */
  imagesPacked?: number;
  /** Image files that failed to download. */
  imagesFailed?: number;
  /** A text-only pack: images were deliberately not fetched. */
  imagesSkipped?: boolean;
  /**
   * Some of the post's images were left out because the pack hit its size
   * budget mid-gallery (the row is `partial`).
   */
  imagesBudgetCut?: boolean;
  /** Post snapshot + comment page JSON, measured. */
  textBytes?: number;
  /** Image bytes (measured from the disk cache where possible, else estimated). */
  imageBytes?: number;
  /** For `saved` rows: the account whose Saved list it came from. */
  account?: string;
  /**
   * A Read Later / Saved row whose post was ALSO in a packed feed (de-duped
   * under the more intentional origin) — it still belongs in the offline feed.
   */
  inFeed?: boolean;
}

/** Origins gathered from a feed: what the offline feed is made of. */
export function isFeedOrigin(origin: PackOrigin): boolean {
  return origin === "feed" || origin === "community" || origin === "series";
}

/**
 * Whether a row shows in the offline home/community feed. Read Later and
 * Saved rows are your own lists, not your feed — they open from Read Later,
 * the Plane Mode list, and Saved — unless the post was in the feed too.
 */
export function isFeedRow(item: PackedItem): boolean {
  return isFeedOrigin(item.origin) || item.inFeed === true;
}

/** Why a pack run ended without finishing its list. */
export type PackStopReason =
  | "stopped"
  | "offline"
  | "background"
  /** A server rate-limited the run past what it waits out (packer.ts). */
  | "rateLimited";

export interface PackSession {
  startedAt: number;
  /** True once the run worked through its whole list (or hit its budget). */
  complete: boolean;
  endedAt?: number;
  reason?: PackStopReason;
}

export interface PackManifest {
  version?: number;
  /**
   * When the pack last COMPLETED (an interrupted refresh keeps the old time).
   * 0 = it never has: an interrupted FIRST pack. That pack is not "fresh" —
   * see {@link packContentAt} for when its rows are from.
   */
  packedAt: number;
  items: PackedItem[];
  session?: PackSession;
}

/**
 * Normalize any stored manifest (v1 or v2) to the v2 shape, or null when it's
 * unusable. Pure — exported for the migration tests.
 */
export function migrateManifest(raw: unknown): PackManifest | null {
  if (!raw || typeof raw !== "object") return null;
  const m = raw as Partial<PackManifest>;
  if (typeof m.packedAt !== "number") return null;
  const items = Array.isArray(m.items)
    ? m.items.filter(
        (i): i is PackedItem =>
          !!i && typeof i.id === "string" && typeof i.status === "string",
      )
    : [];
  const session: PackSession =
    m.session && typeof m.session.startedAt === "number"
      ? m.session
      : // v1 had no sessions: whatever is on disk was a finished pack.
        { startedAt: m.packedAt, complete: true, endedAt: m.packedAt };
  return { version: MANIFEST_VERSION, packedAt: m.packedAt, items, session };
}

function readStoredManifest(): PackManifest | null {
  try {
    const raw = store.getString(MANIFEST_KEY);
    if (!raw) return null;
    return migrateManifest(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** Ids of posts whose images are on disk, memoized until the manifest changes. */
let packedIds: Set<string> | null = null;
const listeners = new Set<() => void>();
let snapshotVersion = 0;

/**
 * Write coalescing for a pack run. Every packed thread used to read (parse)
 * and rewrite (stringify) the WHOLE manifest — several times per thread —
 * so a pack cost O(n²) in manifest bytes as it grew. Inside a batch the
 * manifest lives in memory (reads are free), and it's persisted at most every
 * {@link FLUSH_ROWS} writes or {@link FLUSH_MS}, plus once at the end. A run
 * killed mid-batch loses at most the last few rows' manifest entries (their
 * snapshots and comment pages are already on disk; the next run re-packs them).
 */
interface ManifestBatch {
  m: PackManifest | null;
  /** Writes since the last flush. */
  dirty: number;
  lastFlush: number;
  depth: number;
}
let batch: ManifestBatch | null = null;
const FLUSH_ROWS = 50;
const FLUSH_MS = 15_000;

function readManifest(): PackManifest | null {
  return batch ? batch.m : readStoredManifest();
}

function persistManifest(m: PackManifest | null): void {
  try {
    if (m)
      store.set(
        MANIFEST_KEY,
        JSON.stringify({ ...m, version: MANIFEST_VERSION }),
      );
    else store.remove(MANIFEST_KEY);
  } catch {
    /* best-effort */
  }
}

function writeManifest(m: PackManifest): void {
  packedIds = null;
  if (batch) {
    batch.m = { ...m, version: MANIFEST_VERSION };
    batch.dirty++;
    if (batch.dirty >= FLUSH_ROWS || Date.now() - batch.lastFlush >= FLUSH_MS)
      flushBatch();
    return;
  }
  persistManifest(m);
  changed();
}

function flushBatch(): void {
  if (!batch || batch.dirty === 0) return;
  persistManifest(batch.m);
  batch.dirty = 0;
  batch.lastFlush = Date.now();
  changed();
}

/**
 * Start coalescing manifest writes (a pack run). Nests; pair every call with
 * {@link endManifestBatch} (in a `finally`).
 */
export function beginManifestBatch(): void {
  if (batch) {
    batch.depth++;
    return;
  }
  batch = {
    m: readStoredManifest(),
    dirty: 0,
    lastFlush: Date.now(),
    depth: 1,
  };
}

/** Persist the batched manifest and go back to write-through. */
export function endManifestBatch(): void {
  if (!batch) return;
  if (--batch.depth > 0) return;
  flushBatch();
  batch = null;
}

function changed(): void {
  snapshotVersion++;
  for (const l of [...listeners]) l();
}

/** Re-render on any manifest change (pack, prune, delete, clear). */
export function subscribePackManifest(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Changes whenever the manifest does — a `useSyncExternalStore` snapshot. */
export function packManifestVersion(): number {
  return snapshotVersion;
}

/**
 * Whether a post's IMAGES are in the pack (its row isn't `failed` and wasn't a
 * text-only pack), i.e. the packer's URLs are in the disk cache. Synchronous
 * and cheap — safe to call while rendering every feed card. A text-only row
 * answers false so the card asks for the rendition it would online (which
 * may still be cached from normal browsing) instead of a never-fetched
 * original.
 */
export function isPackedPost(id: string): boolean {
  if (!packedIds) {
    packedIds = new Set(
      (readManifest()?.items ?? [])
        .filter((i) => i.status !== "failed" && !i.imagesSkipped)
        .map((i) => i.id),
    );
  }
  return packedIds.has(id);
}

export function getPackManifest(): PackManifest | null {
  return readManifest();
}

/** One packed row, or null. */
export function getPackedItem(id: string): PackedItem | null {
  return readManifest()?.items.find((i) => i.id === id) ?? null;
}

/**
 * Open a pack run WITHOUT touching what's already packed (refresh in place).
 * `resume` keeps the open session's start time, so rows re-packed earlier in
 * that session count as done. Returns the session start.
 */
export function beginPackSession(
  now: number,
  opts: { resume?: boolean } = {},
): number {
  const m = readManifest();
  const resumable = opts.resume && m?.session && !m.session.complete;
  const startedAt = resumable ? m!.session!.startedAt : now;
  writeManifest({
    // Only a COMPLETED run stamps packedAt: a first pack stays at 0 until it
    // finishes, so an interrupted one never reads as fresh (or skips the
    // auto-refresh that would continue it).
    packedAt: m?.packedAt ?? 0,
    items: m?.items ?? [],
    session: { startedAt, complete: false },
  });
  return startedAt;
}

/**
 * Close the run. A COMPLETED run prunes rows it didn't (re)pack — the pack now
 * mirrors the current scope — and stamps `packedAt`; `keep` spares old rows
 * whose source couldn't be reached this time (a transient failure shouldn't
 * empty a community out of the pack). An interrupted run keeps every row
 * (old + new) and leaves the session open for "Continue".
 */
export function finishPackSession(
  now: number,
  outcome: {
    complete: boolean;
    reason?: PackStopReason;
    keep?: (row: PackedItem) => boolean;
  },
): void {
  const m = readManifest();
  if (!m) return;
  const startedAt = m.session?.startedAt ?? now;
  if (outcome.complete) {
    const keep: PackedItem[] = [];
    for (const i of m.items) {
      if ((i.packedAt ?? 0) >= startedAt || outcome.keep?.(i)) keep.push(i);
      else dropRowData(i);
    }
    writeManifest({
      packedAt: now,
      items: keep,
      session: { startedAt, complete: true, endedAt: now },
    });
    noteUsage("packsBuilt");
  } else {
    writeManifest({
      ...m,
      session: {
        startedAt,
        complete: false,
        endedAt: now,
        reason: outcome.reason ?? "stopped",
      },
    });
  }
}

/** An open (interrupted) session the user can continue, or null. */
export function openPackSession(): PackSession | null {
  const s = readManifest()?.session;
  return s && !s.complete ? s : null;
}

/** Whether a row was already (re)packed in the session that started at `since`. */
export function isPackedSince(id: string, since: number): boolean {
  const row = getPackedItem(id);
  return !!row && row.status === "packed" && (row.packedAt ?? 0) >= since;
}

/**
 * Start a fresh pack: drop the previous manifest and its post snapshots.
 * @deprecated The packer refreshes in place now ({@link beginPackSession});
 * kept for callers/tests that genuinely want a clean slate.
 */
export function beginPack(now: number): void {
  clearPack();
  writeManifest({
    packedAt: now,
    items: [],
    session: { startedAt: now, complete: false },
  });
}

/** Add or update one packed thread's manifest row (keyed by post id). */
export function upsertPackedItem(item: PackedItem): void {
  const m = readManifest() ?? { packedAt: 0, items: [] };
  const items = m.items.filter((i) => i.id !== item.id);
  items.push(item);
  writeManifest({ ...m, items });
}

/** Store the full Post so a packed thread opens with zero network. */
export function savePackedPost(post: Post): void {
  try {
    store.set(`post:${post.id}`, JSON.stringify(post));
  } catch {
    /* best-effort */
  }
}

export function getPackedPost(id: string): Post | null {
  try {
    const raw = store.getString(`post:${id}`);
    return raw ? (JSON.parse(raw) as Post) : null;
  } catch {
    return null;
  }
}

/** Manifest rows, pack order preserved (read-later first, then saved, series, feed). */
export function listPackedItems(): PackedItem[] {
  return readManifest()?.items ?? [];
}

/** Threads actually readable offline (failed rows don't count). */
export function packedCount(): number {
  return listPackedItems().filter((i) => i.status !== "failed").length;
}

/**
 * Drop one row's data: its post snapshot, its comment page and its durable
 * image files (released — deleted unless another packed post uses the same
 * URL; copies in expo-image's shared disk cache age out).
 *
 * The comment page lives in the SHARED comments cache, which has no eviction
 * of its own — a row pruned by a refresh (every ~6 h in background mode) or
 * removed by hand used to leave its ~45 KB page behind forever. It goes with
 * the row now (a later visit just refetches it). Clearing the WHOLE pack
 * (clearPack) still leaves comment pages as ordinary browsing data, which
 * "Clear cached browsing data" (browsingCache.ts) reclaims.
 */
function dropRowData(i: PackedItem): void {
  store.remove(`post:${i.id}`);
  releasePackImages(i.id);
  if (i.sort !== undefined)
    COMMENTS_CACHE.remove(commentsCacheKey(i.source, i.id, i.sort));
  else {
    // A v1 row didn't record its sort: drop the thread's page under any sort.
    const prefix = `${i.source}:${i.id}:`;
    COMMENTS_CACHE.removeWhere((k) => k.startsWith(prefix));
  }
}

/**
 * Comments-cache key prefixes (`source:postId:`) of every packed thread —
 * whatever sort it was packed under. "Clear cached browsing data" keeps
 * these, so clearing the caches never guts the pack.
 */
export function packedCommentKeyPrefixes(): string[] {
  return listPackedItems()
    .filter((i) => i.status !== "failed")
    .map((i) => `${i.source}:${i.id}:`);
}

/** Bytes of the pack's own store (manifest + post snapshots). */
export function packStoreBytes(): number {
  try {
    const s = store as unknown as { byteSize?: number; size?: number };
    return s.byteSize ?? s.size ?? 0;
  } catch {
    return 0;
  }
}

/** Remove the rows matching `pred` (and their snapshots / comment pages). */
export function removePackedWhere(pred: (i: PackedItem) => boolean): number {
  const m = readManifest();
  if (!m) return 0;
  const keep: PackedItem[] = [];
  let removed = 0;
  for (const i of m.items) {
    if (pred(i)) {
      dropRowData(i);
      removed++;
    } else keep.push(i);
  }
  if (removed > 0) {
    if (keep.length === 0) clearPack();
    else writeManifest({ ...m, items: keep });
  }
  return removed;
}

// Logging an account out (or dropping it) takes ITS Saved posts out of the
// pack — they're that account's private list, not the next user's.
registerAccountCache({
  removeForAccount: (accountId: string) =>
    removePackedWhere((i) => savedBy(i, accountId)),
});

// …while the account sweep's comments-cache wipe keeps packed threads' pages.
setCommentPageKeeper(() => {
  const prefixes = packedCommentKeyPrefixes();
  return (key) => prefixes.some((p) => key.startsWith(p));
});

/** Remove one thread from the pack. */
export function removePackedItem(id: string): void {
  removePackedWhere((i) => i.id === id);
}

export function clearPack(): void {
  packedIds = null;
  const m = readManifest();
  if (m) for (const i of m.items) store.remove(`post:${i.id}`);
  clearPackImages();
  if (batch) {
    batch.m = null;
    batch.dirty = 0;
  }
  store.remove(MANIFEST_KEY);
  changed();
}

/**
 * When the pack's content is from: the last completed pack, or — for a first
 * pack that never finished — its newest row (then the run's start).
 */
export function packContentAt(m: PackManifest | null): number {
  if (!m) return 0;
  if (m.packedAt) return m.packedAt;
  let newest = 0;
  for (const i of m.items) newest = Math.max(newest, i.packedAt ?? 0);
  return newest || m.session?.startedAt || 0;
}

// ---------------------------------------------------------------------------
// Derived views (pure over rows — the screen and tests share them)
// ---------------------------------------------------------------------------

export interface PackStats {
  /** Readable threads (packed + partial). */
  threads: number;
  partial: number;
  failed: number;
  images: number;
  imagesFailed: number;
  /** Rows packed text-only. */
  textOnly: number;
  /** Rows whose comment page holds fewer comments than the thread has. */
  truncated: number;
  bytes: number;
}

/** Bytes a row occupies (0 for v1 rows — they predate measurement). */
export function rowBytes(i: PackedItem): number {
  return (i.textBytes ?? 0) + (i.imageBytes ?? 0);
}

export function packStats(items: PackedItem[]): PackStats {
  const s: PackStats = {
    threads: 0,
    partial: 0,
    failed: 0,
    images: 0,
    imagesFailed: 0,
    textOnly: 0,
    truncated: 0,
    bytes: 0,
  };
  for (const i of items) {
    if (i.status === "failed") {
      s.failed++;
      continue;
    }
    s.threads++;
    if (i.status === "partial") s.partial++;
    s.images += i.imagesPacked ?? 0;
    s.imagesFailed += i.imagesFailed ?? 0;
    if (i.imagesSkipped) s.textOnly++;
    if (i.commentsPacked !== undefined && i.commentsPacked < i.commentCount)
      s.truncated++;
    s.bytes += rowBytes(i);
  }
  return s;
}

/**
 * Whether any readable row's images live only in expo-image's disk cache —
 * rows packed before durable pack files (packImages.ts), which iOS clears
 * after about a week. The next refresh moves them into files.
 */
export function packImagesOnCache(items: PackedItem[]): boolean {
  return items.some(
    (i) =>
      i.status !== "failed" &&
      !i.imagesSkipped &&
      (i.imagesPacked ?? 1) > 0 &&
      packImageUrlsOf(i.id).length === 0,
  );
}

export interface PackGroup {
  /** `${source}|${communityId}` (v1 rows: `${source}|${community}`). */
  key: string;
  /** Display label: the handle, with `@instance` when two groups share it. */
  community: string;
  source: string;
  threads: number;
  bytes: number;
}

/**
 * A row's breakdown group. By the community's JanusId when the row has one —
 * two Lemmy instances' LOCAL "technology" share a bare handle, and grouping
 * by handle merged them (and "Remove" deleted both).
 */
function groupKeyOf(i: PackedItem): string {
  return `${i.source}|${i.communityId ?? i.community}`;
}

const instanceOf = (communityId: string | undefined): string | undefined => {
  if (!communityId) return undefined;
  try {
    return parseId(communityId as JanusId).instance;
  } catch {
    return undefined;
  }
};

/** Readable threads grouped by community, largest first. */
export function packBreakdown(items: PackedItem[]): PackGroup[] {
  const groups = new Map<string, PackGroup & { instance?: string }>();
  for (const i of items) {
    if (i.status === "failed") continue;
    const key = groupKeyOf(i);
    const g = groups.get(key) ?? {
      key,
      community: i.community,
      source: i.source,
      threads: 0,
      bytes: 0,
      instance: instanceOf(i.communityId),
    };
    g.threads++;
    g.bytes += rowBytes(i);
    groups.set(key, g);
  }
  // Same label on two groups (local communities of different instances):
  // say which instance each one is.
  const labels = new Map<string, number>();
  for (const g of groups.values())
    labels.set(g.community, (labels.get(g.community) ?? 0) + 1);
  return [...groups.values()]
    .map(({ instance, ...g }) =>
      (labels.get(g.community) ?? 0) > 1 &&
      instance &&
      !g.community.includes("@")
        ? { ...g, community: `${g.community}@${instance}` }
        : g,
    )
    .sort((a, b) => b.threads - a.threads || b.bytes - a.bytes);
}

/** Remove every thread of one breakdown group. */
export function removePackedGroup(key: string): number {
  return removePackedWhere((i) => groupKeyOf(i) === key);
}

/**
 * The pack served as a normal cursor-paginated feed, so offline browsing is
 * first-class: the SAME FeedScreen, PostCards, gallery mode and repost
 * collapse — just fed from disk. Only feed rows ({@link isFeedRow}): Read
 * Later and Saved are your lists, not your feed. Pack order is preserved
 * (series, communities, feed snapshot); `communityId` scopes it when a
 * community is pinned. The cursor is simply the next offset.
 */
export function packedFeedPage(
  req: PageRequest,
  communityId?: string,
): Page<Post> {
  const wanted = communityId && communityKey(communityId);
  return pageOfRows(
    (i) => isFeedRow(i),
    req,
    (p) =>
      !wanted ||
      communityKey(p.community.id) === wanted ||
      (p.ext?.source === "hn" && inHnSection(wanted, p.ext.story)),
  );
}

/**
 * Whether a `saved` row came from this account's Saved list. Rows packed
 * before rows recorded their account fall back to the source.
 */
function savedBy(i: PackedItem, accountId: string): boolean {
  const id = accountId.toLowerCase();
  return (
    i.origin === "saved" &&
    (i.account ? i.account.toLowerCase() === id : i.source === id.split(":")[0])
  );
}

/** Whether the pack holds any readable Saved posts of this account. */
export function hasPackedSaved(accountId: string): boolean {
  return listPackedItems().some(
    (i) => i.status !== "failed" && savedBy(i, accountId),
  );
}

/**
 * One account's packed Saved posts, paged like {@link packedFeedPage} — what
 * your profile's Saved tab shows offline. Saved posts that were also in the
 * feed count: they're still on your Saved list.
 */
export function packedSavedPage(
  accountId: string,
  req: PageRequest,
): Page<Post> {
  return pageOfRows((i) => savedBy(i, accountId), req);
}

/** Offset-paged packed posts of the readable rows `rowOk` keeps. */
function pageOfRows(
  rowOk: (i: PackedItem) => boolean,
  req: PageRequest,
  postOk: (p: Post) => boolean = () => true,
): Page<Post> {
  const posts = listPackedItems()
    .filter((i) => i.status !== "failed" && rowOk(i))
    .map((i) => getPackedPost(i.id))
    .filter((p): p is Post => !!p && postOk(p));
  const start =
    typeof req.cursor === "number" ? req.cursor : Number(req.cursor ?? 0);
  const limit = req.limit ?? 25;
  const items = posts.slice(start, start + limit);
  const end = start + limit;
  return { items, nextCursor: end < posts.length ? end : undefined };
}
