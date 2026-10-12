import React, { useMemo } from "react";
import { StyleSheet, Text, View } from "react-native";
import { ensureContrast, useTheme, withAlpha } from "../theme";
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
    source === "reddit"
      ? t.colors.reddit
      : source === "lemmy"
        ? t.colors.lemmy
        : t.colors.accent;
  const ink = useMemo(
    () =>
      ensureContrast(brand, [t.colors.card, t.colors.bgElevated, t.colors.bg]),
    [brand, t.colors.card, t.colors.bgElevated, t.colors.bg],
  );
  const label =
    labelOverride ??
    (source === "reddit"
      ? "reddit"
      : source === "mixed"
        ? "mixed"
        : instance.replace(/^www\./, ""));
  const fontSize = size === "xs" ? 9 : 10;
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
        style={[styles.text, { color: ink, fontSize }]}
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
  dot: { width: 5, height: 5, borderRadius: 3, marginRight: 4 },
  text: { fontWeight: "700", letterSpacing: 0.2, flexShrink: 1 },
});
