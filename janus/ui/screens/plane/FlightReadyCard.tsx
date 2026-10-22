import React from "react";
import { StyleSheet, View } from "react-native";

import { useTheme, spacing } from "../../theme";
import { JText } from "../../components/JText";
import { Button } from "../../components/Button";
import { SegmentedControl } from "../../components/SegmentedControl";
import { formatBytes, type PackEstimate } from "../../../app/packPlanner";
import { PACK_BUDGETS_MB } from "../../../app/packPrefs";

export const budgetLabel = (mb: number): string =>
  mb >= 1000 ? `${mb / 1000} GB` : `${mb} MB`;

const BUDGET_OPTIONS = PACK_BUDGETS_MB.map((mb) => ({
  id: String(mb),
  label: budgetLabel(mb),
}));

/**
 * "Get ready for a flight" — the one-tap path: pick how much room to use,
 * see what that buys (live), pack. The plan (Read Later, Saved, series, your
 * feed and favorite communities, images if they fit) is computed by
 * `planSmartPack`; everything is still adjustable below.
 */
export function FlightReadyCard({
  budgetMB,
  onBudget,
  estimate,
  contents,
  includeImages,
  offline,
  busy,
  onPack,
}: {
  budgetMB: number;
  onBudget: (mb: number) => void;
  estimate: PackEstimate;
  /** "Read Later, Saved, your feed and 6 favorite communities" */
  contents: string;
  includeImages: boolean;
  offline: boolean;
  busy: boolean;
  onPack: () => void;
}) {
  const t = useTheme();
  // What the pack will actually be — the max size is only a ceiling.
  const summary = [
    `About ${formatBytes(estimate.bytes)}`,
    `${estimate.threads} threads`,
    `~${estimate.minutes} min`,
  ].join(" · ");
  return (
    <View
      style={[
        styles.card,
        { backgroundColor: t.colors.card, borderRadius: t.radius.md },
      ]}
      testID="pack-flight-ready"
    >
      <JText variant="headline" accessibilityRole="header">
        Get ready for a flight
      </JText>
      <JText variant="small" tone="secondary" style={styles.line}>
        One tap packs threads, comments{includeImages ? " and images" : ""} to
        read with zero signal.
      </JText>
      <SegmentedControl
        label="Pack up to"
        value={String(budgetMB)}
        options={BUDGET_OPTIONS}
        onChange={(v) => onBudget(Number(v))}
        disabled={busy}
        style={{ marginTop: t.spacing.md }}
        testID="pack-budget"
      />
      <JText
        variant="small"
        tone="secondary"
        style={{ marginTop: t.spacing.sm }}
        testID="pack-smart-estimate"
      >
        {contents}
        {includeImages ? "" : " (text only to fit)"}
      </JText>
      <JText variant="label" style={styles.line}>
        {summary}
      </JText>
      <Button
        title={offline ? "Connect to pack" : "Pack for my flight"}
        icon="airplane"
        onPress={onPack}
        disabled={offline || busy || estimate.threads === 0}
        loading={busy}
        haptic="medium"
        fullWidth
        accessibilityLabel={`Pack for my flight, ${summary.replace(/~/g, "about ")}`}
        style={{ marginTop: t.spacing.md }}
        testID="pack-smart"
      />
      <JText
        variant="small"
        tone="tertiary"
        style={{ marginTop: t.spacing.sm, textAlign: "center" }}
      >
        Packs in the background while you browse. Keep Janus open.
      </JText>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    marginHorizontal: spacing.lg,
    marginBottom: spacing.sm,
    padding: spacing.lg,
  },
  line: { marginTop: spacing.xxs },
});
