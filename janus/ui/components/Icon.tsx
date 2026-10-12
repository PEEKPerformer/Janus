/**
 * Icon — an Ionicons glyph that is decorative by default. RN `<Text>` (which
 * Ionicons renders) is a VoiceOver element on iOS, so a bare glyph becomes an
 * empty focus stop. `<Icon>` hides itself from accessibility unless you give
 * it a `label`, in which case it is announced as an image with that label.
 *
 * API:
 *   <Icon name size? color? style? label? testID? />
 *     name: IoniconName           // required
 *     size?: number               // default theme iconSize.md (20)
 *     color?: string              // default theme textSecondary
 *     label?: string              // makes it a labelled image; omit for decoration
 *
 * Example:
 *   <Icon name="cloud-offline-outline" size={t.iconSize.lg} color={t.colors.textTertiary} />
 *   <Icon name="lock-closed" size={14} label="Locked" />
 */
import React from "react";
import type { StyleProp, TextStyle } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useTheme } from "../theme";
import type { IoniconName } from "./IconButton";

export function Icon({
  name,
  size,
  color,
  style,
  label,
  testID,
}: {
  name: IoniconName;
  size?: number;
  color?: string;
  style?: StyleProp<TextStyle>;
  label?: string;
  testID?: string;
}) {
  const t = useTheme();
  const decorative = !label;
  return (
    <Ionicons
      name={name}
      size={size ?? t.iconSize.md}
      color={color ?? t.colors.textSecondary}
      style={style}
      testID={testID}
      accessible={!decorative}
      accessibilityLabel={label}
      accessibilityRole={decorative ? undefined : "image"}
      accessibilityElementsHidden={decorative}
      importantForAccessibility={decorative ? "no-hide-descendants" : "yes"}
    />
  );
}
