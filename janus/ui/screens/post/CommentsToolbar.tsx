import React, { useEffect, useRef } from "react";
import {
  ActivityIndicator,
  Alert,
  Animated,
  Pressable,
  StyleSheet,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { radius, spacing, useTheme } from "../../theme";
import { compactNumber, spokenQuantity } from "../../format";
import { announce } from "../../a11y";
import { useReduceMotion } from "../../motion";
import { playHaptic } from "../../haptics";
import { sortIcon } from "../../sortIcons";
import { Chip } from "../../components/Chip";
import { JText } from "../../components/JText";
import type { ThreadAiSummary } from "./useThreadAiLens";
import { pauseLabel } from "../../../app/aiLensConditions";

/** A pulsing "live" dot — static under Reduce Motion. */
function LiveDot({ color }: { color: string }) {
  const reduce = useReduceMotion();
  const opacity = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (reduce) {
      opacity.setValue(1);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, {
          toValue: 0.25,
          duration: 700,
          useNativeDriver: true,
        }),
        Animated.timing(opacity, {
          toValue: 1,
          duration: 700,
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [reduce, opacity]);
  return (
    <Animated.View
      style={[styles.dot, { backgroundColor: color, opacity }]}
      accessibilityElementsHidden
      importantForAccessibility="no"
    />
  );
}

/**
 * The comments header row (T4/T5/T17/T26): "N comments" · NEW chip · sort
 * chip (opens the sort sheet; a spinner while a new sort loads) · LIVE chip
 * (only while live) · AI Lens: a progress chip while a pass runs (tap stops;
 * "paused" while Low Power / heat / background holds it), then a quiet
 * "3 of 84 likely AI" summary once comments are judged (tap: breakdown).
 */
export const CommentsToolbar = React.memo(function CommentsToolbar({
  commentCount,
  newCount,
  sortLabel,
  sortId,
  canSort,
  sortLoading,
  live,
  aiLens,
  onJumpNew,
  onOpenSort,
  onToggleLive,
  onStopScan,
}: {
  commentCount: number;
  newCount: number;
  sortLabel: string;
  sortId: string;
  canSort: boolean;
  sortLoading: boolean;
  live: boolean;
  aiLens?: ThreadAiSummary | null;
  onJumpNew: () => void;
  onOpenSort: () => void;
  onToggleLive: () => void;
  onStopScan: () => void;
}) {
  const t = useTheme();
  // A29: a new sort finished loading — say so (the list changed silently).
  const wasLoading = useRef(sortLoading);
  useEffect(() => {
    if (wasLoading.current && !sortLoading) announce(`Sorted by ${sortLabel}`);
    wasLoading.current = sortLoading;
  }, [sortLoading, sortLabel]);
  return (
    <View
      style={[
        styles.row,
        {
          borderTopColor: t.colors.border,
          backgroundColor: t.colors.bgElevated,
          paddingHorizontal: t.spacing.lg,
          gap: t.spacing.sm,
        },
      ]}
    >
      <JText
        variant="meta"
        tone="secondary"
        style={styles.count}
        // The comments section's heading for the rotor (A22), spoken in words.
        accessibilityRole="header"
        accessibilityLabel={spokenQuantity(commentCount, "comment")}
      >
        {compactNumber(commentCount)}{" "}
        {commentCount === 1 ? "comment" : "comments"}
      </JText>
      {newCount > 0 ? (
        <Chip
          label={`${newCount} new`}
          trailingIcon="arrow-down"
          selected
          onPress={onJumpNew}
          accessibilityLabel={`${newCount} new comments since your last visit`}
          hint="Jumps to the next new comment"
        />
      ) : null}
      {live ? (
        <Pressable
          onPress={() => {
            playHaptic("selection");
            onToggleLive();
          }}
          accessibilityRole="button"
          accessibilityLabel="Live mode on — comments refresh automatically"
          accessibilityHint="Double-tap to stop"
          accessibilityState={{ selected: true }}
          hitSlop={{ top: 6, bottom: 6 }}
          style={[
            styles.live,
            {
              backgroundColor: t.colors.accentActive,
              borderRadius: t.radius.pill,
            },
          ]}
        >
          <LiveDot color={t.colors.onAccent} />
          <JText variant="label" tone="onAccent" style={{ marginLeft: 6 }}>
            LIVE
          </JText>
        </Pressable>
      ) : null}
      {aiLens ? <AiLensStatus ai={aiLens} onStop={onStopScan} /> : null}
      {canSort ? (
        <View style={styles.sortWrap}>
          {sortLoading ? (
            <ActivityIndicator
              size="small"
              color={t.colors.accentText}
              style={{ marginRight: t.spacing.xs }}
              accessibilityLabel="Loading comments"
            />
          ) : null}
          <Chip
            label={sortLabel}
            icon={sortIcon(sortId)}
            trailingIcon="chevron-down"
            onPress={onOpenSort}
            haptic={false}
            accessibilityLabel={`Comment sort: ${sortLabel}`}
            hint="Opens the sort options"
          />
        </View>
      ) : null}
    </View>
  );
});

/** Spoken + visible copy for the thread's AI Lens summary (exported for tests). */
export function aiSummaryText(ai: ThreadAiSummary): {
  short: string;
  spoken: string;
} {
  const n = ai.judged;
  if (ai.likelyAi > 0)
    return {
      short: `${ai.likelyAi} of ${n} likely AI`,
      spoken: `AI Lens: ${ai.likelyAi} of ${n} judged ${n === 1 ? "comment" : "comments"} likely AI-written or assisted`,
    };
  return {
    short: `${n} judged · none AI`,
    spoken: `AI Lens: ${n} ${n === 1 ? "comment" : "comments"} judged, none likely AI`,
  };
}

function AiLensStatus({
  ai,
  onStop,
}: {
  ai: ThreadAiSummary;
  onStop: () => void;
}) {
  const t = useTheme();
  if (ai.scanning) {
    const { done, total } = ai.scanning;
    const count = total > 0 ? `${done}/${total}` : "…";
    const label = ai.paused
      ? "AI Lens paused"
      : ai.manual
        ? `AI Lens ${count} · Stop`
        : `AI Lens ${count}`;
    return (
      <Chip
        label={label}
        icon={ai.paused ? "pause-circle-outline" : "scan-outline"}
        selected={ai.manual}
        onPress={onStop}
        haptic={false}
        accessibilityLabel={
          ai.paused
            ? `AI Lens: ${pauseLabel(ai.paused)}`
            : `AI Lens is judging this thread${total > 0 ? `, ${done} of ${total}` : ""}`
        }
        hint="Double-tap to stop"
      />
    );
  }
  if (ai.judged === 0) return null;
  const { short, spoken } = aiSummaryText(ai);
  const showBreakdown = () =>
    Alert.alert(
      "AI Lens",
      `${spoken.replace("AI Lens: ", "")} (of ${ai.total} with text loaded).\n\nJudged on this device by Open Pangram. Detectors make mistakes — treat a verdict as a signal, not proof.`,
    );
  return (
    <Pressable
      onPress={showBreakdown}
      hitSlop={{ top: 10, bottom: 10 }}
      accessibilityRole="button"
      accessibilityLabel={spoken}
      accessibilityHint="Shows the breakdown"
      style={styles.aiSummary}
      testID="thread-ai-summary"
    >
      <Ionicons
        name="scan-outline"
        size={t.iconSize.xs}
        color={ai.likelyAi > 0 ? t.colors.warning : t.colors.textTertiary}
      />
      <JText
        variant="meta"
        tone={ai.likelyAi > 0 ? "secondary" : "tertiary"}
        style={{ marginLeft: t.spacing.xxs }}
        numberOfLines={1}
      >
        {short}
      </JText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  aiSummary: { flexDirection: "row", alignItems: "center", flexShrink: 1 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    paddingVertical: spacing.sm,
    minHeight: 44,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  count: { flexGrow: 1, flexShrink: 1 },
  sortWrap: { flexDirection: "row", alignItems: "center" },
  live: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: spacing.md,
    height: 32,
  },
  dot: { width: 8, height: 8, borderRadius: radius.pill },
});
