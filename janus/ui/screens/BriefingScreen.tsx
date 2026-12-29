import React, { useCallback, useRef, useState } from "react";
import {
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useFocusEffect } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";

import type { RootStackParamList } from "../types";
import { useAdapters } from "../AdapterContext";
import { radius, spacing, useTheme } from "../theme";
import {
  relativeTime,
  compactNumber,
  spokenCount,
  spokenQuantity,
  spokenRelativeTime,
} from "../format";
import { spokenExcerpt } from "../spokenExcerpt";
import { EmptyView, LoadingView } from "../components/StateViews";
import { Button } from "../components/Button";
import { IconButton } from "../components/IconButton";
import { ScreenHeader } from "../components/ScreenHeader";
import { SectionHeader } from "../components/SectionHeader";
import {
  initThreadSeries,
  isFollowedSeries,
  followSeries,
} from "../../app/threadSeries";
import { initSavedSearches } from "../../app/savedSearches";
import { initThreadVisits, listHistory } from "../../app/threadVisits";
import {
  suggestSeriesFromHistory,
  dismissSeriesSuggestion,
  type SeriesSuggestion,
} from "../../app/hints";
import {
  buildBriefing,
  briefingNewsCount,
  type SeriesBriefing,
} from "../briefing";
import { useReadableInsets } from "../layout";
import { sourceTint } from "../sourceLook";
import type { SourceKind } from "../../core/ids";

type Props = NativeStackScreenProps<RootStackParamList, "Briefing">;

/** Don't re-check on every focus — megathreads move fast but not THAT fast. */
const REFRESH_MIN_MS = 3 * 60_000;

/**
 * The Briefing — mission control for megathread-heavy communities. One card
 * per followed series: today's edition, what changed since YOU last looked
 * (new edition / +N comments / unseen watch matches), and the top-scored
 * comments you haven't seen. Open the thread and the existing new-comment
 * highlighting takes over; come back and the card says "caught up".
 */
