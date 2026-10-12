/**
 * Button — text (+ optional icon) button with press-scale feedback.
 *
 * API:
 *   <Button
 *     title: string
 *     onPress: () => void
 *     variant?="primary"|"secondary"|"ghost"|"destructive"   (default "primary")
 *         primary     = accentActive fill + onAccent text (contrast-safe for any accent)
 *         secondary   = card fill, hairline border, text colour
 *         ghost       = no fill, accentText label (inline / tertiary actions)
 *         destructive = card fill, hairline border, danger label
 *     size?="sm"|"md"        // md: 44pt tall; sm: 32pt visual, hitSlop to 44 (default "md")
 *     icon?: IoniconName     // leading glyph
 *     loading?: boolean      // spinner replaces the icon; press disabled
 *     disabled?: boolean
 *     fullWidth?: boolean    // stretch to the container
 *     haptic?: Haptic|false  // default false
 *     accessibilityLabel?: string   // defaults to title
 *     hint?, testID?, style?
 *   />
 *
 * Example: <Button title="Try again" icon="refresh" onPress={retry} />
 */
import React from "react";
import {
  ActivityIndicator,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { PressableScale } from "./PressableScale";
import { JText } from "./JText";
import type { IoniconName } from "./IconButton";
import { useTheme } from "../theme";
import { playHaptic, type Haptic } from "../haptics";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "destructive";

export interface ButtonProps {
  title: string;
  onPress: () => void;
  variant?: ButtonVariant;
  size?: "sm" | "md";
  icon?: IoniconName;
  loading?: boolean;
  disabled?: boolean;
  fullWidth?: boolean;
  haptic?: Haptic | false;
  accessibilityLabel?: string;
  hint?: string;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}

export function Button({
  title,
  onPress,
  variant = "primary",
  size = "md",
  icon,
  loading,
  disabled,
  fullWidth,
  haptic = false,
  accessibilityLabel,
  hint,
  testID,
  style,
}: ButtonProps) {
  const t = useTheme();
  const c = t.colors;
  const fill =
    variant === "primary"
      ? c.accentActive
      : variant === "ghost"
        ? "transparent"
        : c.card;
  const ink =
    variant === "primary"
      ? c.onAccent
      : variant === "ghost"
        ? c.accentText
        : variant === "destructive"
          ? c.danger
          : c.text;
  const bordered = variant === "secondary" || variant === "destructive";
  const sm = size === "sm";
  const inert = !!disabled || !!loading;
  return (
    <PressableScale
      onPress={() => {
        if (inert) return;
        if (haptic) playHaptic(haptic);
        onPress();
      }}
      disabled={inert}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityHint={hint}
      accessibilityState={{ disabled: inert, busy: !!loading }}
      hitSlop={sm ? { top: 6, bottom: 6 } : undefined}
      style={[
        styles.base,
        {
          backgroundColor: fill,
          borderRadius: t.radius.pill,
          minHeight: sm ? 32 : t.hit,
          paddingHorizontal: sm ? t.spacing.md : t.spacing.lg,
          opacity: disabled ? 0.45 : 1,
        },
        bordered && {
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: c.border,
        },
        fullWidth ? styles.fullWidth : null,
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator
          size="small"
          color={ink}
          style={{ marginRight: t.spacing.sm }}
        />
      ) : icon ? (
        <Ionicons
          name={icon}
          size={sm ? t.iconSize.sm : t.iconSize.md - 2}
          color={ink}
          style={{ marginRight: t.spacing.xs + 2 }}
        />
      ) : null}
      <View style={styles.labelWrap}>
        <JText
          variant={sm ? "label" : "headline"}
          // md buttons are full-size actions that may grow (and wrap) with
          // Dynamic Type; sm ones sit in tight rows.
          maxScale={sm ? 1.5 : 2.0}
          numberOfLines={sm ? 1 : 2}
          style={{ color: ink }}
        >
          {title}
        </JText>
      </View>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  base: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
  },
  fullWidth: { alignSelf: "stretch" },
  labelWrap: { flexShrink: 1 },
});
