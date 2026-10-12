import { useState } from "react";
import { useWindowDimensions } from "react-native";

import { recordCommunityVisit } from "../../../app/communityAffinity";
import { markSeen } from "../../../app/seenPosts";
import { bumpUsage } from "../../../app/usageStats";
import { track } from "../../../app/analytics";
import type { Post } from "../../../core/model";
import type { FeedNavigation } from "./types";

const NO_COMPANIONS: Post[] = [];

/**
 * Opening a post: iPad/wide split view puts it in the detail pane, otherwise
 * it pushes the Post screen. Records usage either way.
 *
 * `openPost` is deliberately a fresh closure every render (not memoized).
 */
export function useSplitDetail({
  navigation,
  splitViewSetting,
}: {
  navigation: Pick<FeedNavigation, "navigate">;
  splitViewSetting: boolean;
}): {
  splitView: boolean;
  detailPost: Post | null;
  /** The detail post's repost-collapse companions (other communities). */
  detailCompanions: Post[];
  openPost: (post: Post, companions?: Post[]) => void;
} {
  const { width } = useWindowDimensions();
  // iPad/wide: feed list on the left, the selected post in a detail pane.
  const splitView = width >= 720 && splitViewSetting;
  const [detail, setDetailPost] = useState<{
    post: Post;
    companions: Post[];
  } | null>(null);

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
    if (splitView) setDetailPost({ post, companions });
    else
      navigation.navigate(
        "Post",
        companions.length ? { post, companions } : { post },
      );
  };
  return {
    splitView,
    detailPost: detail?.post ?? null,
    detailCompanions: detail?.companions ?? NO_COMPANIONS,
    openPost,
  };
}
