/**
 * JText — themed Text. Applies a `t.type` variant, a semantic colour tone and
 * the variant's Dynamic Type cap (`maxFontScale`) so chrome never clips.
 *
 * API:
 *   <JText
 *     variant?="largeTitle"|"title"|"headline"|"body"|"label"|"meta"|"small"|"caption"|"micro"  (default "body")
 *     tone?="primary"|"secondary"|"tertiary"|"accent"|"danger"|"success"|"warning"|"onAccent"|"onMedia"  (default "primary")
 *     maxScale?={number}      // overrides the variant cap (e.g. CHROME_MAX_FONT_SCALE)
 *     ref?                    // forwarded to the Text (React 19 ref-as-prop), e.g. for a11y focusOn
 *     ...any Text prop (numberOfLines, style, accessibilityRole, …)
 *   >text</JText>
 *
 * `tone="accent"` uses `accentText` (contrast-safe), not raw `accent`.
 */
import React from "react";
import { Text, type TextProps } from "react-native";
import { useTheme, type Palette, type TypeVariant } from "../theme";

export type TextTone =
  | "primary"
  | "secondary"
  | "tertiary"
  | "accent"
  | "danger"
  | "success"
  | "warning"
  | "onAccent"
  | "onMedia";

/** Resolve a semantic tone to a palette colour. */
export function toneColor(colors: Palette, tone: TextTone): string {
  switch (tone) {
    case "primary":
      return colors.text;
    case "secondary":
      return colors.textSecondary;
    case "tertiary":
      return colors.textTertiary;
    case "accent":
      return colors.accentText;
    case "danger":
      return colors.danger;
    case "success":
      return colors.success;
    case "warning":
      return colors.warning;
    case "onAccent":
      return colors.onAccent;
    case "onMedia":
      return colors.onMedia;
  }
}

export interface JTextProps extends TextProps {
  variant?: TypeVariant;
  tone?: TextTone;
  maxScale?: number;
  /** React 19 ref-as-prop: reaches the underlying Text (e.g. for focusOn). */
  ref?: React.Ref<Text>;
}

export function JText({
  variant = "body",
  tone = "primary",
  maxScale,
  style,
  ...rest
}: JTextProps) {
  const t = useTheme();
  return (
    <Text
      maxFontSizeMultiplier={maxScale ?? t.maxFontScale[variant]}
      {...rest}
      style={[t.type[variant], { color: toneColor(t.colors, tone) }, style]}
    />
  );
}
