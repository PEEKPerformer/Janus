import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, StyleSheet, View, useWindowDimensions } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";

import type { RootStackParamList } from "../types";
import { useTheme } from "../theme";
import { SettingsGroup } from "../components/ListGroup";
import { ListRow } from "../components/ListRow";
import { SectionHeader } from "../components/SectionHeader";
import { ActionRow, NavRow, ToggleRow } from "../components/SettingRows";
import { showToast } from "../components/Toast";
import { compactNumber, spokenCount, spokenQuantity } from "../format";
import {
  SettingsPageLayout,
  type SettingsNav,
} from "./settings/SettingsLayout";
import {
  DistanceHero,
  ShareBar,
  StatTile,
  WeeklyChart,
} from "./stats/StatsWidgets";
import {
  displayStreak,
  getUsageStats,
  isUsageTracking,
  migrateLegacyUsage,
  resetUsageStats,
  setUsageTracking,
  type ScrollSurface,
  type UsageStats,
} from "../../app/usageStats";
import { distanceSummary } from "../../app/usageDistance";
import {
  favoriteHour,
  formatDuration,
  hourLabel,
  longDate,
  readingShare,
  spokenDuration,
  weeklyMinutes,
} from "../../app/usageInsights";

type Props = NativeStackScreenProps<RootStackParamList, "Stats">;

const SURFACE_LABELS: Record<ScrollSurface, string> = {
  feed: "Your feeds",
  gallery: "Gallery view",
  thread: "Comment threads",
  reel: "Reel",
  profile: "Profiles",
  inbox: "Inbox",
  search: "Search",
};

/** "5 days" / "1 day" (also the spoken form). */
const days = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;

/**
 * Your Janus — fun all-time stats, counted only on this device: how far
 * you've scrolled (with a landmark to picture it), what you've read and
 * written, time in the app, streaks and an 8-week activity chart. Nothing
 * about WHAT you read is kept — only counts. Opt-out and reset live at the
 * bottom.
 */
