import React, { useCallback, useEffect, useRef, useState } from "react";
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
import { ActionSheet, type ActionItem } from "../components/ActionSheet";
import { Banner } from "../components/Banner";
import { EmptyView, LoadingView } from "../components/StateViews";
import { showToast } from "../components/Toast";
import { resolveCommunityRef } from "../communityNav";
import { playHaptic } from "../haptics";
import { useOffline } from "../hooks";
import { Button } from "../components/Button";
import { IconButton } from "../components/IconButton";
import { ScreenHeader } from "../components/ScreenHeader";
import { SectionHeader } from "../components/SectionHeader";
import {
  initThreadSeries,
  isFollowedSeries,
  followSeries,
  listAllSeries,
  restoreSeries,
  unfollowSeriesById,
  type FollowedSeries,
} from "../../app/threadSeries";
import { isOffline } from "../../app/offline";
import type { Comment, CommunityRef } from "../../core/model";
import type { JanusId } from "../../core/ids";
import { ForbiddenError, NotFoundError } from "../../core/errors";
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

/** The series' community, from what following it kept. */
const communityRefOf = (s: FollowedSeries): CommunityRef => ({
  id: s.communityId as JanusId,
  name: s.communityHandle.replace(/^[!@]?(r\/|c\/)?/i, "").split("@")[0],
  handle: s.communityHandle,
});

/** Hacker News shows nobody else a comment's points; Reddit hides new ones'. */
const scoreless = (c: Comment): boolean => c.source === "hn" || c.scoreHidden;

/** Why a card has no news to give, or nothing when it was checked. */
function troubleWith(b: SeriesBriefing): string | null {
  const { error, series } = b;
  if (!error) return b.edition ? null : "No recent edition found";
  if (error instanceof ForbiddenError || error instanceof NotFoundError)
    return `Couldn't open ${series.communityHandle}. It may be private or gone.`;
  return b.edition ? null : "Couldn't check for a new edition";
}

/**
 * A card per followed series, in the order they're listed: from `news`, else
 * the one in `had`. A series unfollowed while a run was underway stays gone,
 * and one followed again keeps its card though the run never asked for it.
 */
