import React from "react";
import {
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";

import type { RootStackParamList } from "../types";
import { spacing, useTheme } from "../theme";
import { ScreenHeader } from "../components/ScreenHeader";
import { useAsync } from "../hooks";
import {
  compactNumber,
  relativeTime,
  spokenCount,
  spokenRelativeTime,
} from "../format";
import {
  loadUsageStats,
  resetUsageStats,
  type UsageStats,
} from "../../app/usageStats";
import { useReadableInsets } from "../layout";

type Props = NativeStackScreenProps<RootStackParamList, "Stats">;

const CARDS: {
  key: keyof UsageStats;
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
}[] = [
  { key: "postsOpened", label: "Posts read", icon: "book-outline" },
  { key: "votesCast", label: "Votes cast", icon: "arrow-up-circle-outline" },
  { key: "commentsPosted", label: "Comments", icon: "chatbubble-outline" },
  { key: "postsCreated", label: "Posts made", icon: "create-outline" },
];

/**
 * Your activity — fully on-device, private tallies of how you use Janus across
 * both networks. A small "year in review" surface, never uploaded anywhere.
 */
export function StatsScreen({ navigation }: Props) {
  const readable = useReadableInsets();
  const t = useTheme();
  const { data, reload } = useAsync<UsageStats>(() => loadUsageStats(), []);
  const stats = data;

  const reset = () => {
    Alert.alert("Reset stats", "Clear all your activity counters?", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Reset",
        style: "destructive",
        onPress: async () => {
          await resetUsageStats();
          reload();
        },
      },
    ]);
  };

  return (
    <View style={[styles.fill, { backgroundColor: t.colors.bg }]}>
      <ScreenHeader title="Your activity" back={() => navigation.goBack()} />
      <ScrollView
        contentContainerStyle={{
          padding: t.spacing.lg,
          paddingHorizontal: t.spacing.lg + readable.paddingHorizontal,
          paddingBottom: t.spacing.xxl + t.spacing.sm,
        }}
      >
        <View style={styles.grid}>
          {CARDS.map((c) => (
            // A36: one VoiceOver element per tile ("1.2 thousand Posts viewed").
            <View
              key={c.key}
              accessible
              accessibilityLabel={`${spokenCount(
                stats ? (stats[c.key] as number) : 0,
              )} ${c.label}`}
              style={[
                styles.card,
                {
                  backgroundColor: t.colors.card,
                  borderColor: t.colors.border,
                  borderRadius: t.radius.lg,
                },
              ]}
            >
              <Ionicons
                name={c.icon}
                size={t.iconSize.lg}
                color={t.colors.accentText}
              />
              <Text
                style={[
                  t.type.largeTitle,
                  styles.stat,
                  { color: t.colors.text },
                ]}
                maxFontSizeMultiplier={t.maxFontScale.largeTitle}
              >
                {compactNumber(stats ? (stats[c.key] as number) : 0)}
              </Text>
              <Text style={[t.type.small, { color: t.colors.textTertiary }]}>
                {c.label}
              </Text>
            </View>
          ))}
        </View>

        <Text
          accessibilityLabel={
            stats?.since
              ? `Since ${spokenRelativeTime(stats.since)}, on this device only`
              : undefined
          }
          style={[
            t.type.small,
            {
              color: t.colors.textTertiary,
              textAlign: "center",
              marginTop: t.spacing.lg,
            },
          ]}
        >
          {stats?.since
            ? `Since ${relativeTime(stats.since)} · on this device only`
            : "Counts start as you browse — stored only on this device."}
        </Text>

        <Pressable
          onPress={reset}
          accessibilityRole="button"
          accessibilityLabel="Reset stats"
          style={styles.resetBtn}
        >
          <Text style={[t.type.meta, { color: t.colors.danger }]}>
            Reset counters
          </Text>
        </Pressable>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
  card: {
    width: "47%",
    flexGrow: 1,
    alignItems: "center",
    paddingVertical: spacing.xl,
    borderWidth: StyleSheet.hairlineWidth,
  },
  stat: { marginTop: spacing.sm },
  resetBtn: {
    alignSelf: "center",
    justifyContent: "center",
    minHeight: 44,
    marginTop: spacing.xl,
    paddingHorizontal: spacing.md,
  },
});
