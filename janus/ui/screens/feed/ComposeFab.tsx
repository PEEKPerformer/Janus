import React from "react";
import { Pressable, StyleSheet } from "react-native";

import { visuallyHidden } from "../../a11y";
import { useTheme } from "../../theme";
import { Glass } from "../../components/Glass";
import { Icon } from "../../components/Icon";
import { PressableScale } from "../../components/PressableScale";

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
    <PressableScale
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel="Create a new post"
      accessibilityElementsHidden={hiddenFromAccessibility}
      importantForAccessibility={
        hiddenFromAccessibility ? "no-hide-descendants" : "auto"
      }
      testID="feed-compose"
      style={[styles.fab, { bottom }]}
    >
      <Glass prominent fill={t.colors.accentActive} style={styles.disc}>
        <Icon name="create-outline" size={26} color={t.colors.onAccent} />
      </Glass>
    </PressableScale>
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
  fab: { position: "absolute", right: 20 },
  disc: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: "center",
    justifyContent: "center",
  },
});