function followedCards(
  news: SeriesBriefing[],
  had: SeriesBriefing[] | null,
): SeriesBriefing[] {
  return listAllSeries().flatMap(
    ({ id }) =>
      news.find((b) => b.series.id === id) ??
      had?.find((b) => b.series.id === id) ??
      [],
  );
}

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
  const [pulled, setPulled] = useState(false);
  const [menuFor, setMenuFor] = useState<SeriesBriefing | null>(null);
  const offline = useOffline();
  const lastRun = useRef(0);
  const runningRef = useRef(false);
  const again = useRef(false);
  const itemsRef = useRef(items);
  itemsRef.current = items;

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
        const result = await buildBriefing(
          {
            reddit: adapters.reddit,
            lemmy: adapters.lemmy,
            adapterForEntity,
          },
          {
            previous: itemsRef.current ?? undefined,
            // Series are asked one after another: show each as it's in.
            onItem: (item) => setItems((cur) => followedCards([item], cur)),
          },
        );
        setItems((cur) => followedCards(result, cur));
        // Nothing was asked offline: check on the next look.
        if (!isOffline()) lastRun.current = Date.now();
      } finally {
        runningRef.current = false;
        setLoading(false);
        setPulled(false);
        if (again.current) {
          again.current = false;
          void refresh(true);
        }
      }
    },
    [adapters, adapterForEntity],
  );

  useFocusEffect(
    useCallback(() => {
      void refresh(false);
    }, [refresh]),
  );

  // Back online: the cards that couldn't be checked can be now.
  const wasOffline = useRef(offline);
  useEffect(() => {
    if (wasOffline.current && !offline) void refresh(true);
    wasOffline.current = offline;
  }, [offline, refresh]);

  const unfollow = (b: SeriesBriefing) => {
    unfollowSeriesById(b.series.id);
    setItems((cur) => cur?.filter((x) => x.series.id !== b.series.id) ?? null);
    showToast({
      message: `Unfollowed ${b.series.label}`,
      icon: "calendar-outline",
      action: {
        label: "Undo",
        onPress: () => {
          restoreSeries(b.series);
          setItems((cur) => followedCards(cur ?? [], [b]));
          // A run underway may have begun without it: go again after.
          again.current = runningRef.current;
        },
      },
    });
  };

  const openCommunity = (s: FollowedSeries) =>
    void resolveCommunityRef(adapterForEntity, communityRefOf(s)).then(
      (community) =>
        community
          ? navigation.push("Community", { community })
          : showToast({
              message: `Couldn't open ${s.communityHandle}`,
              icon: "alert-circle-outline",
              tone: "warning",
            }),
    );

  const openMenu = (b: SeriesBriefing) => {
    playHaptic("medium");
    setMenuFor(b);
  };
  const menuItems: ActionItem[] = menuFor
    ? [
        {
          label: `Open ${menuFor.series.communityHandle}`,
          icon: "people-outline",
          disabled: offline,
          onPress: () => openCommunity(menuFor.series),
        },
        {
          label: "Unfollow series",
          icon: "calendar-outline",
          destructive: true,
          onPress: () => unfollow(menuFor),
        },
      ]
    : [];

  const newsCount = items ? briefingNewsCount(items) : 0;
  const unchecked = items?.filter((b) => b.error).length ?? 0;
  const sourceColor = (source: string) =>
    sourceTint(t.colors, source as SourceKind);

  const card = (b: SeriesBriefing) => {
    const hasNews =
      b.newEdition || b.newComments > 0 || b.watches.some((w) => w.unseen > 0);
    const trouble = troubleWith(b);
    const status = trouble
      ? trouble
      : !b.edition || (b.error && !hasNews)
        ? "Nothing new at the last check"
        : b.newEdition
          ? `New edition · ${compactNumber(b.edition.commentCount)} comments`
          : b.newComments > 0
            ? `+${compactNumber(b.newComments)} since your visit`
            : "You're caught up";
    // Spoken twin of `status` (no "·", "+", or "1.2k").
    const spokenStatus =
      trouble || !b.edition || (b.error && !hasNews)
        ? status
        : b.newEdition
          ? `New edition, ${spokenQuantity(b.edition.commentCount, "comment")}`
          : b.newComments > 0
            ? `${spokenCount(b.newComments)} new since your visit`
            : "You're caught up";
    return (
      // The heading, the menu, each watch and each comment are controls of
      // their own: one big button around them hid the rest from VoiceOver.
      <View
        key={b.series.id}
        style={[
          styles.card,
          {
            backgroundColor: t.colors.bgElevated,
            borderColor: hasNews ? t.colors.accent : t.colors.border,
          },
        ]}
        testID={`briefing-${b.series.id}`}
      >
        <View style={styles.cardTop}>
          <Pressable
            onPress={() =>
              b.edition
                ? navigation.navigate("Post", { post: b.edition })
                : openMenu(b)
            }
            onLongPress={() => openMenu(b)}
            accessibilityRole="button"
            accessibilityLabel={`${b.series.label} in ${b.series.communityHandle}${
              b.edition ? `, ${spokenRelativeTime(b.edition.createdAt)}` : ""
            }. ${spokenStatus}.`}
            accessibilityHint={
              b.edition ? undefined : "Opens actions for this series"
            }
            style={({ pressed }) => [
              styles.fill,
              { opacity: pressed ? 0.6 : 1 },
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
                style={[
                  t.type.small,
                  { color: t.colors.textSecondary, flexShrink: 1 },
                ]}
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
              {hasNews ? (
                <View
                  style={[styles.newPip, { backgroundColor: t.colors.accent }]}
                />
              ) : b.edition && !b.error ? (
                <Ionicons
                  name="checkmark-circle"
                  size={t.iconSize.sm}
                  color={t.colors.textTertiary}
                  style={{ marginLeft: 6 }}
                />
              ) : null}
            </View>

            <Text
              style={[t.type.headline, { color: t.colors.text }]}
              numberOfLines={2}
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
          </Pressable>
          <IconButton
            icon="ellipsis-horizontal"
            size="md"
            tone="tertiary"
            label={`More for ${b.series.label}`}
            onPress={() => setMenuFor(b)}
            style={styles.cardMenu}
          />
        </View>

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
                hitSlop={10}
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
              // With no scores to go by they're only the newest.
              title={
                b.topNew.every(scoreless) ? "New comments" : "Top new threads"
              }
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
                accessibilityLabel={`${c.author.handle}, ${
                  scoreless(c) ? "" : `${spokenQuantity(c.score, "point")}, `
                }${spokenRelativeTime(c.createdAt)}. ${spokenExcerpt(
                  c.body.text,
                  280,
                )}`}
                accessibilityHint="Opens the thread at this comment"
                style={[styles.topNewRow, { borderTopColor: t.colors.border }]}
              >
                <View style={styles.topNewMeta}>
                  {scoreless(c) ? null : (
                    <Text
                      style={[
                        t.type.label,
                        { color: t.colors.accentText, marginRight: 6 },
                      ]}
                    >
                      ▲{compactNumber(c.score)}
                    </Text>
                  )}
                  <Text
                    style={[t.type.small, { color: t.colors.textSecondary }]}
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
              <Pressable
                onPress={() =>
                  b.edition && navigation.navigate("Post", { post: b.edition })
                }
                accessibilityRole="button"
                accessibilityLabel={`View all ${spokenQuantity(
                  b.edition.commentCount,
                  "comment",
                )}`}
                hitSlop={10}
                style={{ paddingTop: 6 }}
              >
                <Text style={[t.type.label, { color: t.colors.textTertiary }]}>
                  View all {compactNumber(b.edition.commentCount)} comments →
                </Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </View>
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
            : items?.length
              ? newsCount > 0
                ? `${newsCount} to catch up`
                : unchecked > 0
                  ? "Not up to date"
                  : "All caught up"
              : undefined
        }
      />

      <ScrollView
        refreshControl={
          <RefreshControl
            refreshing={pulled}
            onRefresh={() => {
              setPulled(true);
              void refresh(true);
            }}
            tintColor={t.colors.accentText}
          />
        }
        contentContainerStyle={{ ...readable, paddingBottom: 40 }}
        testID="briefing-list"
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
                    // A run underway doesn't know it: go again after.
                    again.current = runningRef.current;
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

        {items?.length && (offline || unchecked > 0) && !loading ? (
          <Banner
            tone="warning"
            icon={offline ? "cloud-offline-outline" : undefined}
            message={
              offline
                ? "You're offline. This is what Janus knew at the last check."
                : unchecked === items.length
                  ? "Couldn't check for new editions. This is from the last check."
                  : `Couldn't check ${unchecked} of ${items.length} series just now.`
            }
            secondaryAction={
              offline
                ? undefined
                : { label: "Try again", onPress: () => void refresh(true) }
            }
            testID="briefing-unchecked"
          />
        ) : null}
        {items === null || (items.length === 0 && loading) ? (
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
      <ActionSheet
        visible={!!menuFor}
        title={menuFor?.series.label}
        items={menuItems}
        onClose={() => setMenuFor(null)}
      />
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
  cardTop: { flexDirection: "row", alignItems: "flex-start" },
  // The 44pt frame sits in the card's corner; its glyph lines up with the
  // heading's first line.
  cardMenu: { marginTop: -spacing.md, marginRight: -spacing.md },
  dot: { width: 7, height: 7, borderRadius: radius.pill, marginRight: 6 },
  newPip: { width: 9, height: 9, borderRadius: radius.pill, marginLeft: 6 },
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
