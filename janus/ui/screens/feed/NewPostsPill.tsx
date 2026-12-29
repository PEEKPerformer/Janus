import React from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { useTheme } from "../../theme";
import { useAnnounce } from "../../a11y";
import { playHaptic } from "../../haptics";
import { JText } from "../../components/JText";
import { Icon } from "../../components/Icon";
import { SHADOW_COLOR } from "../../mediaColors";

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
  return (
    <View style={styles.wrap} pointerEvents="box-none">
      <Pressable
        onPress={() => {
          playHaptic("selection");
          onPress();
        }}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint="Shows the latest posts at the top"
        hitSlop={8}
        testID="feed-new-posts"
        style={({ pressed }) => [
          styles.pill,
          {
            backgroundColor: t.colors.accentActive,
            borderRadius: t.radius.pill,
            paddingHorizontal: t.spacing.md,
            opacity: pressed ? 0.85 : 1,
          },
        ]}
      >
        <Icon name="arrow-up" size={14} color={t.colors.onAccent} />
        <JText
          variant="label"
          style={{ color: t.colors.onAccent, marginLeft: 6 }}
          numberOfLines={1}
        >
          {label}
        </JText>
      </Pressable>
    </View>
  );
}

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
    shadowColor: SHADOW_COLOR,
    shadowOpacity: 0.18,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
  },
});