export function StatsScreen({ navigation }: Props) {
  const t = useTheme();
  const { width, fontScale } = useWindowDimensions();
  const [tracking, setTracking] = useState(isUsageTracking);
  const [stats, setStats] = useState<UsageStats>(() => getUsageStats());
  const [now, setNow] = useState(() => Date.now());
  const refresh = useCallback(() => {
    setNow(Date.now());
    setStats(getUsageStats());
  }, []);
  useEffect(() => {
    let live = true;
    // v1 Keychain counters fold in once; show them when they land.
    void migrateLegacyUsage().then(() => live && refresh());
    const unsub = navigation.addListener?.("focus", refresh);
    return () => {
      live = false;
      unsub?.();
    };
  }, [navigation, refresh]);

  const dist = useMemo(
    () => distanceSummary(stats.scrollPoints),
    [stats.scrollPoints],
  );
  const weeks = useMemo(() => weeklyMinutes(stats, now), [stats, now]);
  const favHour = favoriteHour(stats);
  const share = readingShare(stats);
  const streak = displayStreak(stats, now);
  const topSurface = (
    Object.entries(stats.scrollBySurface) as [ScrollSurface, number][]
  ).sort((a, b) => b[1] - a[1])[0];

  // Columns follow the room the text needs, not just the window.
  const cols = fontScale >= 1.6 ? 1 : width >= 600 ? 3 : 2;
  const basis: `${number}%` = cols === 1 ? "100%" : cols === 2 ? "45%" : "30%";

  const reset = () =>
    Alert.alert(
      "Reset your stats?",
      "Every count, your streaks and the distance scrolled go back to zero. This can't be undone.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Reset",
          style: "destructive",
          onPress: async () => {
            await resetUsageStats();
            refresh();
            showToast({
              message: "Stats reset",
              icon: "checkmark-circle",
              tone: "success",
            });
          },
        },
      ],
    );

  const toggleTracking = (on: boolean) => {
    setUsageTracking(on);
    setTracking(on);
  };

  const tiles: {
    key: string;
    icon: React.ComponentProps<typeof StatTile>["icon"];
    label: string;
    value: string;
    spoken: string;
    detail?: string;
  }[] = [
    {
      key: "time",
      icon: "time-outline",
      label: "Time in Janus",
      value: formatDuration(stats.foregroundMs),
      spoken: `${spokenDuration(stats.foregroundMs)} in Janus`,
    },
    {
      key: "seen",
      icon: "eye-outline",
      label: "Posts seen",
      value: compactNumber(stats.postsSeen),
      spoken: `${spokenQuantity(stats.postsSeen, "post")} seen`,
    },
    {
      key: "opened",
      icon: "book-outline",
      label: "Threads opened",
      value: compactNumber(stats.postsOpened),
      spoken: `${spokenQuantity(stats.postsOpened, "thread")} opened`,
    },
    {
      key: "comments",
      icon: "chatbubbles-outline",
      label: "Comments read",
      value: compactNumber(stats.commentsRead),
      spoken: `${spokenQuantity(stats.commentsRead, "comment")} read`,
    },
    {
      key: "votes",
      icon: "arrow-up-circle-outline",
      label: "Votes cast",
      value: compactNumber(stats.votesCast),
      spoken: `${spokenQuantity(stats.votesCast, "vote")} cast${
        stats.upvotes + stats.downvotes > 0
          ? `: ${spokenCount(stats.upvotes)} up, ${spokenCount(stats.downvotes)} down`
          : ""
      }`,
      detail:
        stats.upvotes + stats.downvotes > 0
          ? `${compactNumber(stats.upvotes)} up · ${compactNumber(stats.downvotes)} down`
          : undefined,
    },
    {
      key: "saves",
      icon: "bookmark-outline",
      label: "Saves",
      value: compactNumber(stats.saves),
      spoken: spokenQuantity(stats.saves, "save"),
    },
    {
      key: "images",
      icon: "image-outline",
      label: "Images viewed",
      value: compactNumber(stats.imagesViewed),
      spoken: `${spokenQuantity(stats.imagesViewed, "image")} viewed`,
    },
    {
      key: "videos",
      icon: "play-circle-outline",
      label: "Videos played",
      value: compactNumber(stats.videosPlayed),
      spoken: `${spokenQuantity(stats.videosPlayed, "video")} played`,
    },
    {
      key: "written",
      icon: "chatbubble-ellipses-outline",
      label: "Comments written",
      value: compactNumber(stats.commentsPosted),
      spoken: `${spokenQuantity(stats.commentsPosted, "comment")} written`,
    },
    {
      key: "posted",
      icon: "create-outline",
      label: "Posts written",
      value: compactNumber(stats.postsCreated),
      spoken: `${spokenQuantity(stats.postsCreated, "post")} written`,
    },
  ];

  const footnote = stats.since
    ? `Since ${longDate(stats.since)} · on this device only`
    : tracking
      ? "Counting starts as you browse · on this device only"
      : "Tracking is off";

  return (
    <SettingsPageLayout
      title="Your Janus"
      navigation={navigation as unknown as SettingsNav}
      testID="stats-screen"
    >
      <View style={{ marginTop: t.spacing.sm }}>
        <DistanceHero
          value={dist.distance.value}
          unit={dist.distance.unit}
          spoken={dist.distance.spoken}
          comparison={dist.comparison}
          footnote={footnote}
          testID="stats-hero"
        />
      </View>

      <SectionHeader title="All time" />
      <View
        style={[
          styles.grid,
          { gap: t.spacing.md, marginHorizontal: t.spacing.lg },
        ]}
      >
        {tiles.map(({ key, ...tile }) => (
          <StatTile
            key={key}
            {...tile}
            basis={basis}
            testID={`stats-tile-${key}`}
          />
        ))}
      </View>

      <SectionHeader title="Time per week" />
      <WeeklyChart weeks={weeks} testID="stats-weekly" />

      <SettingsGroup header="Streaks">
        <ListRow
          icon="flame-outline"
          title="Current streak"
          value={days(streak)}
          testID="stats-streak-current"
        />
        <ListRow
          icon="trophy-outline"
          title="Longest streak"
          value={days(stats.longestStreak)}
          testID="stats-streak-longest"
        />
        <ListRow
          icon="calendar-outline"
          title="Days with Janus"
          value={compactNumber(stats.activeDays)}
          valueLabel={spokenQuantity(stats.activeDays, "day")}
          testID="stats-active-days"
        />
      </SettingsGroup>

      <SettingsGroup header="Habits">
        {share ? <ShareBar share={share} /> : null}
        {favHour != null ? (
          <ListRow
            icon="sunny-outline"
            title="Favorite time"
            value={hourLabel(favHour)}
            testID="stats-favorite-hour"
          />
        ) : null}
        {topSurface ? (
          <ListRow
            icon="swap-vertical-outline"
            title="Most scrolled"
            value={SURFACE_LABELS[topSurface[0]]}
            testID="stats-top-surface"
          />
        ) : null}
        <ListRow
          icon="airplane-outline"
          title="Offline reading"
          value={formatDuration(stats.offlineMs)}
          valueLabel={spokenDuration(stats.offlineMs)}
          testID="stats-offline"
        />
        <ListRow
          icon="cloud-download-outline"
          title="Plane Mode packs"
          value={compactNumber(stats.packsBuilt)}
          valueLabel={spokenQuantity(stats.packsBuilt, "pack")}
          testID="stats-packs"
        />
        <NavRow
          icon="scan-outline"
          title="AI Lens stats"
          onPress={() => navigation.navigate("AiLens")}
          testID="stats-ai-lens"
        />
      </SettingsGroup>

      <SettingsGroup
        header="Privacy"
        footer="Counted on this device only and never sent anywhere. Only numbers are kept — nothing about what you read or write."
      >
        <ToggleRow
          label="Track my activity stats"
          icon="stats-chart-outline"
          value={tracking}
          onChange={toggleTracking}
          testID="stats-tracking"
        />
        <ActionRow
          title="Reset stats"
          icon="trash-outline"
          destructive
          onPress={reset}
          testID="stats-reset"
        />
      </SettingsGroup>
    </SettingsPageLayout>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: "row", flexWrap: "wrap" },
});
