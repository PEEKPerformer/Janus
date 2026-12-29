import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Animated from "react-native-reanimated";
import { Ionicons } from "@expo/vector-icons";
import { Vote } from "../../core/vote";
import { iconSize, useTheme } from "../theme";
import { compactNumber, spokenQuantity } from "../format";
import { playHaptic } from "../haptics";
import { useVotePop } from "../useVotePop";
import { Icon } from "./Icon";

export function VoteControl({
  score,
  userVote,
  scoreHidden,
  scoreless = false,
  onVote,
  layout = "horizontal",
  size = iconSize.md,
  target,
  allowDownvote = true,
  pending = false,
  itemKey,
}: {
  score: number;
  userVote: Vote;
  scoreHidden?: boolean;
  /** There never is a score to show (a Hacker News comment): only arrows. */
  scoreless?: boolean;
  onVote: (next: Vote) => void;
  layout?: "horizontal" | "vertical";
  /** Icon size (default 20; comments use a smaller control). */
  size?: number;
  /** Disambiguates the a11y label, e.g. "comment" -> "Upvote comment". */
  target?: string;
  /** Some instances (e.g. Hexbear) disable downvotes — hide the down arrow. */
  allowDownvote?: boolean;
  /**
   * The vote is queued in the offline outbox, not yet sent: the arrows and
   * score dim and a small clock marks the score; VoiceOver hears "pending".
   */
  pending?: boolean;
  /** What is being voted on, when a list recycles this control. */
  itemKey?: string;
}) {
  const t = useTheme();
  const upPop = useVotePop(itemKey, userVote, Vote.Up);
  const downPop = useVotePop(itemKey, userVote, Vote.Down);
  const vertical = layout === "vertical";
  const suffix = target ? ` ${target}` : "";

  // Optimistic score: reflect the user's current vote relative to a neutral base.
  const display = scoreHidden ? "•" : compactNumber(score);
  const scoreColor =
    userVote === Vote.Up
      ? t.colors.upvoteText
      : userVote === Vote.Down
        ? t.colors.downvoteText
        : t.colors.textSecondary;

  const pendingValue = pending
    ? { text: "Pending, sends when you're back online" }
    : undefined;
  const dim = pending ? styles.pending : undefined;

  const press = (dir: Vote) => () => {
    playHaptic("light");
    onVote(userVote === dir ? Vote.None : dir);
  };

  return (
    <View style={[styles.row, vertical && styles.col]}>
      <Pressable
        hitSlop={10}
        onPress={press(Vote.Up)}
        accessibilityRole="button"
        accessibilityLabel={`Upvote${suffix}`}
        accessibilityState={{ selected: userVote === Vote.Up }}
        accessibilityValue={userVote === Vote.Up ? pendingValue : undefined}
        style={[styles.hit, userVote === Vote.Up && dim]}
      >
        <Animated.View style={upPop}>
          <Ionicons
            name="arrow-up"
            size={size}
            color={
              userVote === Vote.Up ? t.colors.upvoteText : t.colors.textTertiary
            }
          />
        </Animated.View>
      </Pressable>
      <View style={dim}>
        {scoreless ? null : (
          <Text
            style={[t.type.meta, styles.score, { color: scoreColor }]}
            accessibilityLabel={`${
              scoreHidden
                ? "Score hidden"
                : `Score ${spokenQuantity(score, "point")}`
            }${pending ? ", vote pending" : ""}`}
          >
            {display}
          </Text>
        )}
        {pending ? (
          <Icon
            testID="vote-pending"
            name="time-outline"
            size={Math.max(9, Math.round(size * 0.5))}
            color={t.colors.textTertiary}
            style={styles.clock}
          />
        ) : null}
      </View>
      {allowDownvote ? (
        <Pressable
          hitSlop={10}
          onPress={press(Vote.Down)}
          accessibilityRole="button"
          accessibilityLabel={`Downvote${suffix}`}
          accessibilityState={{ selected: userVote === Vote.Down }}
          accessibilityValue={userVote === Vote.Down ? pendingValue : undefined}
          style={[styles.hit, userVote === Vote.Down && dim]}
        >
          <Animated.View style={downPop}>
            <Ionicons
              name="arrow-down"
              size={size}
              color={
                userVote === Vote.Down
                  ? t.colors.downvoteText
                  : t.colors.textTertiary
              }
            />
          </Animated.View>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center" },
  col: { flexDirection: "column" },
  // 44pt minimum touch target for the app's primary action.
  hit: {
    minWidth: 44,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  pending: { opacity: 0.55 },
  clock: { position: "absolute", top: -6, right: -4 },
  score: {
    marginHorizontal: 2,
    minWidth: 30,
    textAlign: "center",
    fontVariant: ["tabular-nums"],
  },
});
