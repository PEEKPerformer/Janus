import React from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import type { Vote } from "../../../core/vote";
import { useTheme } from "../../theme";
import { compactNumber, spokenQuantity } from "../../format";
import { VoteControl } from "../../components/VoteControl";
import { IconButton } from "../../components/IconButton";
import { JText } from "../../components/JText";

/**
 * The post footer (T4): vote · share of upvotes · comment count (opens the composer, or shows a
 * lock when replies are closed) · Save · Share. Everything else lives in the
 * nav bar's More menu.
 */
export function PostActionBar({
  score,
  vote,
  scoreHidden,
  upvoteRatio,
  allowDownvote,
  canVote,
  commentCount,
  saved,
  replyLocked,
  onVote,
  onReply,
  onToggleSave,
  onShare,
  votePending = false,
}: {
  score: number;
  vote: Vote;
  /** The vote is queued in the outbox (offline), not yet sent. */
  votePending?: boolean;
  scoreHidden: boolean;
  /** 0–1, when known: "92%" after the score. */
  upvoteRatio?: number;
  allowDownvote: boolean;
  /** False on archived threads (the vote control is hidden). */
  canVote: boolean;
  commentCount: number;
  saved: boolean;
  /** Replies are closed (locked/archived) — the count shows a lock. */
  replyLocked: boolean;
  onVote: (next: Vote) => void;
  onReply: () => void;
  onToggleSave: () => void;
  onShare: () => void;
}) {
  const t = useTheme();
  const upvoted =
    scoreHidden || upvoteRatio === undefined
      ? null
      : Math.round(upvoteRatio * 100);
  return (
    <View
      style={[
        styles.footer,
        {
          marginTop: t.spacing.lg,
          borderTopColor: t.colors.border,
          paddingTop: t.spacing.xs,
        },
      ]}
    >
      {canVote ? (
        <VoteControl
          score={score}
          userVote={vote}
          scoreHidden={scoreHidden}
          onVote={onVote}
          allowDownvote={allowDownvote}
          pending={votePending}
        />
      ) : (
        <JText
          variant="meta"
          tone="secondary"
          style={styles.staticScore}
          accessibilityLabel={
            scoreHidden ? "Score hidden" : spokenQuantity(score, "point")
          }
        >
          {scoreHidden ? "•" : `↑ ${compactNumber(score)}`}
        </JText>
      )}
      {upvoted !== null ? (
        <JText
          variant="small"
          tone="tertiary"
          numberOfLines={1}
          accessibilityLabel={`${upvoted} percent upvoted`}
          testID="post-upvote-ratio"
          style={{ marginLeft: t.spacing.xs, flexShrink: 1 }}
        >
          {upvoted}%
        </JText>
      ) : null}
      <Pressable
        onPress={onReply}
        testID="post-reply"
        accessibilityRole="button"
        accessibilityLabel={
          replyLocked
            ? `${spokenQuantity(commentCount, "comment")}. Comments are locked`
            : "Add a comment"
        }
        // The visible count, spoken in words (A32): "Add a comment, 12 comments".
        accessibilityValue={
          replyLocked
            ? undefined
            : { text: spokenQuantity(commentCount, "comment") }
        }
        style={[styles.stat, { marginLeft: t.spacing.lg, minHeight: t.hit }]}
      >
        <Ionicons
          name={replyLocked ? "lock-closed-outline" : "chatbubble-outline"}
          size={t.iconSize.sm}
          color={t.colors.textSecondary}
        />
        <JText variant="meta" tone="secondary" style={{ marginLeft: 5 }}>
          {compactNumber(commentCount)}
        </JText>
      </Pressable>
      <View style={styles.spacer} />
      <IconButton
        icon="bookmark-outline"
        selectedIcon="bookmark"
        selected={saved}
        size="md"
        tone="secondary"
        label={saved ? "Remove from saved" : "Save post"}
        onPress={onToggleSave}
      />
      <IconButton
        icon="share-outline"
        size="md"
        tone="secondary"
        label="Share post"
        onPress={onShare}
        style={{ marginRight: -12 }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  footer: {
    flexDirection: "row",
    alignItems: "center",
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  stat: { flexDirection: "row", alignItems: "center" },
  staticScore: { minHeight: 44, textAlignVertical: "center", paddingTop: 13 },
  spacer: { flex: 1 },
});
