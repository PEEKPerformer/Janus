/**
 * AiLensStatsCard — "Your AI Lens": all-time counts in the AI Lens settings.
 *
 * API:
 *   <AiLensStatsCard
 *     autoMuted: number            // people auto-muted right now (ledger)
 *     onOpenAutoMutes: () => void  // the auto-mute review page
 *     now?: number                 // test seam
 *   />
 *
 * Container: runs the one-time backfill from the verdict cache, reads the
 * counters each render (a tiny JSON blob — the screen already re-renders as
 * the queue works) and owns "Reset stats" (with a confirmation). The view
 * ({@link AiLensStatsView}) is presentational.
 *
 * Design (dataviz method, adapted to RN + theme tokens):
 *  - Headline: judged all-time + % likely AI (moderately or fully AI).
 *  - Level split: ONE stacked horizontal bar, ordered human → fully AI, fills
 *    from the chip palette run through `readableText` (≥4.5:1 on every
 *    surface), 2px surface gaps, 4px rounded outer ends. The palette's amber
 *    and red-orange sit close under deuteranopia, so identity never rides on
 *    colour alone: a legend row per level (glyph + name + count + %), same
 *    order as the bar.
 *  - 30-day trend: emphasis form — each day's column is judged volume in a
 *    quiet neutral with its likely-AI part in the AI ink at the baseline.
 *    Touch-and-drag scrubs a day into the caption (the mobile "hover").
 *  - VoiceOver: each chart is one image element whose label is a text
 *    summary of the data ({@link levelSummary}, {@link trendSummary}).
 */
