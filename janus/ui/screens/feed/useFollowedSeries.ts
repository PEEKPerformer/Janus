import { useMemo, useState } from "react";
import { Alert } from "react-native";

import { markSeen } from "../../../app/seenPosts";
import {
  seriesForCommunity,
  titleMatchesSeries,
  type FollowedSeries,
} from "../../../app/threadSeries";
import type { SourceAdapter } from "../../../core/adapter";
import type { Community, Post } from "../../../core/model";
import type { AdapterForEntity } from "./types";

/**
 * Followed thread series (megathread subs): the quick strip to today's
 * edition, shown when this community has followed series. `openSeries` opens
 * the newest matching edition already loaded, else searches the community
 * (newest first) on its own adapter. Per instance; a fresh closure each render.
 */
export function useFollowedSeries({
  community,
  communityAdapter,
  adapterForEntity,
  items,
  seriesVersion,
  openPost,
}: {
  community: Community | null;
  communityAdapter: SourceAdapter | null;
  adapterForEntity: AdapterForEntity;
  items: Post[];
  seriesVersion: number;
  openPost: (post: Post) => void;
}): {
  followedHere: FollowedSeries[];
  openingSeries: string | null;
  openSeries: (s: FollowedSeries) => Promise<void>;
} {
  const [openingSeries, setOpeningSeries] = useState<string | null>(null);
  const followedHere = useMemo(
    () => (community ? seriesForCommunity(community.id) : []),
    [community?.id, seriesVersion],
  );
  const openSeries = async (s: FollowedSeries) => {
    if (openingSeries) return;
    // Newest matching edition already in the loaded feed?
    const loaded = items
      .filter((p) => titleMatchesSeries(p.title, s.seriesKey))
      .sort((a, b) => b.createdAt - a.createdAt)[0];
    if (loaded) {
      markSeen(loaded.id);
      openPost(loaded);
      return;
    }
    // Fall back to an in-community search, newest first — works on both
    // networks via the community's own adapter.
    setOpeningSeries(s.id);
    try {
      const adapter = communityAdapter ?? adapterForEntity(community!);
      const page = await adapter.search(s.label, "posts", {
        sort: adapter.source === "reddit" ? "new" : "New",
        communityId: community!.id,
      });
      const hit = (page.items as Post[])
        .filter((p) => "title" in p && titleMatchesSeries(p.title, s.seriesKey))
        .sort((a, b) => b.createdAt - a.createdAt)[0];
      if (hit) {
        markSeen(hit.id);
        openPost(hit);
      } else {
        Alert.alert(
          "Not found",
          "Couldn't find a recent edition of this series.",
        );
      }
    } catch {
      Alert.alert("Couldn't search", "Try again in a moment.");
    } finally {
      setOpeningSeries(null);
    }
  };
  return { followedHere, openingSeries, openSeries };
}
