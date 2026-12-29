import { COMMENTS_CACHE } from "./contentCaches";
import { FEED_CACHE } from "./feedCache";
import { HN_DISCUSSION_CACHE } from "./hnDiscussion";
import { INBOX_CACHE, PROFILE_CACHE } from "./userCaches";
import { packedCommentKeyPrefixes } from "./offlinePack";

/**
 * "Cached browsing data" — the free mini-pack: page 1 of feeds you opened,
 * threads you read, profiles and the inbox (Cache A's SWR stores), plus what
 * Hacker News said about the links you opened. Plane Mode's storage section
 * shows its size next to the pack's and can clear it.
 *
 * The two never clobber each other:
 *  - clearing the PACK (offlinePack.clearPack) drops the manifest + post
 *    snapshots only; comment pages stay here as ordinary cache;
 *  - clearing THIS keeps every comment page a packed thread needs (matched by
 *    `source:postId:` prefix, whatever sort it was packed under).
 */

export interface BrowsingCacheStats {
  /** On-disk bytes across the stores (MMKV file sizes). */
  bytes: number;
  feeds: number;
  profiles: number;
  inbox: number;
}

const realKey = (k: string) => k !== "__index__";

export function browsingCacheStats(): BrowsingCacheStats {
  return {
    bytes:
      FEED_CACHE.bytes() +
      COMMENTS_CACHE.bytes() +
      PROFILE_CACHE.bytes() +
      INBOX_CACHE.bytes() +
      HN_DISCUSSION_CACHE.bytes(),
    feeds: FEED_CACHE.keys().filter(realKey).length,
    profiles: PROFILE_CACHE.keys().filter(realKey).length,
    inbox: INBOX_CACHE.keys().filter(realKey).length,
  };
}

/**
 * Clear cached feeds, threads, profiles, inbox and looked-up links — but never
 * a packed thread's comments. Returns how many comment pages were removed.
 */
export function clearBrowsingCache(): number {
  FEED_CACHE.clear();
  PROFILE_CACHE.clear();
  INBOX_CACHE.clear();
  HN_DISCUSSION_CACHE.clear();
  const keep = packedCommentKeyPrefixes();
  return COMMENTS_CACHE.removeWhere(
    (k) => !keep.some((prefix) => k.startsWith(prefix)),
  );
}
