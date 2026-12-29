import React, { useEffect } from "react";
import { StyleSheet } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import { useTheme } from "../../theme";
import { SPRING } from "../../motion";
import { a11yActionProps } from "../../a11y";
import { Glass, useGlass } from "../../components/Glass";
import { PressableScale } from "../../components/PressableScale";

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
  const glass = useGlass();
  // It comes with the comments, and back when the composer closes: grow in
  // rather than blink on over the text.
  const shown = useSharedValue(0);
  useEffect(() => {
    shown.value = withSpring(1, SPRING.snappy);
  }, [shown]);
  const growIn = useAnimatedStyle(() => ({
    transform: [{ scale: shown.value }],
  }));
  return (
    <Animated.View style={[styles.fab, { bottom }, growIn]}>
      <PressableScale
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
      >
        {/* It sits on the text you're reading: as glass, it's clear. */}
        <Glass
          fill={glass ? t.colors.bgElevated : t.colors.accentActive}
          style={styles.disc}
        >
          <Ionicons
            name="chevron-down"
            size={22}
            color={glass ? t.colors.text : t.colors.onAccent}
          />
        </Glass>
      </PressableScale>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  fab: { position: "absolute", right: 18 },
  disc: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
  },
});
