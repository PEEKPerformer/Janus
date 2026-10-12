import React from "react";
import { Pressable, StyleSheet } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { visuallyHidden } from "../../a11y";
import { SHADOW_COLOR } from "../../mediaColors";
import { radius, useTheme } from "../../theme";

/**
 * The floating "new post" button (X22), pinned to the feed column's corner.
 *
 * A27: it paints over the list, so it must come after the list in the tree —
 * where VoiceOver, swiping through an endless feed, never reaches it. The
 * feed renders {@link ComposeA11yButton} right after its header for VoiceOver
 * and hides this one from it (`hiddenFromAccessibility`).
 */
export function ComposeFab({
  bottom,
  onPress,
  hiddenFromAccessibility = false,
}: {
  bottom: number;
  onPress: () => void;
  hiddenFromAccessibility?: boolean;
}) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel="Create a new post"
      accessibilityElementsHidden={hiddenFromAccessibility}
      importantForAccessibility={
        hiddenFromAccessibility ? "no-hide-descendants" : "auto"
      }
      testID="feed-compose"
      style={[styles.fab, { backgroundColor: t.colors.accentActive, bottom }]}
    >
      <Ionicons name="create-outline" size={26} color={t.colors.onAccent} />
    </Pressable>
  );
}

/** VoiceOver's "Create a new post", early in the feed's reading order (A27). */
export function ComposeA11yButton({ onPress }: { onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel="Create a new post"
      testID="feed-compose-a11y"
      style={visuallyHidden}
    />
  );
}

const styles = StyleSheet.create({
  fab: {
    position: "absolute",
    right: 20,
    width: 56,
    height: 56,
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: SHADOW_COLOR,
    shadowOpacity: 0.3,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 3 },
    elevation: 6,
  },
});
