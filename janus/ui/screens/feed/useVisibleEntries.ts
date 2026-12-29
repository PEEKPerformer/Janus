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

/** Which filter emptied a feed whose posts are all hidden. */
export type HiddenBy = "nsfw" | "filters" | "flair" | "read";

/**
 * Apply the user's client-side filters (muted communities/users, keywords,
 * hide-NSFW, hide-seen) to the merged pool — one filter, both sources — then
 * fold same-content posts across communities/networks into one lead + its
 * companion discussions (the cross-network repost collapse).
 *
 * Seen posts are filtered only at (re)build time so a post you open doesn't
 * vanish mid-scroll; it's gone on the next refresh/load-more. Memo deps are
 * load-bearing (note `community?.id`, not `community`).
 *
 * `hiddenBy` is set when posts loaded but none of them survived: the feed
 * isn't empty, so it has to say what hid them.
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
}): {
  visibleItems: Post[];
  feedEntries: FeedEntry[];
  hiddenBy: HiddenBy | null;
} {
  const { visibleItems, hiddenBy } = useMemo(() => {
    let hidden: HiddenBy | null = null;
    const nowEmpty = (left: Post[], by: HiddenBy) => {
      if (!hidden && items.length > 0 && left.length === 0) hidden = by;
      return left;
    };
    let filtered = filterPosts(items, {
      filters,
      hideNsfw,
    });
    nowEmpty(
      filtered,
      hideNsfw && items.every((p) => p.isNSFW) ? "nsfw" : "filters",
    );
    // Flair browsing: scope a community feed to one flair.
    if (community && activeFlair) {
      filtered = nowEmpty(filterByFlair(filtered, activeFlair), "flair");
    }
    if (hideSeenPosts && seenReady) {
      filtered = nowEmpty(
        filtered.filter((p) => !isSeen(p.id)),
        "read",
      );
    }
    return { visibleItems: filtered, hiddenBy: hidden };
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
  return { visibleItems, feedEntries, hiddenBy };
}
