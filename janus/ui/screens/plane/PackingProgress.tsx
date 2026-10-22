import React, { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";

import { useTheme, radius, spacing } from "../../theme";
import { JText } from "../../components/JText";
import { Button } from "../../components/Button";
import { Wormhole } from "../../components/Wormhole";
import { progressBarA11y } from "../../progressA11y";
import type { PackProgress } from "../../../app/packer";
import { etaLabel, formatBytes, packEtaMs } from "../../../app/packPlanner";
import { packWaitMessage } from "../../planeCopy";

/**
 * The manual pack's takeover: where it is, how long is left (from the rate
 * so far, not a guess made before it started), how much has landed, and a
 * Stop that KEEPS what's packed.
 */
export function PackingProgress({
  progress,
  onStop,
  onBrowse,
}: {
  progress: PackProgress | null;
  onStop: () => void;
  /** Leave Plane Mode: the pack keeps running behind the feed. */
  onBrowse?: () => void;
}) {
  const t = useTheme();
  // Re-derive the ETA every few seconds even between items.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(id);
  }, []);

  const packing = progress?.phase === "pack";
  const pct =
    packing && progress.total > 0 ? progress.done / progress.total : 0;
  // From the packer's measured per-thread rate (fetched threads only — not
  // gathering, skipped or paused time), counting down between reports.
  const eta = packing
    ? etaLabel(packEtaMs(progress, Math.max(now, Date.now())))
    : null;
  const bytes = progress?.bytes
    ? `${formatBytes(progress.bytes)} so far`
    : null;
  // Waiting out a rate limit: the countdown replaces the ETA.
  const waitUntil = progress?.waitUntil;
  const status = waitUntil
    ? packWaitMessage(progress.waitingOn, waitUntil, Math.max(now, Date.now()))
    : packing
      ? [
          eta
            ? eta[0].toUpperCase() + eta.slice(1)
            : "Working out the time left…",
          bytes,
        ]
          .filter(Boolean)
          .join(" · ")
      : "Getting your list ready…";
  const current = progress
    ? progress.phase === "gather"
      ? `Gathering ${progress.title}`
      : `${progress.done} of ${progress.total} · ${progress.title}`
    : "Starting…";

  return (
    <View style={styles.wrap}>
      <Wormhole />
      <JText variant="title" style={styles.title}>
        Packing for your flight
      </JText>
      <JText
        variant="small"
        tone="secondary"
        style={styles.center}
        testID="pack-progress-status"
      >
        {status}
      </JText>
      <View
        {...progressBarA11y(
          "Packing progress",
          pct,
          packing
            ? [`${progress.done} of ${progress.total} threads`, eta]
                .filter(Boolean)
                .join(", ")
            : "gathering threads",
        )}
        style={[styles.track, { backgroundColor: t.colors.border }]}
      >
        <View
          style={[
            styles.fill,
            {
              backgroundColor: t.colors.accent,
              width: `${Math.round(pct * 100)}%`,
            },
          ]}
        />
      </View>
      <JText
        variant="small"
        tone="tertiary"
        numberOfLines={1}
        // The bar's value carries the count; "12 of 40" twice reads badly.
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        {current}
      </JText>
      <JText
        variant="small"
        tone="tertiary"
        style={[styles.center, { marginTop: t.spacing.lg }]}
      >
        No need to wait here: it packs in the background while you browse. Keep
        Janus open. If you leave the app, packing pauses and picks up when
        you’re back.
      </JText>
      {onBrowse ? (
        <Button
          title="Browse while it packs"
          icon="newspaper-outline"
          hint="Go back to your feed. Packing keeps going."
          onPress={onBrowse}
          fullWidth
          style={{ marginTop: t.spacing.lg }}
          testID="pack-browse"
        />
      ) : null}
      <Button
        title="Stop"
        variant="secondary"
        accessibilityLabel="Stop packing"
        hint="Keeps everything packed so far. You can continue later."
        onPress={onStop}
        style={{ marginTop: onBrowse ? t.spacing.sm : t.spacing.lg }}
        testID="pack-stop"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    alignItems: "center",
    paddingHorizontal: spacing.xxl,
    paddingTop: 28,
    paddingBottom: spacing.lg,
  },
  title: { marginTop: 18, textAlign: "center" },
  center: { marginTop: 6, textAlign: "center" },
  track: {
    height: 4,
    borderRadius: radius.pill,
    alignSelf: "stretch",
    marginTop: 18,
    marginBottom: spacing.sm,
    overflow: "hidden",
  },
  fill: { height: 4, borderRadius: radius.pill },
});
