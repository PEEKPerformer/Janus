import React, { useCallback, useMemo } from "react";
import { StyleSheet, View } from "react-native";

import { PostCard, type PostCardProps } from "../../components/PostCard";
import { DRAWER_EDGE_WIDTH } from "../../components/CommunityDrawer";
import { SwipeableVoteRow } from "../../components/SwipeableVoteRow";
import { useTheme, withAlpha } from "../../theme";
import type { SwipeConfig } from "../../../app/settingsStore";
import type { AiVerdict } from "../../../app/aiLens";
import type { FeedEntry } from "../../../app/crosspostCollapse";
import { Vote } from "../../../core/vote";
import type { Post } from "../../../core/model";

/** Stable (created-once) handlers every feed row shares. */
export interface FeedRowActions {
  /** Open the post; `companions` = its repost-collapse companion posts. */
  open: (post: Post, companions: Post[]) => void;
  menu: (post: Post) => void;
  vote: (post: Post, dir: Vote) => void;
  save: (post: Post) => void;
  openCommunity: (c: Post["community"]) => void;
  openMerged: (post: Post, companions: Post[]) => void;
  openLinkedPost: (post: Post) => void;
  openImage: NonNullable<PostCardProps["onOpenImage"]>;
}

export interface FeedRowProps {
  entry: FeedEntry;
  /** The post with optimistic vote/save state applied. */
  shown: Post;
  guest: boolean;
  /** There's an account to save it to. Absent: whoever can vote can save. */
  canSave?: boolean;
  allowDownvote: boolean;
  swipe: SwipeConfig;
  haptics: boolean;
  compact: boolean;
  showSource: boolean;
  aiVerdict?: AiVerdict;
  showHumanChip: boolean;
  aiPending: boolean;
  actions: FeedRowActions;
  /** The post open in the split view's detail pane (I4). */
  selected?: boolean;
}

const withoutSave = (swipe: SwipeConfig): SwipeConfig => {
  const keep = (a: SwipeConfig["rightShort"]) => (a === "save" ? "none" : a);
  return {
    rightShort: keep(swipe.rightShort),
    rightLong: keep(swipe.rightLong),
    leftShort: keep(swipe.leftShort),
    leftLong: keep(swipe.leftLong),
  };
};

/**
 * One list row: swipe-to-vote around a PostCard. Memo'd, with per-row stable
 * callbacks, so a vote or an AI verdict re-renders only the row it touches
 * (and PostCard's own memo holds).
 */
export const FeedRow = React.memo(function FeedRow({
  entry,
  shown,
  guest,
  canSave = !guest,
  allowDownvote,
  swipe,
  haptics,
  compact,
  showSource,
  aiVerdict,
  showHumanChip,
  aiPending,
  actions,
  selected = false,
}: FeedRowProps) {
  const t = useTheme();
  const post = entry.post;
  const companions = entry.companions;
  const onPress = useCallback(
    () => actions.open(post, companions),
    [actions, post, companions],
  );
  const onMenu = useCallback(() => actions.menu(post), [actions, post]);
  const onUpvote = useCallback(
    () => actions.vote(post, Vote.Up),
    [actions, post],
  );
  const onDownvote = useCallback(
    () => actions.vote(post, Vote.Down),
    [actions, post],
  );
  const onSave = useCallback(() => actions.save(post), [actions, post]);
  // A throw that would save does nothing where there's nothing to save to.
  const slots = useMemo(
    () => (canSave ? swipe : withoutSave(swipe)),
    [canSave, swipe],
  );
  const onOpenMerged = useCallback(
    () => actions.openMerged(post, companions),
    [actions, post, companions],
  );
  const row = (
    <SwipeableVoteRow
      enabled={!guest}
      allowDownvote={allowDownvote}
      userVote={shown.userVote}
      saved={shown.saved}
      config={slots}
      haptics={haptics}
      // D2: leave the left edge to the drawer's edge-open swipe.
      edgeBackInset={DRAWER_EDGE_WIDTH}
      backing={{
        horizontal: t.spacing.md,
        vertical: t.spacing.sm / 2,
        radius: t.radius.lg,
      }}
      onUpvote={onUpvote}
      onDownvote={onDownvote}
      onSave={canSave ? onSave : undefined}
    >
      <PostCard
        post={shown}
        companions={companions}
        onPress={onPress}
        onLongPress={onMenu}
        onMore={onMenu}
        onOpenCommunity={actions.openCommunity}
        onOpenMerged={onOpenMerged}
        onOpenPost={actions.openLinkedPost}
        onOpenImage={actions.openImage}
        // Guests can't vote or save; instances without downvotes don't get one.
        onUpvote={guest ? undefined : onUpvote}
        onDownvote={guest || !allowDownvote ? undefined : onDownvote}
        onSave={canSave ? onSave : undefined}
        compact={compact}
        showSource={showSource}
        aiVerdict={aiVerdict}
        showHumanChip={showHumanChip}
        aiPending={aiPending}
        dimRead
        selected={selected}
      />
    </SwipeableVoteRow>
  );
  if (!selected) return row;
  // I4: the row whose post is in the detail pane — a tint and an accent bar
  // over the row (touches pass through).
  return (
    <View testID="feed-row-selected">
      {row}
      <View
        pointerEvents="none"
        style={[
          StyleSheet.absoluteFill,
          {
            backgroundColor: withAlpha(t.colors.accent, 0.08),
            borderLeftWidth: 3,
            borderLeftColor: t.colors.accentActive,
          },
        ]}
      />
    </View>
  );
});
