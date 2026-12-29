import { useCallback, useEffect, useRef } from "react";

import { markPostsSeen } from "../../../app/seenPosts";
import { track } from "../../../app/analytics";
import {
  createPostsChannel,
  registerReelSession,
  unregisterReelSession,
} from "../../reelSession";
import type { Post } from "../../../core/model";
import type { AdapterForEntity, FeedNavigation } from "./types";

/**
 * The live link between this feed and the full-screen Reel it opens (G8/G22).
 *
 * Per instance — the root feed and a pushed Community screen each own:
 * - a posts channel the Reel reads (`set` only when `galleryPosts` changes
 *   identity, so the Reel's subscribers aren't woken every render);
 * - ONE live session id: re-opening unregisters this feed's previous session
 *   first, and unmount unregisters only `reelSessionId.current` (never
 *   `undefined`, never another feed's session);
 * - `followsReelSession` (stable, deps `[]`): the grid follows only the Reel
 *   THIS feed opened.
 * `allowDownvote` / `adapterForEntity` / `cardOf` are read through a `latest` ref.
 * `openReel` deps stay `[loadMore, navigation, reelChannel]`.
 *
 * Note: `createPostsChannel()` still runs eagerly every render (the ref keeps
 * the first) — preserved; lazy init would be semantically identical.
 */
export function useReelBridge({
  galleryPosts,
  loadMore,
  allowDownvote,
  adapterForEntity,
  cardOf = (p) => [p],
  navigation,
}: {
  galleryPosts: Post[];
  loadMore: () => void;
  allowDownvote: (p: Post) => boolean;
  adapterForEntity: AdapterForEntity;
  /** A post with the copies folded into its card: seen here, all are read. */
  cardOf?: (p: Post) => Post[];
  navigation: Pick<FeedNavigation, "navigate">;
}): {
  openReel: (post: Post, mediaIndex?: number) => void;
  followsReelSession: (id: string | undefined) => boolean;
} {
  const latest = useRef({ allowDownvote, adapterForEntity, cardOf });
  latest.current = { allowDownvote, adapterForEntity, cardOf };

  // The reel follows the LIVE feed: it reads posts through this channel, asks
  // for more pages and marks what you view as seen (G8/G22). Votes need no
  // channel: both sides read app/viewerPosts.
  const reelChannel = useRef(createPostsChannel()).current;
  useEffect(() => reelChannel.set(galleryPosts), [galleryPosts]);
  const reelSessionId = useRef<string | undefined>(undefined);
  useEffect(() => () => unregisterReelSession(reelSessionId.current), []);
  // This feed's grid follows only the Reel this feed opened.
  const followsReelSession = useCallback(
    (id: string | undefined) =>
      id !== undefined && id === reelSessionId.current,
    [],
  );
  const openReel = useCallback(
    (post: Post, mediaIndex?: number) => {
      markPostsSeen(latest.current.cardOf(post));
      // One live session per feed: re-opening replaces this feed's previous
      // one (another mounted feed's session is left alone).
      unregisterReelSession(reelSessionId.current);
      const sessionId = registerReelSession({
        getPosts: reelChannel.get,
        subscribe: reelChannel.subscribe,
        loadMore,
        onActive: (id) => {
          const active = reelChannel.get().find((p) => p.id === id);
          if (active) markPostsSeen(latest.current.cardOf(active));
        },
        allowDownvote: (p) => latest.current.allowDownvote(p),
        isGuest: (p) => latest.current.adapterForEntity(p).account.isGuest,
      });
      reelSessionId.current = sessionId;
      track("reel_opened", { source: post.source });
      navigation.navigate("Reel", { postId: post.id, mediaIndex, sessionId });
    },
    [loadMore, navigation, reelChannel],
  );
  return { openReel, followsReelSession };
}
