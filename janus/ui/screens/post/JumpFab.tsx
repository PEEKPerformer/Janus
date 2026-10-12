import React from "react";
import { Pressable, StyleSheet } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { SHADOW_COLOR } from "../../mediaColors";
import { radius, useTheme } from "../../theme";
import { PRESS_SCALE } from "../../motion";
import { a11yActionProps } from "../../a11y";

/**
 * Jump between top-level comments relative to what's on screen (T8): tap for
 * the next one, long-press for the previous one (Voyager's JumpFab).
 */
export function JumpFab({
  bottom,
  onNext,
  onPrev,
}: {
  bottom: number;
  onNext: () => void;
  onPrev: () => void;
}) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onNext}
      onLongPress={onPrev}
      accessibilityRole="button"
      accessibilityLabel="Jump to next comment"
      accessibilityHint="Long-press for the previous comment"
      {...a11yActionProps(
        [{ name: "previous", label: "Previous comment" }],
        (name) => {
          if (name === "previous") onPrev();
        },
      )}
      testID="jump-fab"
      style={({ pressed }) => [
        styles.fab,
        {
          backgroundColor: t.colors.accentActive,
          bottom,
          transform: [{ scale: pressed ? PRESS_SCALE : 1 }],
        },
      ]}
    >
      <Ionicons name="chevron-down" size={22} color={t.colors.onAccent} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  fab: {
    position: "absolute",
    right: 18,
    width: 48,
    height: 48,
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: SHADOW_COLOR,
    shadowOpacity: 0.3,
    shadowRadius: 5,
    shadowOffset: { width: 0, height: 2 },
    elevation: 5,
  },
});
