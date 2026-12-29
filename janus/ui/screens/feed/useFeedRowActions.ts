import { useMemo, useRef } from "react";

import { track } from "../../../app/analytics";
import { markAllSeen } from "../../../app/seenPosts";
import { usePushCommunity } from "../../communityNav";
import type { Vote } from "../../../core/vote";
import type { Community, Post } from "../../../core/model";
import type { FeedRowActions } from "./FeedRow";
import type { AdapterForEntity, FeedNavigation } from "./types";

/**
 * The handler object every feed row shares (X7). Created ONCE per navigation
 * (memo deps `[navigation]`) so memo'd rows/cards hold; everything that
 * changes per render is reached through the per-instance `latest` ref, and
 * `openMenu` must be a guaranteed-stable state setter. Anything else captured
 * directly in the memo would freeze at first render.
 *
 * A community tap pushes the Community route (X2) through this instance's
 * own `usePushCommunity` guard (no double pushes); tapping the community
 * already shown is a no-op.
 */
export function useFeedRowActions({
  navigation,
  adapterForEntity,
  community,
  openPost,
  swipeVotePost,
  swipeSavePost,
  openMenu,
}: {
  navigation: FeedNavigation;
  adapterForEntity: AdapterForEntity;
  community: Community | null;
  openPost: (post: Post, companions?: Post[]) => void;
  swipeVotePost: (post: Post, target: Vote) => void;
  swipeSavePost: (post: Post) => void;
  /** A stable setter (the raw `setMenuPost`). */
  openMenu: (post: Post) => void;
}): FeedRowActions {
  const pushCommunity = usePushCommunity(navigation, adapterForEntity);

  // Everything the rows call goes through `latest`, so the handler object
  // below is created once and memo'd rows/cards hold (X7).
  const latest = useRef({
    swipeVotePost,
    swipeSavePost,
    openPost,
    pushCommunity,
    community,
  });
  latest.current = {
    swipeVotePost,
    swipeSavePost,
    openPost,
    pushCommunity,
    community,
  };
  return useMemo(
    () => ({
      open: (post, companions) => latest.current.openPost(post, companions),
      menu: (post) => openMenu(post),
      vote: (post, dir) => latest.current.swipeVotePost(post, dir),
      save: (post) => latest.current.swipeSavePost(post),
      openCommunity: (c) => {
        const l = latest.current;
        // Already showing it? A second tap is a no-op.
        if (l.community?.id === c.id) return;
        // X2: push the community on top, so back returns to this feed
        // (guarded against double taps and a focus change mid-resolve).
        l.pushCommunity(c);
      },
      openMerged: (post, companions) => {
        track("merged_discussion_opened", {
          source: post.source,
          companions: companions.length,
          cross_network: companions.some((c) => c.source !== post.source),
        });
        markAllSeen([post, ...companions].map((p) => p.id));
        navigation.navigate("MergedDiscussion", {
          posts: [post, ...companions],
        });
      },
      openLinkedPost: (p) => navigation.navigate("Post", { post: p }),
      openImage: (images, index, placeholders, details) =>
        navigation.navigate("ImageViewer", {
          images,
          index,
          placeholders,
          ...details,
        }),
    }),
    [navigation],
  );
}
