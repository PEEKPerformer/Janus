import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { FlashList } from "@shopify/flash-list";
import { useFocusEffect } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";

import type { RootStackParamList } from "../types";
import { useAdapters } from "../AdapterContext";
import { useHackerNews } from "../useHackerNews";
import { spacing, useTheme } from "../theme";
import { relativeTime, spokenRelativeTime } from "../format";
import { a11yActionProps } from "../a11y";
import { EmptyView, ListSkeleton } from "../components/StateViews";
import { ScreenHeader } from "../components/ScreenHeader";
import {
  everywhereLabel,
  runWatch,
  runCommentWatch,
  unseenIds,
  type WatchAdapters,
} from "../runWatch";
import { failureName } from "../feedFailures";
import { postHits, watchPlace } from "../usePostHits";
import { useSettings } from "../SettingsContext";
import { SWR_REVALIDATE_FLOOR_MS } from "../../app/swrCache";
import {
  initSavedSearches,
  listSavedSearches,
  removeSearch,
  type SavedSearch,
} from "../../app/savedSearches";
import { useReadableInsets } from "../layout";
import { sourceName } from "../../core/ids";

type Props = NativeStackScreenProps<RootStackParamList, "Watches">;

const scopeLabel = (s: SavedSearch, everywhere: string): string => {
  if (s.kind === "comments") {
    return `${s.communityHandle ?? "thread"} · ${s.seriesLabel ?? "comments"}`;
  }
  return (
    s.communityHandle ??
    (s.source === "all" ? everywhere : sourceName(s.source))
  );
};

/** What a watch's last check found, or that it couldn't be made. */
type Check =
  | { failed: true }
  | {
      failed: false;
      items: { id: string; createdAt: number }[];
      /** Sources that didn't answer ("Reddit"), so 0 new isn't all clear. */
      missing: string[];
    };

/**
 * Saved searches — each watch re-runs on focus and badges how many results are
 * NEW since you last opened it. The in-app, no-server take on keyword alerts
 * (live-thread polling pointed at a search). Cross-network: a watch's count
 * spans Reddit, Lemmy and Hacker News together.
 */
