import React, { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { useTheme, withAlpha } from "../../theme";
import { JText } from "../../components/JText";
import type { RowPosition } from "../../components/ListRow";
import { SettingRowShell } from "../../components/SettingRows";
import {
  formatDuration,
  shortDay,
  spokenDuration,
  type ReadingShare,
  type WeekBucket,
} from "../../../app/usageInsights";

/**
 * The pieces of "Your Janus" (StatsScreen): the distance hero, a stat tile,
 * the 8-week column chart and the Reddit/Lemmy share bar. All colour comes
 * from theme tokens; every figure is one VoiceOver element with a spoken
 * label (never "3.2 mi" / "12h", which VoiceOver mangles).
 */

type IconName = keyof typeof Ionicons.glyphMap;

/** The one hero figure on the page: big number + unit + a comparison. */
export function DistanceHero({
  value,
  unit,
  spoken,
  comparison,
  footnote,
  testID,
}: {
  value: string;
  unit: string;
  spoken: string;
  comparison: string | null;
  footnote: string;
  testID?: string;
}) {
  const t = useTheme();
  const big = t.type.largeTitle;
  return (
    <View
      accessible
      accessibilityLabel={`Distance scrolled: ${spoken}.${
        comparison ? ` ${comparison}` : ""
      }`}
      testID={testID}
      style={[
        styles.card,
        {
          backgroundColor: t.colors.card,
          borderColor: t.colors.border,
          borderRadius: t.radius.lg,
          padding: t.spacing.lg,
          marginHorizontal: t.spacing.lg,
        },
      ]}
    >
      <View style={styles.heroLabel}>
        <Ionicons
          name="swap-vertical"
          size={t.iconSize.sm}
          color={t.colors.accentText}
        />
        <JText
          variant="caption"
          tone="secondary"
          style={{ marginLeft: t.spacing.xs }}
        >
          Distance scrolled
        </JText>
      </View>
      <View style={[styles.heroFigure, { marginTop: t.spacing.xs }]}>
        <JText
          variant="largeTitle"
          numberOfLines={1}
          adjustsFontSizeToFit
          style={{
            // The page's single hero figure (≥48pt), derived from the scale.
            fontSize: big.fontSize * 1.75,
            lineHeight: big.lineHeight * 1.75,
            letterSpacing: big.letterSpacing * 2,
          }}
        >
          {value}
        </JText>
        <JText
          variant="title"
          tone="secondary"
          style={{ marginLeft: t.spacing.xs }}
        >
          {unit}
        </JText>
      </View>
      {comparison ? (
        <JText variant="body" tone="secondary">
          {comparison}
        </JText>
      ) : null}
      <JText
        variant="small"
        tone="tertiary"
        style={{ marginTop: t.spacing.sm }}
      >
        {footnote}
      </JText>
    </View>
  );
}

/** label · value (auto-compact) · optional detail; one VoiceOver element. */
export function StatTile({
  icon,
  label,
  value,
  spoken,
  detail,
  basis,
  testID,
}: {
  icon: IconName;
  label: string;
  value: string;
  /** Full VoiceOver sentence, e.g. "1.2 thousand posts seen". */
  spoken: string;
  detail?: string;
  /** flexBasis for the grid's column count. */
  basis: `${number}%`;
  testID?: string;
}) {
  const t = useTheme();
  return (
    <View
      accessible
      accessibilityLabel={spoken}
      testID={testID}
      style={[
        styles.card,
        styles.tile,
        {
          flexBasis: basis,
          backgroundColor: t.colors.card,
          borderColor: t.colors.border,
          borderRadius: t.radius.lg,
          padding: t.spacing.md,
        },
      ]}
    >
      <Ionicons name={icon} size={t.iconSize.md} color={t.colors.accentText} />
      <JText variant="title" style={{ marginTop: t.spacing.sm }}>
        {value}
      </JText>
      <JText variant="small" tone="secondary">
        {label}
      </JText>
      {detail ? (
        <JText
          variant="small"
          tone="tertiary"
          style={{ marginTop: t.spacing.xxs }}
        >
          {detail}
        </JText>
      ) : null}
    </View>
  );
}

const PLOT_H = 96;
const BAR_MAX_W = 24;

function weekName(w: WeekBucket, isLast: boolean): string {
  return isLast ? "Last 7 days" : `${shortDay(w.start)} to ${shortDay(w.end)}`;
}

/**
 * Time in Janus per week, last 8 weeks (rolling 7-day windows, newest on
 * the right). One series, so no legend: the section title names it. The
 * selected week (default: this one) is in the accent, the rest a lighter
 * step of the same hue; its value is read out above the plot. Each column
 * is a VoiceOver button with the week and its time, so nothing is gated on
 * seeing the bars.
 */
export function WeeklyChart({
  weeks,
  testID,
}: {
  weeks: WeekBucket[];
  testID?: string;
}) {
  const t = useTheme();
  const [sel, setSel] = useState(weeks.length - 1);
  const max = Math.max(1, ...weeks.map((w) => w.minutes));
  const empty = weeks.every((w) => w.minutes === 0);
  const picked = weeks[Math.min(sel, weeks.length - 1)];
  const pickedIsLast = sel >= weeks.length - 1;
  return (
    <View
      testID={testID}
      style={[
        styles.card,
        {
          backgroundColor: t.colors.card,
          borderColor: t.colors.border,
          borderRadius: t.radius.lg,
          padding: t.spacing.lg,
          marginHorizontal: t.spacing.lg,
        },
      ]}
    >
      <View
        accessible
        accessibilityLabel={
          picked
            ? `${weekName(picked, pickedIsLast)}: ${spokenDuration(
                picked.minutes * 60000,
              )}`
            : undefined
        }
      >
        <JText variant="title">
          {picked ? formatDuration(picked.minutes * 60000) : "0m"}
        </JText>
        <JText variant="small" tone="secondary">
          {picked ? weekName(picked, pickedIsLast) : ""}
        </JText>
      </View>
      {empty ? (
        <JText
          variant="small"
          tone="tertiary"
          style={{ marginTop: t.spacing.md }}
        >
          Your weekly time shows up here as you use Janus.
        </JText>
      ) : (
        <>
          <View
            style={[
              styles.plot,
              {
                height: PLOT_H,
                marginTop: t.spacing.md,
                borderBottomColor: t.colors.border,
              },
            ]}
          >
            {weeks.map((w, i) => {
              const last = i === weeks.length - 1;
              const h =
                w.minutes > 0 ? Math.max(3, (w.minutes / max) * PLOT_H) : 0;
              return (
                <Pressable
                  key={w.start}
                  onPress={() => setSel(i)}
                  accessibilityRole="button"
                  accessibilityLabel={`${weekName(w, last)}: ${spokenDuration(
                    w.minutes * 60000,
                  )}`}
                  accessibilityState={{ selected: i === sel }}
                  testID={testID ? `${testID}-bar-${i}` : undefined}
                  // 2pt of surface between neighbouring hit areas.
                  style={[styles.col, { marginHorizontal: 1 }]}
                >
                  <View
                    style={{
                      width: "70%",
                      maxWidth: BAR_MAX_W,
                      height: h,
                      borderTopLeftRadius: 4,
                      borderTopRightRadius: 4,
                      backgroundColor:
                        i === sel
                          ? t.colors.accent
                          : withAlpha(t.colors.accent, 0.4),
                    }}
                  />
                </Pressable>
              );
            })}
          </View>
          <View
            style={[styles.axis, { marginTop: t.spacing.xs }]}
            importantForAccessibility="no-hide-descendants"
            accessibilityElementsHidden
          >
            <JText variant="small" tone="tertiary">
              {weeks[0] ? shortDay(weeks[0].start) : ""}
            </JText>
            <JText variant="small" tone="tertiary">
              This week
            </JText>
          </View>
        </>
      )}
    </View>
  );
}

/**
 * Reddit vs Lemmy share of reading: a two-segment bar (2pt surface gap)
 * plus a labelled legend — identity never rides on colour alone.
 */
export function ShareBar({
  share,
  position,
}: {
  share: ReadingShare;
  /** Injected by SettingsGroup. */
  position?: RowPosition;
}) {
  const t = useTheme();
  // Validated pair (dataviz CVD check): the dark scheme's lemmy is too light
  // against reddit, its "Active" step passes.
  const lemmyFill = t.scheme === "dark" ? t.colors.lemmyActive : t.colors.lemmy;
  const redditPct = Math.round(share.redditShare * 100);
  const lemmyPct = 100 - redditPct;
  const seg = (pct: number, color: string, left: boolean, right: boolean) =>
    pct > 0 ? (
      <View
        style={{
          flex: pct,
          backgroundColor: color,
          borderTopLeftRadius: left ? 4 : 0,
          borderBottomLeftRadius: left ? 4 : 0,
          borderTopRightRadius: right ? 4 : 0,
          borderBottomRightRadius: right ? 4 : 0,
        }}
      />
    ) : null;
  const swatch = (color: string, label: string, pct: number) => (
    <View style={styles.legendItem}>
      <View style={[styles.dot, { backgroundColor: color }]} />
      <JText
        variant="small"
        tone="secondary"
        style={{ marginLeft: t.spacing.xs }}
      >
        {label} {pct}%
      </JText>
    </View>
  );
  return (
    <SettingRowShell position={position}>
      <View
        accessible
        accessibilityLabel={`Reading share: Reddit ${redditPct} percent, Lemmy ${lemmyPct} percent`}
        testID="stats-share"
      >
        <JText variant="body">Reddit and Lemmy</JText>
        <View style={[styles.shareTrack, { marginTop: t.spacing.sm }]}>
          {seg(redditPct, t.colors.reddit, true, lemmyPct === 0)}
          {redditPct > 0 && lemmyPct > 0 ? (
            <View style={styles.shareGap} />
          ) : null}
          {seg(lemmyPct, lemmyFill, redditPct === 0, true)}
        </View>
        <View style={[styles.legend, { marginTop: t.spacing.sm }]}>
          {swatch(t.colors.reddit, "Reddit", redditPct)}
          {swatch(lemmyFill, "Lemmy", lemmyPct)}
        </View>
      </View>
    </SettingRowShell>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: StyleSheet.hairlineWidth },
  heroLabel: { flexDirection: "row", alignItems: "center" },
  heroFigure: { flexDirection: "row", alignItems: "baseline" },
  tile: { flexGrow: 1, minWidth: 0 },
  plot: {
    flexDirection: "row",
    alignItems: "flex-end",
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  col: {
    flex: 1,
    height: "100%",
    alignItems: "center",
    justifyContent: "flex-end",
  },
  axis: { flexDirection: "row", justifyContent: "space-between" },
  shareTrack: { flexDirection: "row", height: 8 },
  // The 2pt surface gap between the two segments.
  shareGap: { width: 2 },
  legend: { flexDirection: "row", flexWrap: "wrap", gap: 16 },
  legendItem: { flexDirection: "row", alignItems: "center" },
  dot: { width: 8, height: 8, borderRadius: 4 },
});
