import React from "react";
import { Pressable, StyleSheet } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { SHADOW_COLOR } from "../../mediaColors";
import { radius, useTheme } from "../../theme";

/** The floating "new post" button (X22). */
export function ComposeFab({
  bottom,
  onPress,
}: {
  bottom: number;
  onPress: () => void;
}) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel="Create a new post"
      style={[styles.fab, { backgroundColor: t.colors.accentActive, bottom }]}
    >
      <Ionicons name="create-outline" size={26} color={t.colors.onAccent} />
    </Pressable>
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