export function WatchesScreen({ navigation }: Props) {
  const readable = useReadableInsets();
  const t = useTheme();
  const { adapters, adapterForEntity } = useAdapters();
  const hn = useHackerNews();
  const ctx: WatchAdapters = {
    reddit: adapters.reddit,
    lemmy: adapters.lemmy,
    hn,
    adapterForEntity,
  };
  const everywhere = everywhereLabel(hn);

  // Read when a check lands: a post you muted isn't news.
  const { settings: now } = useSettings();
  const settings = useRef(now);
  settings.current = now;

  const [watches, setWatches] = useState<SavedSearch[]>([]);
  const [checks, setChecks] = useState<Record<string, Check | undefined>>({});
  const [checking, setChecking] = useState(false);
  // Watches being asked about right now; the header spins until there are none.
  const asking = useRef(new Set<string>());
  const checkedAt = useRef<Record<string, number>>({});
  // Until the store has been read once, show a skeleton, not "No saved searches".
  const [loaded, setLoaded] = useState(false);

  // Coming straight back from a watch's results only re-counts (opening them
  // marked those seen): running every search again would spend requests to
  // learn nothing. The header's refresh always asks. Neither repeats a search
  // that hasn't been answered yet.
  const refresh = useCallback(
    async (always: boolean) => {
      await initSavedSearches();
      const list = listSavedSearches();
      setWatches(list);
      setLoaded(true);
      const now = Date.now();
      const due = list.filter(
        (w) =>
          !asking.current.has(w.id) &&
          (always ||
            now - (checkedAt.current[w.id] ?? 0) >= SWR_REVALIDATE_FLOOR_MS),
      );
      for (const w of due) asking.current.add(w.id);
      if (due.length > 0) setChecking(true);
      // Each row fills in as its own answer lands; a slow one holds up nobody.
      await Promise.all(
        due.map(async (w) => {
          let check: Check;
          try {
            if (w.kind === "comments") {
              const { matches } = await runCommentWatch(w, ctx);
              check = { failed: false, items: matches, missing: [] };
            } else {
              const { posts, failures } = await runWatch(w, ctx);
              check = {
                failed: false,
                items: postHits(posts, settings.current, watchPlace(w)).posts,
                missing: failures.map(failureName),
              };
            }
            checkedAt.current[w.id] = now;
          } catch {
            check = { failed: true };
          }
          asking.current.delete(w.id);
          setChecks((prev) => ({ ...prev, [w.id]: check }));
          if (asking.current.size === 0) setChecking(false);
        }),
      );
    },
    [adapters.reddit, adapters.lemmy, hn],
  );

  // Re-check every time the screen regains focus (in-app polling).
  useFocusEffect(
    useCallback(() => {
      void refresh(false);
    }, [refresh]),
  );
  useEffect(() => {
    void initSavedSearches().then(() => {
      setWatches(listSavedSearches());
      setLoaded(true);
    });
  }, []);

  const confirmRemove = (w: SavedSearch) => {
    Alert.alert("Remove watch", `Stop watching "${w.query}"?`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Remove",
        style: "destructive",
        onPress: () => {
          removeSearch(w.id);
          setWatches(listSavedSearches());
        },
      },
    ]);
  };

  return (
    <View style={[styles.fill, { backgroundColor: t.colors.bg }]}>
      <ScreenHeader
        title="Saved searches"
        back={() => navigation.goBack()}
        actions={
          checking
            ? undefined
            : [
                {
                  icon: "refresh",
                  label: "Refresh watches",
                  onPress: () => void refresh(true),
                  tone: "secondary",
                },
              ]
        }
        trailing={
          checking ? (
            <View
              style={styles.headerSpinner}
              accessible
              accessibilityRole="progressbar"
              accessibilityLabel="Checking watches"
            >
              <ActivityIndicator size="small" color={t.colors.accentText} />
            </View>
          ) : undefined
        }
      />

      <FlashList
        data={watches}
        keyExtractor={(w) => w.id}
        extraData={checks}
        renderItem={({ item }) => {
          const check = checks[item.id];
          const n =
            check && !check.failed
              ? unseenIds(item, check.items).length
              : undefined;
          // "Couldn't check" beats a tick: silence isn't "nothing new".
          const problem = !check
            ? undefined
            : check.failed
              ? "couldn't check"
              : check.missing.length > 0
                ? `couldn't check ${check.missing.join(" or ")}`
                : undefined;
          return (
            <Pressable
              onPress={() =>
                navigation.navigate("WatchResults", { id: item.id })
              }
              onLongPress={() => confirmRemove(item)}
              accessibilityRole="button"
              // A19: removal is a custom action (long-press stays for touch).
              accessibilityLabel={[
                `Watch for ${item.query}`,
                n ? `${n} new` : undefined,
                problem,
                scopeLabel(item, everywhere),
                item.lastCheckedAt
                  ? `checked ${spokenRelativeTime(item.lastCheckedAt)}`
                  : "not checked yet",
              ]
                .filter(Boolean)
                .join(", ")}
              accessibilityHint="Opens the results"
              {...a11yActionProps(
                [{ name: "delete", label: "Remove watch" }],
                () => confirmRemove(item),
              )}
              style={({ pressed }) => [
                styles.row,
                {
                  backgroundColor: pressed ? t.colors.cardPressed : t.colors.bg,
                  borderBottomColor: t.colors.border,
                  paddingHorizontal: t.spacing.lg,
                },
              ]}
            >
              <Ionicons
                name="notifications"
                size={18}
                color={n ? t.colors.accentText : t.colors.textTertiary}
              />
              <View style={{ flex: 1, marginLeft: spacing.md }}>
                <Text
                  style={[t.type.headline, { color: t.colors.text }]}
                  numberOfLines={1}
                >
                  {item.query}
                </Text>
                <Text
                  style={[
                    t.type.small,
                    { color: t.colors.textTertiary, marginTop: 1 },
                  ]}
                  numberOfLines={1}
                >
                  {scopeLabel(item, everywhere)} ·{" "}
                  {problem ??
                    (item.lastCheckedAt
                      ? `checked ${relativeTime(item.lastCheckedAt)}`
                      : "not checked yet")}
                </Text>
              </View>
              {n ? (
                <View
                  style={[
                    styles.badge,
                    {
                      backgroundColor: t.colors.accentActive,
                      borderRadius: t.radius.pill,
                    },
                  ]}
                >
                  <Text
                    maxFontSizeMultiplier={t.maxFontScale.label}
                    style={[t.type.label, { color: t.colors.onAccent }]}
                  >
                    {n} new
                  </Text>
                </View>
              ) : problem ? (
                <Ionicons
                  name="cloud-offline-outline"
                  size={t.iconSize.sm}
                  color={t.colors.warning}
                />
              ) : n === 0 ? (
                <Ionicons
                  name="checkmark"
                  size={t.iconSize.sm}
                  color={t.colors.textTertiary}
                />
              ) : (
                <ActivityIndicator size="small" color={t.colors.textTertiary} />
              )}
            </Pressable>
          );
        }}
        ListEmptyComponent={
          loaded ? (
            <EmptyView
              title="No saved searches"
              detail="Run a search, then tap the bell to watch it. New matches show up here."
              icon="notifications-outline"
              action={{
                label: "Search",
                onPress: () => navigation.navigate("Search"),
              }}
            />
          ) : (
            <ListSkeleton variant="row" />
          )
        }
        contentContainerStyle={{ ...readable, paddingBottom: t.spacing.xxl }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  headerSpinner: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  badge: { paddingHorizontal: spacing.sm, paddingVertical: spacing.xxs },
});
