import React, { useMemo } from "react";
import { StyleSheet, Text, View } from "react-native";
import { ensureContrast, radius, useTheme, withAlpha } from "../theme";
import { sourceTint } from "../sourceLook";
import type { SourceKind } from "../../core/ids";

/**
 * Provenance chip — shows which backend (and, for Lemmy, which instance) an
 * item came from. Used wherever cross-account streams are merged (inbox,
 * conversation list, the community drawer/picker) so the user always knows
 * where something originated.
 *
 * For a community, pass its ORIGIN as `instance` (`originKeyOf(c)` — the home
 * instance), not the account it was fetched through.
 *
 * Ink is contrast-checked against the surfaces it sits on (card, bgElevated,
 * bg) so the brand colour stays legible in both schemes.
 */
export function SourcePill({
  source,
  instance,
  size = "sm",
  label: labelOverride,
}: {
  /** "mixed" = a cross-source collection (accent-tinted, labelled "mixed"). */
  source: SourceKind | "mixed";
  instance: string;
  size?: "sm" | "xs";
  /** Replace the text. */
  label?: string;
}) {
  const t = useTheme();
  const brand =
    source === "mixed" ? t.colors.accent : sourceTint(t.colors, source);
  const ink = useMemo(
    () =>
      ensureContrast(brand, [t.colors.card, t.colors.bgElevated, t.colors.bg]),
    [brand, t.colors.card, t.colors.bgElevated, t.colors.bg],
  );
  const label =
    labelOverride ??
    (source === "reddit" || source === "mixed"
      ? source
      : source === "hn"
        ? "HN"
        : instance.replace(/^www\./, ""));
  // "sm" is type.micro; "xs" is one notch (~90%) below it — no token that
  // small exists, so derive it from micro to keep following the font scale.
  const textType =
    size === "xs"
      ? {
          ...t.type.micro,
          fontSize: Math.round(t.type.micro.fontSize * 0.9),
          lineHeight: Math.round(t.type.micro.lineHeight * 0.9),
        }
      : t.type.micro;
  return (
    <View
      style={[
        styles.pill,
        {
          borderColor: withAlpha(brand, 0.6),
          backgroundColor: withAlpha(brand, 0.1),
          borderRadius: t.radius.pill,
          paddingHorizontal: t.spacing.xs + 2,
        },
      ]}
    >
      <View style={[styles.dot, { backgroundColor: brand }]} />
      <Text
        style={[textType, styles.text, { color: ink }]}
        numberOfLines={1}
        maxFontSizeMultiplier={t.maxFontScale.micro}
      >
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  pill: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 1,
    borderWidth: StyleSheet.hairlineWidth,
    maxWidth: 140,
    flexShrink: 1,
  },
  dot: { width: 5, height: 5, borderRadius: radius.pill, marginRight: 4 },
  text: { letterSpacing: 0.2, flexShrink: 1 },
});
