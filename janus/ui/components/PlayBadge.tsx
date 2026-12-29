/**
 * PlayBadge — the play button in the middle of a clip's still. Decorative:
 * whatever it sits in takes the tap and names it.
 */
import React from "react";
import { StyleSheet, View } from "react-native";
import { radius, useTheme } from "../theme";
import { Icon } from "./Icon";

export function PlayBadge({ testID }: { testID?: string }) {
  const t = useTheme();
  return (
    <View style={styles.fill} pointerEvents="none" testID={testID}>
      <View style={[styles.badge, { backgroundColor: t.colors.mediaScrim }]}>
        <Icon name="play" size={26} color={t.colors.onMedia} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
  },
  badge: {
    width: 56,
    height: 56,
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
    paddingLeft: 3,
  },
});
