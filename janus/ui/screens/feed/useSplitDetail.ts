import { useEffect, useRef, useState } from "react";

import { recordCommunityVisit } from "../../../app/communityAffinity";
import { markSeen } from "../../../app/seenPosts";
import { bumpUsage } from "../../../app/usageStats";
import { track } from "../../../app/analytics";
import type { Post } from "../../../core/model";
import { useLayoutClass } from "../../layout";
import type { FeedNavigation } from "./types";

const NO_COMPANIONS: Post[] = [];

type Detail = { post: Post; companions: Post[] };

/**
 * The open detail post per feed route, outliving the component: JanusApp
 * remounts the whole NavigationContainer on a Dynamic Type change (restoring
 * the same route keys), which would otherwise drop the post you were reading
 * (I8). Only routes with a post open have an entry.
 */
const detailMemory = new Map<string, Detail>();

/** Test hook: forget every remembered detail post. */
export function __resetSplitDetailMemory(): void {
  detailMemory.clear();
}

/**
 * Opening a post: iPad split view (medium/expanded window, setting on) puts
 * it in the detail pane, otherwise it pushes the Post screen. Records usage
 * either way. A phone never splits, even in landscape (I1).
 *
 * The open post survives (I8):
 * - the window shrinking below the split breakpoint (Slide Over, Split View,
 *   Stage Manager): it's pushed as a full Post screen, once, if this feed is
 *   the focused screen (an unfocused feed keeps it for when it widens again);
 * - a navigator remount (Dynamic Type change): restored by `routeKey`.
 *
 * `openPost` is deliberately a fresh closure every render (not memoized).
 */
export function useSplitDetail({
  navigation,
  splitViewSetting,
  routeKey,
  paneHidden = false,
}: {
  navigation: Pick<FeedNavigation, "navigate"> &
    Partial<Pick<FeedNavigation, "isFocused">>;
  splitViewSetting: boolean;
  /** This feed's route key: the detail post is remembered under it. */
  routeKey?: string;
  /**
   * The pane is set aside for now (gallery mode gives the grid the whole
   * width, I13): posts push, and the open one waits for the pane to return.
   */
  paneHidden?: boolean;
}): {
  /** The detail pane is showing (split layout, setting on, not set aside). */
  splitView: boolean;
  detailPost: Post | null;
  /** The detail post's repost-collapse companions (other communities). */
  detailCompanions: Post[];
  openPost: (post: Post, companions?: Post[]) => void;
} {
  // iPad (medium/expanded): feed list on the left, the post in a detail pane.
  const splitView = useLayoutClass() !== "compact" && splitViewSetting;
  const paneShown = splitView && !paneHidden;
  const [detail, setDetailState] = useState<Detail | null>(() =>
    routeKey ? (detailMemory.get(routeKey) ?? null) : null,
  );
  const setDetailPost = (next: Detail | null) => {
    if (routeKey) {
      if (next) detailMemory.set(routeKey, next);
      else detailMemory.delete(routeKey);
    }
    setDetailState(next);
  };

  // Split → single column with a post open IN THE PANE: carry it into a
  // pushed Post screen instead of silently dropping it (I8). Keyed on the
  // pane actually showing: a post waiting behind gallery mode (pane set
  // aside) was never on screen, so a shrink mustn't push it — it keeps
  // waiting for the pane to return.
  const wasShown = useRef(paneShown);
  useEffect(() => {
    const was = wasShown.current;
    wasShown.current = paneShown;
    if (!was || splitView || !detail) return;
    if (navigation.isFocused && !navigation.isFocused()) return;
    const { post, companions } = detail;
    setDetailPost(null);
    navigation.navigate(
      "Post",
      companions.length ? { post, companions } : { post },
    );
    // Reacts to the pane/layout flip only; `detail` is read at that moment.
  }, [paneShown]);

  const openPost = (post: Post, companions: Post[] = []) => {
    // Pay attention to usage: every post you open counts toward its community.
    void recordCommunityVisit(
      {
        id: post.community.id,
        source: post.source,
        instance: post.instance,
        name: post.community.name,
        handle: post.community.handle,
        icon: post.community.icon,
        // The community's own flag when the listing had it; the post's NSFW
        // mark only fills in for an unknown one (communityAffinity).
        nsfw: post.community.nsfw,
        postNsfw: post.isNSFW,
      },
      Date.now(),
    );
    markSeen(post.id);
    void bumpUsage("postsOpened", Date.now());
    track("post_opened", {
      source: post.source,
      has_image: post.media.some(
        (m) => m.kind === "image" || m.kind === "gallery",
      ),
      has_video: post.media.some((m) => m.kind === "video"),
      has_link: !!post.externalLink,
      companions: companions.length, // >0 = opened a repost-collapsed card
    });
    // In split view the post opens in the detail pane, not a pushed screen.
    // Companions (the same content in other communities) ride along so the
    // Post screen can offer them; omitted when there are none.
    if (paneShown) setDetailPost({ post, companions });
    else
      navigation.navigate(
        "Post",
        companions.length ? { post, companions } : { post },
      );
  };
  return {
    splitView: paneShown,
    detailPost: detail?.post ?? null,
    detailCompanions: detail?.companions ?? NO_COMPANIONS,
    openPost,
  };
}
