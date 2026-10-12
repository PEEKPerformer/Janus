import type React from "react";
import { useCallback, useEffect, useRef } from "react";

import { markSeen } from "../../../app/seenPosts";
import { track } from "../../../app/analytics";
import {
  createPostsChannel,
  registerReelSession,
  unregisterReelSession,
} from "../../reelSession";
import type { Post } from "../../../core/model";
import type { AdapterForEntity, FeedNavigation, VoteOverlay } from "./types";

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
 * `allowDownvote` / `adapterForEntity` are read through a `latest` ref.
 * `openReel` deps stay `[loadMore, navigation, reelChannel]`.
 *
 * Note: `createPostsChannel()` still runs eagerly every render (the ref keeps
 * the first) — preserved; lazy init would be semantically identical.
 */
export function useReelBridge({
  galleryPosts,
  loadMore,
  setVoteOverlay,
  allowDownvote,
  adapterForEntity,
  navigation,
}: {
  galleryPosts: Post[];
  loadMore: () => void;
  setVoteOverlay: React.Dispatch<
    React.SetStateAction<Record<string, VoteOverlay>>
  >;
  allowDownvote: (p: Post) => boolean;
  adapterForEntity: AdapterForEntity;
  navigation: Pick<FeedNavigation, "navigate">;
}): {
  openReel: (post: Post, mediaIndex?: number) => void;
  followsReelSession: (id: string | undefined) => boolean;
} {
  const latest = useRef({ allowDownvote, adapterForEntity });
  latest.current = { allowDownvote, adapterForEntity };

  // The reel follows the LIVE feed: it reads posts through this channel, asks
  // for more pages, marks what you view as seen and reports votes back (G8/G22).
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
      markSeen(post.id);
      // One live session per feed: re-opening replaces this feed's previous
      // one (another mounted feed's session is left alone).
      unregisterReelSession(reelSessionId.current);
      const sessionId = registerReelSession({
        getPosts: reelChannel.get,
        subscribe: reelChannel.subscribe,
        loadMore,
        onActive: (id) => markSeen(id),
        onVote: (id, s) => setVoteOverlay((o) => ({ ...o, [id]: s })),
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
