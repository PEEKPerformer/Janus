import type { Post } from "../core/model";
import type { Page, PageRequest } from "../core/pagination";
import { getPackManifest, packContentAt, packedFeedPage } from "./offlinePack";
import { readFeedFallback, type CachedFeedPage } from "./feedCache";

/**
 * What a feed shows OFFLINE. Two stores can answer:
 *  - the Plane-mode PACK (deliberate, complete: threads + comments + images),
 *  - the page-1 FEED CACHE (a free "mini-pack" of whatever you browsed in the
 *    last week).
 *
 * The pack wins wherever it has the feed — the home feed (the pack IS the
 * offline home feed) and any community it holds. A feed the pack doesn't have
 * (a multi, a group, a community you didn't pack) falls back to its cached
 * page 1 at any age. Each answer says where it came from and how old it is, so
 * the UI can label it honestly ("reading your pack from 3h ago" vs "from your
 * recent browsing, 2h ago").
 */

export type OfflineFeedKind = "home" | "community" | "other";
export type OfflineFeedSource = "pack" | "cache" | "none";

/** Pure precedence rule — see the module doc. */
export function chooseOfflineFeed(args: {
  kind: OfflineFeedKind;
  packHasFeed: boolean;
  cacheHit: boolean;
}): OfflineFeedSource {
  const { kind, packHasFeed, cacheHit } = args;
  if (kind === "other") {
    // The pack never holds a multi/group feed: its own cached page is the
    // truer answer; the pack is only a last resort.
    if (cacheHit) return "cache";
    return packHasFeed ? "pack" : "none";
  }
  if (packHasFeed) return "pack";
  return cacheHit ? "cache" : "none";
}

export interface OfflineFeed {
  source: OfflineFeedSource;
  /** When the shown data was fetched (pack: packedAt; cache: page write). */
  at?: number;
  /** The cached page 1 (source === "cache"). */
  page?: CachedFeedPage<Post>;
}

/** Resolve one feed's offline answer right now. */
export function resolveOfflineFeed(args: {
  kind: OfflineFeedKind;
  communityId?: string;
  /** The feed's online page-1 cache key (null = uncached feed). */
  cacheKey: string | null;
  now: number;
}): OfflineFeed {
  const manifest = getPackManifest();
  const packHasFeed =
    !!manifest &&
    packedFeedPage(
      { limit: 1 },
      args.kind === "community" ? args.communityId : undefined,
    ).items.length > 0;
  const fallback = readFeedFallback<Post>(args.cacheKey, args.now);
  const source = chooseOfflineFeed({
    kind: args.kind,
    packHasFeed,
    cacheHit: !!fallback,
  });
  if (source === "pack") return { source, at: packContentAt(manifest) };
  if (source === "cache")
    return { source, at: args.now - fallback!.ageMs, page: fallback!.page };
  return { source };
}

/**
 * Page through an offline answer. A cached page 1 is all there is (no cursor
 * to continue offline); the pack pages by offset.
 */
export function offlineFeedPage(
  feed: OfflineFeed,
  req: PageRequest,
  communityId?: string,
): Page<Post> {
  if (feed.source === "cache" && feed.page) {
    return req.cursor === undefined || req.cursor === null
      ? { items: feed.page.items, nextCursor: undefined }
      : { items: [], nextCursor: undefined };
  }
  return packedFeedPage(req, communityId);
}