export function BriefingScreen({ navigation }: Props) {
  const readable = useReadableInsets();
  const t = useTheme();
  const { adapters, adapterForEntity } = useAdapters();

  const [items, setItems] = useState<SeriesBriefing[] | null>(null);
  const [suggestions, setSuggestions] = useState<SeriesSuggestion[]>([]);
  const [loading, setLoading] = useState(false);
  const lastRun = useRef(0);
  const runningRef = useRef(false);

  const refresh = useCallback(
    async (force: boolean) => {
      if (runningRef.current) return;
      if (!force && Date.now() - lastRun.current < REFRESH_MIN_MS) return;
      runningRef.current = true;
      setLoading(true);
      try {
        await Promise.all([
          initThreadSeries(),
          initSavedSearches(),
          initThreadVisits(),
        ]);
        // Teach from habits: series you keep reading but never followed.
        setSuggestions(
          suggestSeriesFromHistory(listHistory(), {
            isFollowed: isFollowedSeries,
          }),
        );
        const result = await buildBriefing({
          reddit: adapters.reddit,
          lemmy: adapters.lemmy,
          adapterForEntity,
        });
        setItems(result);
        lastRun.current = Date.now();
      } finally {
        runningRef.current = false;
        setLoading(false);
      }
    },
    [adapters, adapterForEntity],
  );

  useFocusEffect(
    useCallback(() => {
      void refresh(false);
    }, [refresh]),
  );

  const newsCount = items ? briefingNewsCount(items) : 0;
  const sourceColor = (source: string) =>
    sourceTint(t.colors, source as SourceKind);

  const card = (b: SeriesBriefing) => {
    const hasNews =
      b.newEdition || b.newComments > 0 || b.watches.some((w) => w.unseen > 0);
    const status = !b.edition
      ? "Couldn't find today's edition"
      : b.newEdition
        ? `New edition · ${compactNumber(b.edition.commentCount)} comments`
        : b.newComments > 0
          ? `+${compactNumber(b.newComments)} since your visit`
          : "You're caught up";
    // Spoken twin of `status` (no "·", "+", or "1.2k").
    const spokenStatus = !b.edition
      ? "Couldn't find today's edition"
      : b.newEdition
        ? `New edition, ${spokenQuantity(b.edition.commentCount, "comment")}`
        : b.newComments > 0
          ? `${spokenCount(b.newComments)} new since your visit`
          : "You're caught up";
    return (
      <Pressable
        key={b.series.id}
        onPress={() =>
          b.edition && navigation.navigate("Post", { post: b.edition })
        }
        disabled={!b.edition}
        accessibilityRole="button"
        accessibilityLabel={`${b.series.label} in ${b.series.communityHandle}${
          b.edition ? `, ${spokenRelativeTime(b.edition.createdAt)}` : ""
        }. ${spokenStatus}.`}
        style={({ pressed }) => [
          styles.card,
          {
            backgroundColor: pressed
              ? t.colors.cardPressed
              : t.colors.bgElevated,
            borderColor: hasNews ? t.colors.accent : t.colors.border,
          },
        ]}
      >
        <View style={styles.cardHead}>
          <View
            style={[
              styles.dot,
              { backgroundColor: sourceColor(b.series.source) },
            ]}
          />
          <Text
            style={[t.type.small, { color: t.colors.textSecondary }]}
            numberOfLines={1}
          >
            {b.series.communityHandle}
          </Text>
          {b.edition ? (
            <Text
              style={[
                t.type.small,
                { color: t.colors.textTertiary, marginLeft: 6 },
              ]}
            >
              · {relativeTime(b.edition.createdAt)}
            </Text>
          ) : null}
          <View style={{ flex: 1 }} />
          {hasNews ? (
            <View
              style={[styles.newPip, { backgroundColor: t.colors.accent }]}
            />
          ) : (
            <Ionicons
              name="checkmark-circle"
              size={t.iconSize.sm}
              color={t.colors.textTertiary}
            />
          )}
        </View>

        <Text
          style={[t.type.headline, { color: t.colors.text }]}
          numberOfLines={1}
        >
          {b.series.label}
        </Text>
        <Text
          style={[
            t.type.small,
            {
              color: hasNews ? t.colors.accentText : t.colors.textTertiary,
              marginTop: spacing.xxs,
              fontWeight: hasNews ? "700" : "400",
            },
          ]}
        >
          {status}
        </Text>

        {b.watches.length > 0 ? (
          <View style={styles.watchRow}>
            {b.watches.map((w) => (
              <Pressable
                key={w.watch.id}
                onPress={() =>
                  navigation.navigate("WatchResults", { id: w.watch.id })
                }
                accessibilityRole="button"
                accessibilityLabel={`Watch "${w.watch.query}", ${w.unseen} new`}
                style={[
                  styles.watchChip,
                  {
                    backgroundColor: t.colors.bg,
                    borderColor:
                      w.unseen > 0 ? t.colors.accent : t.colors.border,
                  },
                ]}
              >
                <Ionicons
                  name="notifications-outline"
                  size={11}
                  color={
                    w.unseen > 0 ? t.colors.accentText : t.colors.textTertiary
                  }
                />
                <Text
                  style={[
                    t.type.small,
                    { color: t.colors.textSecondary, marginLeft: spacing.xs },
                  ]}
                  numberOfLines={1}
                >
                  {w.watch.query}
                </Text>
                {w.unseen > 0 ? (
                  <Text
                    style={[
                      t.type.label,
                      {
                        color: t.colors.accentText,
                        marginLeft: spacing.xs,
                      },
                    ]}
                  >
                    {w.unseen}
                  </Text>
                ) : null}
              </Pressable>
            ))}
          </View>
        ) : null}

        {b.topNew.length > 0 ? (
          <View style={{ marginTop: spacing.sm }}>
            <SectionHeader
              title="Top new threads"
              inset={false}
              first
              style={styles.cardSection}
            />
            {b.topNew.map((c) => (
              <Pressable
                key={c.id}
                onPress={() =>
                  b.edition &&
                  navigation.navigate("Post", {
                    post: b.edition,
                    focusCommentId: c.id,
                  })
                }
                accessibilityRole="button"
                // A36: the comment itself, not a content-free description.
                accessibilityLabel={`${c.author.handle}, ${spokenQuantity(
                  c.score,
                  "point",
                )}, ${spokenRelativeTime(c.createdAt)}. ${spokenExcerpt(
                  c.body.text,
                  280,
                )}`}
                accessibilityHint="Opens the thread at this comment"
                style={[styles.topNewRow, { borderTopColor: t.colors.border }]}
              >
                <View style={styles.topNewMeta}>
                  <Text style={[t.type.label, { color: t.colors.accentText }]}>
                    ▲{compactNumber(c.score)}
                  </Text>
                  <Text
                    style={[
                      t.type.small,
                      { color: t.colors.textSecondary, marginLeft: 6 },
                    ]}
                    numberOfLines={1}
                  >
                    {c.author.handle}
                  </Text>
                  <Text
                    style={[
                      t.type.small,
                      { color: t.colors.textTertiary, marginLeft: 6 },
                    ]}
                  >
                    · {relativeTime(c.createdAt)}
                  </Text>
                </View>
                <Text
                  style={[t.type.small, { color: t.colors.text, marginTop: 1 }]}
                  numberOfLines={4}
                >
                  {c.body.text ?? ""}
                </Text>
              </Pressable>
            ))}
            {b.edition ? (
              <Text
                style={[
                  t.type.label,
                  {
                    color: t.colors.textTertiary,
                    marginTop: 6,
                  },
                ]}
              >
                View all {compactNumber(b.edition.commentCount)} comments →
              </Text>
            ) : null}
          </View>
        ) : null}
      </Pressable>
    );
  };

  return (
    <View style={[styles.fill, { backgroundColor: t.colors.bg }]}>
      <ScreenHeader
        title="Briefing"
        back={() => navigation.goBack()}
        subtitle={
          loading
            ? "Checking…"
            : items
              ? newsCount > 0
                ? `${newsCount} to catch up`
                : "All caught up"
              : undefined
        }
      />

      <ScrollView
        refreshControl={
          <RefreshControl
            refreshing={loading && items !== null}
            onRefresh={() => void refresh(true)}
            tintColor={t.colors.accentText}
          />
        }
        contentContainerStyle={{ ...readable, paddingBottom: 40 }}
      >
        {suggestions.length > 0 ? (
          <View>
            <SectionHeader title="From your reading" first />
            {suggestions.map((s) => (
              <View
                key={`${s.communityId} ${s.seriesKey}`}
                style={[styles.suggestRow, { borderColor: t.colors.border }]}
              >
                <View style={{ flex: 1, marginRight: 10 }}>
                  <Text
                    style={[t.type.body, { color: t.colors.text }]}
                    numberOfLines={1}
                  >
                    {s.label}
                  </Text>
                  <Text
                    style={[t.type.small, { color: t.colors.textTertiary }]}
                    numberOfLines={1}
                  >
                    {s.communityHandle} · you've read {s.editionsSeen} editions
                  </Text>
                </View>
                <Button
                  title="Follow"
                  variant="ghost"
                  size="sm"
                  haptic="light"
                  accessibilityLabel={`Follow ${s.label}`}
                  onPress={() => {
                    followSeries({
                      title: s.sampleTitle,
                      source: s.source,
                      community: {
                        id: s.communityId,
                        handle: s.communityHandle,
                      },
                    });
                    void refresh(true);
                  }}
                />
                <IconButton
                  icon="close"
                  size="sm"
                  tone="tertiary"
                  label={`Dismiss suggestion ${s.label}`}
                  onPress={() => {
                    dismissSeriesSuggestion(s.communityId, s.seriesKey);
                    setSuggestions((prev) =>
                      prev.filter(
                        (x) =>
                          !(
                            x.communityId === s.communityId &&
                            x.seriesKey === s.seriesKey
                          ),
                      ),
                    );
                  }}
                />
              </View>
            ))}
          </View>
        ) : null}

        {items === null ? (
          <LoadingView label="Checking your megathreads…" />
        ) : items.length === 0 ? (
          <EmptyView
            title="No series followed yet"
            detail="Long-press a recurring megathread in its community feed and choose “Follow thread series”. The Briefing then tracks every edition for you — new comments, your keyword watches, and the top datapoints since your last look."
            icon="newspaper-outline"
          />
        ) : (
          items.map(card)
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  cardSection: { marginTop: 0, paddingBottom: spacing.xxs },
  card: {
    marginHorizontal: spacing.md,
    marginVertical: 6,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
  },
  cardHead: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: spacing.xs,
  },
  dot: { width: 7, height: 7, borderRadius: radius.pill, marginRight: 6 },
  newPip: { width: 9, height: 9, borderRadius: radius.pill },
  watchRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    marginTop: spacing.sm,
    gap: 6,
  },
  watchChip: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radius.pill,
    borderWidth: 1,
    maxWidth: 200,
  },
  topNewRow: {
    paddingVertical: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  topNewMeta: { flexDirection: "row", alignItems: "center" },
  suggestRow: {
    flexDirection: "row",
    alignItems: "center",
    marginHorizontal: spacing.md,
    marginVertical: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
  },
});