import React, { useState } from "react";
import {
  Alert,
  StyleSheet,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { JText } from "./JText";
import { ListGroup } from "./ListGroup";
import { ListRow, type RowPosition } from "./ListRow";
import { ActionRow, NavRow } from "./SettingRows";
import { aiChipGlyph, aiChipInk } from "./AiLensChip";
import { useTheme, withAlpha } from "../theme";
import { announce } from "../a11y";
import { compactNumber, spokenCount } from "../format";
import { backfillLifetimeFromCache } from "../../app/aiLens";
import {
  COMMUNITY_MIN_SAMPLE,
  CONFIDENT_AI,
  TREND_DAYS,
  lifetimeStats,
  resetLifetimeStats,
  topAiCommunities,
  type CommunityAiShare,
  type LifetimeDay,
  type LifetimeStats,
} from "../../app/aiLensLifetime";

/** Level names, human → fully AI (the bar's and the legend's order). */
export const LEVEL_NAMES = [
  "Human-written",
  "Lightly AI-assisted",
  "Moderately AI-assisted",
  "Fully AI-generated",
] as const;

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/** "Oct 2, 2026" from epoch ms (local). */
export function shortDate(ms: number): string {
  const d = new Date(ms);
  return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}

/** "Oct 2" from a local YYYY-MM-DD day key. */
export function dayLabel(day: string): string {
  const [, m, d] = day.split("-").map(Number);
  return `${MONTHS[(m || 1) - 1]} ${d || 1}`;
}

/** Whole percent, "<1%" for a non-zero sliver. */
export function pct(part: number, whole: number): string {
  if (whole <= 0 || part <= 0) return "0%";
  const p = (part / whole) * 100;
  return p < 1 ? "<1%" : `${Math.round(p)}%`;
}

const plural = (n: number, one: string, many = `${one}s`) =>
  `${spokenCount(n)} ${n === 1 ? one : many}`;

/** VoiceOver text for the level bar. */
export function levelSummary(s: LifetimeStats): string {
  const parts = s.levels.map(
    (n, i) => `${LEVEL_NAMES[i]} ${spokenCount(n)} (${pct(n, s.judged)})`,
  );
  return `${plural(s.judged, "text")} judged. ${pct(s.likelyAi, s.judged)} likely AI. ${parts.join(", ")}.`;
}

/** VoiceOver text for the 30-day trend. */
export function trendSummary(days: LifetimeDay[]): string {
  const judged = days.reduce((n, d) => n + d.judged, 0);
  const ai = days.reduce((n, d) => n + d.ai, 0);
  if (!judged) return `Last ${days.length} days: nothing judged.`;
  const active = days.filter((d) => d.judged > 0).length;
  const busiest = days.reduce((a, b) => (b.judged > a.judged ? b : a));
  const today = days[days.length - 1];
  return (
    `Last ${days.length} days: ${plural(judged, "text")} judged on ${plural(active, "day")}, ${spokenCount(ai)} likely AI (${pct(ai, judged)}). ` +
    `Busiest day ${dayLabel(busiest.day)}: ${spokenCount(busiest.judged)} judged, ${spokenCount(busiest.ai)} likely AI. ` +
    `Today: ${spokenCount(today.judged)} judged, ${spokenCount(today.ai)} likely AI.`
  );
}

/** "Since Oct 2, 2026 · includes 1.2k earlier verdicts". */
export function sinceLine(s: LifetimeStats): string {
  const base = `Since ${shortDate(s.first ?? s.since)}`;
  return s.backfilled > 0
    ? `${base} · includes ${compactNumber(s.backfilled)} earlier verdict${s.backfilled === 1 ? "" : "s"}`
    : base;
}

export interface AiLensStatsViewProps {
  stats: LifetimeStats;
  top: CommunityAiShare[];
  autoMuted: number;
  onOpenAutoMutes: () => void;
  onReset: () => void;
}

export function AiLensStatsView({
  stats: s,
  top,
  autoMuted,
  onOpenAutoMutes,
  onReset,
}: AiLensStatsViewProps) {
  const empty = s.judged === 0 && s.tooShort === 0;
  return (
    <ListGroup
      header="Your AI Lens"
      testID="ai-lens-lifetime"
      footer={
        empty
          ? "Counts start with your first check. Only counts are kept — never what you read."
          : `${sinceLine(s)}. Each text counts once; only counts are kept — never what you read. “Likely AI” = moderately or fully AI.`
      }
    >
      <StatsBody stats={s} top={top} />
      {!empty ? (
        <ListRow
          icon="sparkles"
          title="Confidently AI"
          subtitle={`Fully AI-generated at ${Math.round(CONFIDENT_AI * 100)}%+ confidence`}
          value={compactNumber(s.confident)}
          testID="ai-lens-lifetime-confident"
        />
      ) : null}
      {!empty ? (
        <ListRow
          icon="remove-circle-outline"
          title="Too short to judge"
          value={compactNumber(s.tooShort)}
        />
      ) : null}
      <NavRow
        icon="volume-mute-outline"
        title="Auto-muted"
        value={`${autoMuted} ${autoMuted === 1 ? "person" : "people"}`}
        onPress={onOpenAutoMutes}
        accessibilityLabel={`Auto-muted: ${autoMuted} ${autoMuted === 1 ? "person" : "people"}. Review`}
        testID="ai-lens-lifetime-automuted"
      />
      {!empty ? (
        <ActionRow
          icon="refresh-outline"
          title="Reset stats"
          destructive
          onPress={onReset}
          accessibilityLabel="Reset AI Lens stats"
          testID="ai-lens-lifetime-reset"
        />
      ) : null}
    </ListGroup>
  );
}

/** The non-row part of the card: headline, level bar, shares, trend, top communities. */
function StatsBody({
  stats: s,
  top,
}: {
  stats: LifetimeStats;
  top: CommunityAiShare[];
  /** Injected by ListGroup; the body draws its own bottom hairline. */
  position?: RowPosition;
}) {
  const t = useTheme();
  const c = t.colors;
  const inks = [0, 1, 2, 3].map((i) => aiChipInk(i, c));
  const kinds = s.kinds.post + s.kinds.comment;
  const sources = s.sources.reddit + s.sources.lemmy;
  return (
    <View
      style={[
        styles.body,
        {
          padding: t.spacing.lg,
          gap: t.spacing.md,
          borderBottomColor: c.border,
        },
      ]}
    >
      <View style={[styles.row, { gap: t.spacing.xl }]}>
        <Figure
          value={compactNumber(s.judged)}
          label="Judged all-time"
          spoken={`${spokenCount(s.judged)} judged all-time`}
          testID="ai-lens-lifetime-judged"
        />
        <Figure
          value={pct(s.likelyAi, s.judged)}
          label="Likely AI"
          spoken={`${pct(s.likelyAi, s.judged)} likely AI`}
          testID="ai-lens-lifetime-share"
        />
      </View>

      {s.judged > 0 ? (
        <>
          <View
            accessible
            accessibilityRole="image"
            accessibilityLabel={`Verdicts by level. ${levelSummary(s)}`}
            testID="ai-lens-level-bar"
            style={[styles.levelBar, { gap: 2 }]}
          >
            {s.levels.map((n, i) =>
              n > 0 ? (
                <View
                  key={i}
                  style={{
                    flexGrow: n,
                    flexBasis: 0,
                    minWidth: 3,
                    backgroundColor: inks[i],
                  }}
                />
              ) : null,
            )}
          </View>
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={{ gap: t.spacing.xs }}
          >
            {s.levels.map((n, i) => (
              <View key={i} style={[styles.row, { gap: t.spacing.sm }]}>
                <Ionicons
                  name={aiChipGlyph("verdict", i)}
                  size={t.iconSize.xs}
                  color={inks[i]}
                />
                <JText variant="meta" tone="secondary" style={styles.flex}>
                  {LEVEL_NAMES[i]}
                </JText>
                <JText variant="meta" style={styles.num}>
                  {compactNumber(n)}
                </JText>
                <JText
                  variant="meta"
                  tone="tertiary"
                  style={[styles.num, styles.pctCol]}
                >
                  {pct(n, s.judged)}
                </JText>
              </View>
            ))}
          </View>
        </>
      ) : null}

      {kinds > 0 || sources > 0 ? (
        <View style={{ gap: t.spacing.xxs }}>
          {kinds > 0 ? (
            <SplitRow
              label="Posts / comments"
              a={s.kinds.post}
              b={s.kinds.comment}
              spoken={`Posts ${pct(s.kinds.post, kinds)}, comments ${pct(s.kinds.comment, kinds)}`}
            />
          ) : null}
          {sources > 0 ? (
            <SplitRow
              label="Reddit / Lemmy"
              a={s.sources.reddit}
              b={s.sources.lemmy}
              spoken={`Reddit ${pct(s.sources.reddit, sources)}, Lemmy ${pct(s.sources.lemmy, sources)}`}
            />
          ) : null}
        </View>
      ) : null}

      {s.judged > 0 ? <Trend days={s.days} /> : null}

      {top.length ? (
        <View style={{ gap: t.spacing.xs }} testID="ai-lens-top-communities">
          <JText variant="label" accessibilityRole="header">
            Most AI-heavy communities
          </JText>
          {top.map((row) => (
            <View
              key={row.key}
              accessible
              accessibilityLabel={`${row.handle}: ${pct(row.ai, row.judged)} likely AI, of ${spokenCount(row.judged)} judged`}
              style={[styles.row, { gap: t.spacing.sm }]}
            >
              <JText
                variant="meta"
                tone="secondary"
                numberOfLines={1}
                style={styles.flex}
              >
                {row.handle}
              </JText>
              <JText variant="meta" style={styles.num}>
                {pct(row.ai, row.judged)}
              </JText>
              <JText variant="small" tone="tertiary" style={styles.num}>
                of {compactNumber(row.judged)}
              </JText>
            </View>
          ))}
          <JText variant="small" tone="tertiary">
            {`Share judged likely AI, among communities with ${COMMUNITY_MIN_SAMPLE}+ judged texts.`}
          </JText>
        </View>
      ) : null}
    </View>
  );
}

function Figure({
  value,
  label,
  spoken,
  testID,
}: {
  value: string;
  label: string;
  spoken: string;
  testID?: string;
}) {
  return (
    <View accessible accessibilityLabel={spoken} testID={testID}>
      <JText variant="largeTitle">{value}</JText>
      <JText variant="small" tone="tertiary">
        {label}
      </JText>
    </View>
  );
}

function SplitRow({
  label,
  a,
  b,
  spoken,
}: {
  label: string;
  a: number;
  b: number;
  spoken: string;
}) {
  const t = useTheme();
  return (
    <View
      accessible
      accessibilityLabel={spoken}
      style={[styles.row, { gap: t.spacing.sm }]}
    >
      <JText variant="meta" tone="secondary" style={styles.flex}>
        {label}
      </JText>
      <JText variant="meta" style={styles.num}>
        {pct(a, a + b)} / {pct(b, a + b)}
      </JText>
    </View>
  );
}

/** Column height of the trend chart. */
const TREND_H = 48;

function Trend({ days }: { days: LifetimeDay[] }) {
  const t = useTheme();
  const c = t.colors;
  const aiInk = aiChipInk(3, c);
  const rest = withAlpha(c.textTertiary, 0.35);
  const peak = Math.max(1, ...days.map((d) => d.judged));
  const [width, setWidth] = useState(0);
  const [picked, setPicked] = useState<number | null>(null);
  const pick = (e: GestureResponderEvent) => {
    if (width <= 0) return;
    const i = Math.floor((e.nativeEvent.locationX / width) * days.length);
    setPicked(Math.max(0, Math.min(days.length - 1, i)));
  };
  const shown = days[picked ?? days.length - 1];
  return (
    <View style={{ gap: t.spacing.xs }}>
      <View style={[styles.row, { gap: t.spacing.sm }]}>
        <JText variant="label" style={styles.flex}>
          Last {TREND_DAYS} days
        </JText>
        <JText
          variant="small"
          tone="tertiary"
          style={styles.num}
          testID="ai-lens-trend-caption"
        >
          {picked === null ? "Today" : dayLabel(shown.day)}:{" "}
          {compactNumber(shown.judged)} judged · {compactNumber(shown.ai)} AI
        </JText>
      </View>
      <View
        accessible
        accessibilityRole="image"
        accessibilityLabel={trendSummary(days)}
        testID="ai-lens-trend"
        onLayout={(e: LayoutChangeEvent) =>
          setWidth(e.nativeEvent.layout.width)
        }
        onStartShouldSetResponder={() => true}
        onResponderGrant={pick}
        onResponderMove={pick}
        onResponderRelease={() => setPicked(null)}
        onResponderTerminate={() => setPicked(null)}
        onResponderTerminationRequest={() => true}
        style={[
          styles.trend,
          {
            height: TREND_H,
            gap: 2,
            borderBottomColor: c.border,
          },
        ]}
      >
        {days.map((d, i) => {
          const h = d.judged ? Math.max(2, (d.judged / peak) * TREND_H) : 0;
          const aiH = d.judged ? (d.ai / d.judged) * h : 0;
          return (
            <View
              key={d.day}
              style={[
                styles.column,
                {
                  height: h,
                  opacity: picked === null || picked === i ? 1 : 0.45,
                },
              ]}
            >
              <View style={{ flexGrow: 1, backgroundColor: rest }} />
              {d.ai > 0 ? (
                <View
                  style={{ height: Math.max(1, aiH), backgroundColor: aiInk }}
                />
              ) : null}
            </View>
          );
        })}
      </View>
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={[styles.row, { gap: t.spacing.md }]}
      >
        <Key color={aiInk} label="Likely AI" />
        <Key color={rest} label="Other judged" />
        <View style={styles.flex} />
        <JText variant="small" tone="tertiary" style={styles.num}>
          peak {compactNumber(peak)}/day
        </JText>
      </View>
    </View>
  );
}

function Key({ color, label }: { color: string; label: string }) {
  const t = useTheme();
  return (
    <View style={[styles.row, { gap: t.spacing.xs }]}>
      <View style={[styles.swatch, { backgroundColor: color }]} />
      <JText variant="small" tone="secondary">
        {label}
      </JText>
    </View>
  );
}

/**
 * The settings card: backfills once, reads the counters, resets on
 * confirmation.
 */
export function AiLensStatsCard({
  autoMuted,
  onOpenAutoMutes,
  now,
}: {
  autoMuted: number;
  onOpenAutoMutes: () => void;
  now?: number;
}) {
  // One-time seed from the verdict cache (a no-op on every later mount).
  useState(() => {
    backfillLifetimeFromCache(now);
    return null;
  });
  const [version, setVersion] = useState(0);
  // Re-read on every render: the screen re-renders as the queue works, and
  // the blob is tiny. `version` forces a re-read after a reset.
  void version;
  const stats = lifetimeStats(now);
  const top = topAiCommunities(3);
  const confirmReset = () =>
    Alert.alert(
      "Reset AI Lens stats?",
      "All-time counts, the 30-day trend and community rankings start over from today. Verdicts and auto-mutes aren't affected.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Reset",
          style: "destructive",
          onPress: () => {
            resetLifetimeStats(now);
            setVersion((v) => v + 1);
            announce("AI Lens stats reset");
          },
        },
      ],
    );
  return (
    <AiLensStatsView
      stats={stats}
      top={top}
      autoMuted={autoMuted}
      onOpenAutoMutes={onOpenAutoMutes}
      onReset={confirmReset}
    />
  );
}

const styles = StyleSheet.create({
  body: { borderBottomWidth: StyleSheet.hairlineWidth },
  row: { flexDirection: "row", alignItems: "center" },
  flex: { flex: 1, minWidth: 0 },
  num: { fontVariant: ["tabular-nums"] },
  pctCol: { minWidth: 36, textAlign: "right" },
  levelBar: {
    flexDirection: "row",
    height: 12,
    borderRadius: 4,
    overflow: "hidden",
  },
  trend: {
    flexDirection: "row",
    alignItems: "flex-end",
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  column: {
    flex: 1,
    maxWidth: 24,
    borderTopLeftRadius: 2,
    borderTopRightRadius: 2,
    overflow: "hidden",
  },
  swatch: { width: 8, height: 8, borderRadius: 2 },
});
