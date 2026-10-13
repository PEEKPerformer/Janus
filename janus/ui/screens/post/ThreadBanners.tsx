import React from "react";
import { View } from "react-native";
import { Banner } from "../../components/Banner";
import { offlineThreadMessage } from "../../planeCopy";
import { spacing } from "../../theme";

/**
 * The thread's pinned status strips (T2), on the shared Banner: locked /
 * archived, removed (moderators only), offline (from your pack — and how much
 * of the thread it holds — or from recent browsing), and the
 * follow-this-series suggestion.
 */
export function ThreadBanners({
  locked,
  archived,
  removedForMod,
  offline,
  packedAt,
  packedComments,
  commentCount,
  hasCachedComments,
  seriesPrompt,
  onFollowSeries,
  onDismissSeries,
}: {
  locked: boolean;
  archived: boolean;
  /** You moderate this community and the post is removed. */
  removedForMod: boolean;
  offline: boolean;
  packedAt: number | null;
  /** Comments in the packed page (the thread may have more). */
  packedComments?: number;
  commentCount?: number;
  hasCachedComments: boolean;
  seriesPrompt: boolean;
  onFollowSeries: () => void;
  onDismissSeries: () => void;
}) {
  const any = locked || archived || removedForMod || offline || seriesPrompt;
  if (!any) return null;
  return (
    <View>
      {archived ? (
        <Banner
          compact
          tone="warning"
          icon="archive-outline"
          message="Archived — voting and replies are closed"
          testID="thread-archived"
        />
      ) : locked ? (
        <Banner
          compact
          tone="warning"
          icon="lock-closed-outline"
          message="Locked — new comments are off"
          testID="thread-locked"
        />
      ) : null}
      {removedForMod ? (
        <Banner
          compact
          tone="warning"
          icon="close-circle-outline"
          message="Removed by moderators"
          testID="thread-removed"
        />
      ) : null}
      {offline ? (
        <Banner
          compact
          tone="info"
          icon="airplane"
          message={offlineThreadMessage({
            packedAt,
            commentsPacked: packedComments,
            commentCount,
            hasCachedComments,
          })}
          testID="thread-offline"
        />
      ) : null}
      {seriesPrompt ? (
        <Banner
          tone="info"
          icon="calendar-outline"
          message="You've read other editions of this thread — follow the series and the Briefing tracks each new one."
          primaryAction={{ label: "Follow", onPress: onFollowSeries }}
          onDismiss={onDismissSeries}
          dismissLabel="Dismiss suggestion"
          testID="thread-series"
          style={{ margin: spacing.md }}
        />
      ) : null}
    </View>
  );
}
