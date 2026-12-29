/**
 * MediaBadge — the small dark tag in a picture's corner: how many images a
 * gallery has, "GIF" on a still that moves, the site a link's picture leads
 * to. Decorative: the card's own label already says it.
 *
 * API:
 *   <MediaBadge corner icon? label? compact? testID? />
 *     corner   — "topRight" | "bottomRight" | "bottomLeft"
 *     compact  — thumbnail-sized: tighter padding, right in the corner
 *
 * Example:
 *   <MediaBadge corner="topRight" icon="copy-outline" label="12" />
 */
import React from "react";
import { StyleSheet, View } from "react-native";
import { useTheme } from "../theme";
import { Icon } from "./Icon";
import type { IoniconName } from "./IconButton";
import { JText } from "./JText";

export function MediaBadge({
  corner,
  icon,
  label,
  compact = false,
  testID,
}: {
  corner: "topRight" | "bottomRight" | "bottomLeft";
  icon?: IoniconName;
  label?: string;
  compact?: boolean;
  testID?: string;
}) {
  const t = useTheme();
  const inset = compact ? 3 : t.spacing.sm;
  return (
    <View
      pointerEvents="none"
      testID={testID}
      style={[
        styles.badge,
        corner === "topRight" ? { top: inset } : { bottom: inset },
        corner === "bottomLeft" ? { left: inset } : { right: inset },
        {
          backgroundColor: t.colors.mediaScrim,
          borderRadius: t.radius.sm,
          paddingHorizontal: compact ? t.spacing.xs : t.spacing.sm,
          paddingVertical: compact ? t.spacing.xxs : t.spacing.xs,
        },
      ]}
    >
      {icon ? (
        <Icon
          name={icon}
          size={compact ? 10 : t.iconSize.xs}
          color={t.colors.onMedia}
        />
      ) : null}
      {label ? (
        <JText
          variant={compact ? "micro" : "small"}
          tone="onMedia"
          numberOfLines={1}
          maxScale={t.maxFontScale.micro}
          style={[
            styles.label,
            icon
              ? { marginLeft: compact ? t.spacing.xxs : t.spacing.xs }
              : null,
          ]}
        >
          {label}
        </JText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    position: "absolute",
    maxWidth: "80%",
    flexDirection: "row",
    alignItems: "center",
  },
  label: { flexShrink: 1 },
});
