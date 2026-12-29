import React, { useEffect } from "react";
import { StyleSheet } from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";

import { useTheme } from "../../theme";
import { useAnnounce } from "../../a11y";
import { playHaptic } from "../../haptics";
import { SPRING } from "../../motion";
import { JText } from "../../components/JText";
import { Glass, useGlass } from "../../components/Glass";
import { Icon } from "../../components/Icon";
import { PressableScale } from "../../components/PressableScale";

/**
 * "N new posts" — floats over the top of the feed when a fresh page 1 landed
 * while the user was already reading the cached one. The list never reflows
 * under them (FlashList's content anchoring is off in this app); tapping
 * swaps the fresh page in and starts the list at the top.
 */
export function NewPostsPill({
  count,
  onPress,
}: {
  count: number;
  onPress: () => void;
}) {
  const t = useTheme();
  const label = `${count} new ${count === 1 ? "post" : "posts"}`;
  useAnnounce(label);
  // Drops in from under the header rather than blinking on over a card.
  const shown = useSharedValue(0);
  useEffect(() => {
    shown.value = withSpring(1, SPRING.snappy);
  }, [shown]);
  const glass = useGlass();
  const dropIn = useAnimatedStyle(() => ({
    // Glass can't fade, so it grows instead.
    opacity: glass ? 1 : shown.value,
    transform: [
      { translateY: (shown.value - 1) * DROP },
      { scale: glass ? shown.value : 1 },
    ],
  }));
  return (
    <Animated.View style={[styles.wrap, dropIn]} pointerEvents="box-none">
      <PressableScale
        onPress={() => {
          playHaptic("selection");
          onPress();
        }}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint="Shows the latest posts at the top"
        hitSlop={8}
        testID="feed-new-posts"
      >
        <Glass
          prominent
          fill={t.colors.accentActive}
          style={[styles.pill, { paddingHorizontal: t.spacing.md }]}
        >
          <Icon name="arrow-up" size={14} color={t.colors.onAccent} />
          <JText
            variant="label"
            style={{ color: t.colors.onAccent, marginLeft: 6 }}
            numberOfLines={1}
          >
            {label}
          </JText>
        </Glass>
      </PressableScale>
    </Animated.View>
  );
}

/** How far the pill travels in, in points. */
const DROP = 28;

const styles = StyleSheet.create({
  wrap: {
    position: "absolute",
    top: 8,
    left: 0,
    right: 0,
    alignItems: "center",
  },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 36,
    borderRadius: 18,
  },
});
