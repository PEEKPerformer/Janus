import React from "react";
import { StyleSheet, View } from "react-native";

import { useTheme, spacing } from "../../theme";
import { JText } from "../../components/JText";
import { Button } from "../../components/Button";
import { Icon } from "../../components/Icon";
import { spokenRelativeTime } from "../../format";
import { freshnessLabel, packGapsLine, packStatsLine } from "../../planeCopy";
import type { PackSession, PackStats } from "../../../app/offlinePack";
import type { PackFreshness } from "../../../app/packPlanner";

/**
 * "What's onboard": the pack at a glance — how much, how fresh, what's
 * missing — plus Continue for an interrupted pack and a quiet Refresh.
 */
export function PackSummaryCard({
  packedAt,
  stats,
  freshness,
  openSession,
  offline,
  busy,
  onContinue,
  onRefresh,
  imagesOnCache = false,
  autoContinues = false,
  refreshing = false,
}: {
  packedAt: number;
  stats: PackStats;
  freshness: PackFreshness;
  /** An interrupted pack run that can be continued. */
  openSession: PackSession | null;
  offline: boolean;
  /** Something is packing (buttons disabled). */
  busy: boolean;
  /**
   * The automatic refresh is at it now (the banner above says so): what the
   * last run left undone, and the ways to restart it, would contradict that.
   */
  refreshing?: boolean;
  /** Auto-refresh is on: a cut-off pack finishes itself (see shouldAutoRefresh). */
  autoContinues?: boolean;
  onContinue: () => void;
  onRefresh: () => void;
  /**
   * Some rows' images live only in iOS's image cache (packed before durable
   * pack files), which clears them after about a week.
   */
  imagesOnCache?: boolean;
}) {
  const t = useTheme();
  const gaps = packGapsLine(stats);
  const tone = refreshing
    ? t.colors.textSecondary
    : freshness === "fresh"
      ? t.colors.success
      : freshness === "aging"
        ? t.colors.textSecondary
        : t.colors.warning;
  const interrupted = refreshing
    ? null
    : openSession?.reason === "offline"
      ? "Packing lost its connection before it finished."
      : openSession?.reason === "rateLimited"
        ? "Packing paused: the server asked Janus to slow down. Continue in a few minutes."
        : openSession
          ? "Packing stopped before it finished."
          : null;
  return (
    <View
      style={[
        styles.card,
        { backgroundColor: t.colors.card, borderRadius: t.radius.md },
      ]}
      testID="pack-summary"
    >
      <View style={styles.titleRow} accessible accessibilityRole="header">
        <Icon
          name="airplane"
          size={t.iconSize.md}
          color={t.colors.accentText}
        />
        <JText variant="headline" style={styles.flex}>
          Your pack
        </JText>
        <JText variant="label" style={{ color: tone }}>
          {refreshing ? "Refreshing" : freshnessLabel(freshness)}
        </JText>
      </View>
      <JText variant="body" style={{ marginTop: t.spacing.xs }}>
        {packStatsLine(stats)}
      </JText>
      <JText variant="small" tone="secondary" style={styles.line}>
        Packed {spokenRelativeTime(packedAt)}
      </JText>
      {gaps ? (
        <JText variant="small" tone="secondary" style={styles.line}>
          {gaps}
        </JText>
      ) : null}
      {freshness === "old" && imagesOnCache ? (
        <JText variant="small" tone="warning" style={styles.line}>
          iOS clears cached images after about a week — refresh before you fly.
        </JText>
      ) : null}
      {interrupted ? (
        <>
          <JText variant="small" tone="warning" style={styles.line}>
            {interrupted} Everything packed so far is kept
            {autoContinues && openSession?.reason !== "stopped"
              ? ", and it finishes on its own once you're online in Janus."
              : "."}
          </JText>
          <Button
            title={offline ? "Continue when you're online" : "Continue packing"}
            icon="play"
            onPress={onContinue}
            disabled={offline || busy}
            fullWidth
            style={{ marginTop: t.spacing.md }}
            testID="pack-continue"
          />
        </>
      ) : refreshing ? null : (
        <Button
          title={offline ? "Refresh when you're online" : "Refresh pack"}
          icon="refresh"
          variant="secondary"
          onPress={onRefresh}
          disabled={offline || busy}
          fullWidth
          style={{ marginTop: t.spacing.md }}
          testID="pack-refresh"
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    marginHorizontal: spacing.lg,
    marginBottom: spacing.sm,
    padding: spacing.lg,
  },
  titleRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  flex: { flex: 1 },
  line: { marginTop: spacing.xxs },
});
