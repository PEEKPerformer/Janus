/**
 * AiLensChip — the one verdict marker for feed cards and comment rows: a
 * small glyph + a short calm label in an outlined pill, coloured by level
 * (green human → grey lightly → amber assisted → red-orange written) and
 * always run through `readableText` so the ink clears 4.5:1 on every scheme.
 *
 * API:
 *   <AiLensChip
 *     kind: "verdict" | "pending" | "note"
 *     index?: number          // verdict level (kind="verdict")
 *     label: string           // "AI-written", "human", "judging", "too short"
 *     itemKey: string         // the post/comment id — drives the arrive-animation
 *     onPress?: () => void    // makes it a button (comment rows: detail sheet)
 *     accessibilityLabel?: string
 *     style?
 *   />
 *
 * Calm by design:
 *  - It renders at the trailing end of its row (callers place it after their
 *    flex spacer), so a verdict arriving takes free space instead of
 *    shoving the author/time over — no layout shift.
 *  - A verdict that ARRIVES while the row is on screen fades + settles in
 *    (DURATION.fade, SPRING.snappy); a row that mounts already judged (cache
 *    hit, recycled cell) renders still. Reanimated honours Reduce Motion.
 *  - Nothing is announced: bulk passes judge hundreds of comments, and the
 *    row's own accessibility label already carries "AI Lens: likely …".
 */
import React, { useLayoutEffect, useRef } from "react";
import {
  Pressable,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { Ionicons } from "@expo/vector-icons";
import { JText } from "./JText";
import type { IoniconName } from "./IconButton";
import { radius, readableText, useTheme, type Palette } from "../theme";
import { DURATION, SPRING } from "../motion";
import { chipColorFor } from "../../app/aiLensPolicy";

export type AiChipKind = "verdict" | "pending" | "note";

/** The legible ink for a verdict level on this palette (text + glyph + border). */
export function aiChipInk(index: number, colors: Palette): string {
  return readableText(chipColorFor(index), colors);
}

/** Glyph per verdict level: a check for human, sparkles for AI (filled at
 * the strongest level), a scan mark while judging, a dash for too-short. */
export function aiChipGlyph(kind: AiChipKind, index = 0): IoniconName {
  if (kind === "pending") return "scan-outline";
  if (kind === "note") return "remove-circle-outline";
  if (index <= 0) return "checkmark-circle-outline";
  return index >= 3 ? "sparkles" : "sparkles-outline";
}

export interface AiLensChipProps {
  kind: AiChipKind;
  index?: number;
  label: string;
  itemKey: string;
  onPress?: () => void;
  accessibilityLabel?: string;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}

export const AiLensChip = React.memo(function AiLensChip({
  kind,
  index = 0,
  label,
  itemKey,
  onPress,
  accessibilityLabel,
  testID,
  style,
}: AiLensChipProps) {
  const t = useTheme();
  const ink =
    kind === "verdict" ? aiChipInk(index, t.colors) : t.colors.textTertiary;
  const glyph = t.type.micro.lineHeight;

  // Animate only a verdict that arrives for the SAME item while mounted.
  const prev = useRef<{ key: string; kind: AiChipKind } | null>(null);
  const arrived =
    kind === "verdict" &&
    prev.current?.key === itemKey &&
    prev.current.kind !== "verdict";
  const opacity = useSharedValue(1);
  const scale = useSharedValue(1);
  useLayoutEffect(() => {
    if (arrived) {
      opacity.value = 0;
      scale.value = 0.85;
      opacity.value = withTiming(1, { duration: DURATION.fade });
      scale.value = withSpring(1, SPRING.snappy);
    }
    prev.current = { key: itemKey, kind };
  }, [arrived, itemKey, kind, opacity, scale]);
  const animated = useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [{ scale: scale.value }],
  }));

  const body = (
    <Animated.View
      style={[
        styles.pill,
        {
          borderColor: ink,
          borderStyle: kind === "pending" ? "dashed" : "solid",
        },
        animated,
      ]}
    >
      <Ionicons name={aiChipGlyph(kind, index)} size={glyph} color={ink} />
      <JText
        variant="micro"
        numberOfLines={1}
        style={[styles.label, { color: ink }]}
      >
        {label}
      </JText>
    </Animated.View>
  );

  if (!onPress)
    return (
      <View
        style={[styles.wrap, style]}
        testID={testID}
        accessibilityLabel={accessibilityLabel}
        accessible={!!accessibilityLabel}
      >
        {body}
      </View>
    );
  return (
    <Pressable
      onPress={onPress}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? `AI Lens: ${label}`}
      testID={testID}
      style={[styles.wrap, style]}
    >
      {body}
    </Pressable>
  );
});

const styles = StyleSheet.create({
  wrap: { marginLeft: 6, flexShrink: 0 },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.sm,
    paddingHorizontal: 4,
    paddingVertical: 1,
  },
  label: { marginLeft: 2 },
});
