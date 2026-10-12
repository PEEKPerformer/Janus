import React, { useEffect, useRef } from "react";
import {
  ActivityIndicator,
  Animated,
  Pressable,
  StyleSheet,
  View,
} from "react-native";
import { radius, spacing, useTheme } from "../../theme";
import { compactNumber, spokenQuantity } from "../../format";
import { announce } from "../../a11y";
import { useReduceMotion } from "../../motion";
import { playHaptic } from "../../haptics";
import { sortIcon } from "../../sortIcons";
import { Chip } from "../../components/Chip";
import { JText } from "../../components/JText";
import type { ThreadScanProgress } from "../../threadAiScan";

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
 * (only while live) · AI Lens progress chip (only while scanning, tap stops).
 */
export const CommentsToolbar = React.memo(function CommentsToolbar({
  commentCount,
  newCount,
  sortLabel,
  sortId,
  canSort,
  sortLoading,
  live,
  aiScanning,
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
  aiScanning: ThreadScanProgress | null;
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
        {compactNumber(commentCount)} comments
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
      {aiScanning ? (
        <Chip
          label={`AI Lens ${
            aiScanning.total > 0
              ? `${aiScanning.done}/${aiScanning.total}`
              : "…"
          } · Stop`}
          icon="scan-outline"
          selected
          onPress={onStopScan}
          accessibilityLabel={`AI Lens is scanning this thread${
            aiScanning.total > 0
              ? `, ${aiScanning.done} of ${aiScanning.total}`
              : ""
          }`}
          hint="Double-tap to stop"
        />
      ) : null}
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

const styles = StyleSheet.create({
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
