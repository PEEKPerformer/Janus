import { useMemo, useRef } from "react";

import { filterPosts } from "../../postFilters";
import { filterByFlair } from "../../flairFilter";
import { isPostSeen } from "../../../app/seenPosts";
import {
  collapseCrossposts,
  foldEchoes,
  type FeedEntry,
} from "../../../app/crosspostCollapse";
import type { JanusSettings } from "../../../app/settingsStore";
import type { Community, Post } from "../../../core/model";

/** Which filter emptied a feed whose posts are all hidden. */
export type HiddenBy = "nsfw" | "filters" | "flair" | "read";

/**
 * Drop the extra copies of a Lemmy post that several instances sent (they are
 * one post, so this isn't the repost collapse and has no setting), apply the
 * user's client-side filters (muted communities/users, keywords,
 * hide-NSFW, hide-seen) to the merged pool — one filter, both sources — then
 * fold same-content posts across communities/networks into one lead + its
 * companion discussions (the cross-network repost collapse).
 *
 * Whether a post is already read is decided once, as it joins the list: one
 * you open while reading stays until the list starts over (`generation`), or
 * the next load-more would pull it — and everything below it — out from above
 * the screen. Memo deps are load-bearing (note `community?.id`, not
 * `community`).
 *
 * `hiddenBy` is set when posts loaded but none of them survived: the feed
 * isn't empty, so it has to say what hid them.
 */
export function useVisibleEntries({
  items: loaded,
  generation = 0,
  lemmyAccounts = "",
  filters,
  hideNsfw,
  hideSeenPosts,
  collapseCrossNetwork,
  seenReady,
  community,
  activeFlair,
}: {
  items: Post[];
  /** useFeed's `firstPageGen`: this list started over from page 1. */
  generation?: number;
  /** Lemmy instances you're signed in to, comma-separated. */
  lemmyAccounts?: string;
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
  const echoes = useRef({ list: "", shown: new Map<string, string>() });
  const items = useMemo(() => {
    const list = `${generation}|${lemmyAccounts}`;
    if (echoes.current.list !== list)
      echoes.current = { list, shown: new Map() };
    return foldEchoes(loaded, lemmyAccounts.split(","), echoes.current.shown);
  }, [loaded, generation, lemmyAccounts]);
  const read = useRef({ list: "", ids: new Map<string, boolean>() });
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
    const list = `${generation}|${hideSeenPosts && seenReady}`;
    if (read.current.list !== list) read.current = { list, ids: new Map() };
    if (hideSeenPosts && seenReady) {
      const known = read.current.ids;
      for (const p of items)
        if (!known.has(p.id)) known.set(p.id, isPostSeen(p));
      filtered = nowEmpty(
        filtered.filter((p) => !known.get(p.id)),
        "read",
      );
    }
    return { visibleItems: filtered, hiddenBy: hidden };
  }, [
    items,
    generation,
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
