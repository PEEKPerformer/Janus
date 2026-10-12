import { useMemo } from "react";

import { filterPosts } from "../../postFilters";
import { filterByFlair } from "../../flairFilter";
import { isSeen } from "../../../app/seenPosts";
import {
  collapseCrossposts,
  type FeedEntry,
} from "../../../app/crosspostCollapse";
import type { JanusSettings } from "../../../app/settingsStore";
import type { Community, Post } from "../../../core/model";

/**
 * Apply the user's client-side filters (muted communities/users, keywords,
 * hide-NSFW, hide-seen) to the merged pool — one filter, both sources — then
 * fold same-content posts across communities/networks into one lead + its
 * companion discussions (the cross-network repost collapse).
 *
 * Seen posts are filtered only at (re)build time so a post you open doesn't
 * vanish mid-scroll; it's gone on the next refresh/load-more. Memo deps are
 * load-bearing (note `community?.id`, not `community`).
 */
export function useVisibleEntries({
  items,
  filters,
  hideNsfw,
  hideSeenPosts,
  collapseCrossNetwork,
  seenReady,
  community,
  activeFlair,
}: {
  items: Post[];
  filters: JanusSettings["filters"];
  hideNsfw: boolean;
  hideSeenPosts: boolean;
  collapseCrossNetwork: boolean;
  seenReady: boolean;
  community: Community | null;
  activeFlair: string | null;
}): { visibleItems: Post[]; feedEntries: FeedEntry[] } {
  const visibleItems = useMemo(() => {
    let filtered = filterPosts(items, {
      filters,
      hideNsfw,
    });
    // Flair browsing: scope a community feed to one flair.
    if (community && activeFlair) {
      filtered = filterByFlair(filtered, activeFlair);
    }
    return hideSeenPosts && seenReady
      ? filtered.filter((p) => !isSeen(p.id))
      : filtered;
  }, [
    items,
    filters,
    hideNsfw,
    hideSeenPosts,
    seenReady,
    community?.id,
    activeFlair,
  ]);

  const feedEntries: FeedEntry[] = useMemo(
    () =>
      collapseCrossNetwork
        ? collapseCrossposts(visibleItems)
        : visibleItems.map((post) => ({ post, companions: [] })),
    [visibleItems, collapseCrossNetwork],
  );
  return { visibleItems, feedEntries };
}
