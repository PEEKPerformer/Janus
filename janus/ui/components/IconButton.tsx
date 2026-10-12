/**
 * IconButton — an icon-only button in an always-44×44pt frame (the glyph is
 * centred, the frame is the touch target), with press-scale feedback.
 *
 * API:
 *   <IconButton
 *     icon: IoniconName                    // required
 *     label: string                        // required — the VoiceOver label
 *     onPress?: () => void
 *     onLongPress?: () => void
 *     size?="sm"|"md"|"lg"                 // glyph 16 / 20 / 24 (default "lg")
 *     glyphSize?: number                   // explicit glyph size (e.g. 26 back chevron)
 *     tone?="primary"|"secondary"|"tertiary"|"accent"|"danger"|"onMedia"|"onAccent"  (default "primary")
 *     selected?: boolean                   // accent tint + accessibilityState.selected
 *     selectedIcon?: IoniconName           // glyph when selected (e.g. "star" vs "star-outline")
 *     badge?: number | boolean             // count pill ("99+" cap) or a dot; count → accessibilityValue
 *     backdrop?: boolean                   // mediaScrim circle behind the glyph (over photos/video)
 *     haptic?: Haptic | false              // played on press (default false; global setting gates it)
 *     disabled?, hint?, testID?, style?, hitSlop?
 *   />
 *
 * Example: <IconButton icon="search" label="Search" onPress={openSearch} />
 */
import React from "react";
import {
  StyleSheet,
  View,
  type Insets,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { PressableScale } from "./PressableScale";
import { JText } from "./JText";
import { radius, useTheme, withAlpha, type Palette } from "../theme";
import { playHaptic, type Haptic } from "../haptics";

export type IoniconName = keyof typeof Ionicons.glyphMap;
export type IconTone =
  | "primary"
  | "secondary"
  | "tertiary"
  | "accent"
  | "danger"
  | "onMedia"
  | "onAccent";

export function iconToneColor(c: Palette, tone: IconTone): string {
  switch (tone) {
    case "primary":
      return c.text;
    case "secondary":
      return c.textSecondary;
    case "tertiary":
      return c.textTertiary;
    case "accent":
      return c.accentText;
    case "danger":
      return c.danger;
    case "onMedia":
      return c.onMedia;
    case "onAccent":
      return c.onAccent;
  }
}

export interface IconButtonProps {
  icon: IoniconName;
  label: string;
  onPress?: () => void;
  onLongPress?: () => void;
  size?: "sm" | "md" | "lg";
  glyphSize?: number;
  tone?: IconTone;
  selected?: boolean;
  selectedIcon?: IoniconName;
  badge?: number | boolean;
  backdrop?: boolean;
  haptic?: Haptic | false;
  disabled?: boolean;
  hint?: string;
  testID?: string;
  style?: StyleProp<ViewStyle>;
  hitSlop?: Insets | number;
}

/** "99+"-capped badge text, or null for a dot / no badge. */
export function badgeText(badge: number | boolean | undefined): string | null {
  if (typeof badge !== "number" || badge <= 0) return null;
  return badge > 99 ? "99+" : String(badge);
}

export function IconButton({
  icon,
  label,
  onPress,
  onLongPress,
  size = "lg",
  glyphSize,
  tone = "primary",
  selected,
  selectedIcon,
  badge,
  backdrop,
  haptic = false,
  disabled,
  hint,
  testID,
  style,
  hitSlop,
}: IconButtonProps) {
  const t = useTheme();
  const glyph = glyphSize ?? t.iconSize[size];
  const color = selected
    ? tone === "onMedia" || tone === "onAccent"
      ? iconToneColor(t.colors, tone)
      : t.colors.accentText
    : iconToneColor(t.colors, tone);
  const count = badgeText(badge);
  const showDot = badge === true;
  return (
    <PressableScale
      onPress={
        onPress
          ? () => {
              if (haptic) playHaptic(haptic);
              onPress();
            }
          : undefined
      }
      onLongPress={onLongPress}
      disabled={disabled}
      hitSlop={hitSlop}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ disabled: !!disabled, selected: !!selected }}
      accessibilityValue={count ? { text: `${count} new` } : undefined}
      style={[
        styles.frame,
        { minWidth: t.hit, minHeight: t.hit, opacity: disabled ? 0.4 : 1 },
        style,
      ]}
    >
      <View
        style={[
          styles.glyphWrap,
          backdrop
            ? {
                backgroundColor: t.colors.mediaScrim,
                // A faint ring keeps the circle visible over black media too.
                borderWidth: StyleSheet.hairlineWidth,
                borderColor: withAlpha(t.colors.onMedia, 0.22),
                width: glyph + 14,
                height: glyph + 14,
                borderRadius: (glyph + 14) / 2,
              }
            : null,
        ]}
      >
        <Ionicons
          name={selected && selectedIcon ? selectedIcon : icon}
          size={glyph}
          color={color}
        />
      </View>
      {count ? (
        <View
          style={[
            styles.badge,
            {
              backgroundColor: t.colors.accentActive,
              borderColor: t.colors.bgElevated,
            },
          ]}
          pointerEvents="none"
        >
          <JText variant="micro" tone="onAccent" style={styles.badgeText}>
            {count}
          </JText>
        </View>
      ) : showDot ? (
        <View
          style={[
            styles.dot,
            {
              backgroundColor: t.colors.accentActive,
              borderColor: t.colors.bgElevated,
            },
          ]}
          pointerEvents="none"
        />
      ) : null}
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  frame: { alignItems: "center", justifyContent: "center" },
  glyphWrap: { alignItems: "center", justifyContent: "center" },
  badge: {
    position: "absolute",
    top: 4,
    right: 2,
    minWidth: 16,
    minHeight: 16,
    paddingHorizontal: 4,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeText: { textAlign: "center" },
  dot: {
    position: "absolute",
    top: 9,
    right: 9,
    width: 9,
    height: 9,
    borderRadius: radius.pill,
    borderWidth: 1,
  },
});
