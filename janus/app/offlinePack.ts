import { createMMKV } from "react-native-mmkv";
import type { Post } from "../core/model";
import type { Page, PageRequest } from "../core/pagination";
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
  /** Post snapshot + comment page JSON, measured. */
  textBytes?: number;
  /** Image bytes (measured from the disk cache where possible, else estimated). */
  imageBytes?: number;
}

/** Why a pack run ended without finishing its list. */
export type PackStopReason = "stopped" | "offline" | "background";

export interface PackSession {
  startedAt: number;
  /** True once the run worked through its whole list (or hit its budget). */
  complete: boolean;
  endedAt?: number;
  reason?: PackStopReason;
}

export interface PackManifest {
  version?: number;
  /** When the pack last COMPLETED (an interrupted refresh keeps the old time). */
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

function readManifest(): PackManifest | null {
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

function writeManifest(m: PackManifest): void {
  packedIds = null;
  try {
    store.set(
      MANIFEST_KEY,
      JSON.stringify({ ...m, version: MANIFEST_VERSION }),
    );
  } catch {
    /* best-effort */
  }
  changed();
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
    packedAt: m?.packedAt || now,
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
 * A row's pack-only payload: its post snapshot. The thread's comment page
 * lives in the SHARED comments cache (the same entry PostScreen writes when
 * you browse), so removing a row from the pack leaves it there as ordinary
 * cached browsing data — clearing the pack never wipes the browsing caches;
 * "Clear cached browsing data" (browsingCache.ts) reclaims it. The row's
 * durable image files are released (deleted unless another packed post uses
 * the same URL); copies in expo-image's shared disk cache age out.
 */
function dropRowData(i: PackedItem): void {
  store.remove(`post:${i.id}`);
  releasePackImages(i.id);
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

/** Remove one thread from the pack. */
export function removePackedItem(id: string): void {
  removePackedWhere((i) => i.id === id);
}

export function clearPack(): void {
  packedIds = null;
  const m = readManifest();
  if (m) for (const i of m.items) store.remove(`post:${i.id}`);
  clearPackImages();
  store.remove(MANIFEST_KEY);
  changed();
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
  /** `${source}|${community}` */
  key: string;
  community: string;
  source: string;
  threads: number;
  bytes: number;
}

/** Readable threads grouped by community, largest first. */
export function packBreakdown(items: PackedItem[]): PackGroup[] {
  const groups = new Map<string, PackGroup>();
  for (const i of items) {
    if (i.status === "failed") continue;
    const key = `${i.source}|${i.community}`;
    const g = groups.get(key) ?? {
      key,
      community: i.community,
      source: i.source,
      threads: 0,
      bytes: 0,
    };
    g.threads++;
    g.bytes += rowBytes(i);
    groups.set(key, g);
  }
  return [...groups.values()].sort(
    (a, b) => b.threads - a.threads || b.bytes - a.bytes,
  );
}

/** Remove every thread of one breakdown group. */
export function removePackedGroup(key: string): number {
  return removePackedWhere((i) => `${i.source}|${i.community}` === key);
}

/**
 * The pack served as a normal cursor-paginated feed, so offline browsing is
 * first-class: the SAME FeedScreen, PostCards, gallery mode and repost
 * collapse — just fed from disk. Pack order is preserved (read-later first,
 * then saved, series, communities, feed snapshot); `communityId` scopes it
 * when a community is pinned. The cursor is simply the next offset.
 */
export function packedFeedPage(
  req: PageRequest,
  communityId?: string,
): Page<Post> {
  const posts = listPackedItems()
    .filter((i) => i.status !== "failed")
    .map((i) => getPackedPost(i.id))
    .filter((p): p is Post => !!p)
    .filter((p) => !communityId || p.community.id === communityId);
  const start =
    typeof req.cursor === "number" ? req.cursor : Number(req.cursor ?? 0);
  const limit = req.limit ?? 25;
  const items = posts.slice(start, start + limit);
  const end = start + limit;
  return { items, nextCursor: end < posts.length ? end : undefined };
}
