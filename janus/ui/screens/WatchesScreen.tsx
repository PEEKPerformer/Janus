import React, { useCallback, useEffect, useState } from "react";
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
import { useTheme } from "../theme";
import { relativeTime } from "../format";
import { EmptyView, ListSkeleton } from "../components/StateViews";
import { ScreenHeader } from "../components/ScreenHeader";
import {
  runWatch,
  runCommentWatch,
  unseenIds,
  type WatchAdapters,
} from "../runWatch";
import {
  initSavedSearches,
  listSavedSearches,
  removeSearch,
  type SavedSearch,
} from "../../app/savedSearches";

type Props = NativeStackScreenProps<RootStackParamList, "Watches">;

const scopeLabel = (s: SavedSearch): string => {
  if (s.kind === "comments") {
    return `${s.communityHandle ?? "thread"} · ${s.seriesLabel ?? "comments"}`;
  }
  return (
    s.communityHandle ??
    (s.source === "all"
      ? "Reddit + Lemmy"
      : s.source === "reddit"
        ? "Reddit"
        : "Lemmy")
  );
};

/**
 * Saved searches — each watch re-runs on focus and badges how many results are
 * NEW since you last opened it. The in-app, no-server take on keyword alerts
 * (live-thread polling pointed at a search). Cross-network: a watch's count
 * spans Reddit and Lemmy together.
 */
export function WatchesScreen({ navigation }: Props) {
  const t = useTheme();
  const { adapters, adapterForEntity } = useAdapters();
  const ctx: WatchAdapters = {
    reddit: adapters.reddit,
    lemmy: adapters.lemmy,
    adapterForEntity,
  };

  const [watches, setWatches] = useState<SavedSearch[]>([]);
  const [counts, setCounts] = useState<
    Record<string, number | "err" | undefined>
  >({});
  const [checking, setChecking] = useState(false);
  // Until the store has been read once, show a skeleton, not "No saved searches".
  const [loaded, setLoaded] = useState(false);

  const refresh = useCallback(async () => {
    await initSavedSearches();
    const list = listSavedSearches();
    setWatches(list);
    setLoaded(true);
    if (list.length === 0) return;
    setChecking(true);
    // Fetch each watch's current results and diff against its seen ring.
    const entries = await Promise.all(
      list.map(async (w) => {
        try {
          const ids =
            w.kind === "comments"
              ? (await runCommentWatch(w, ctx)).matches.map((c) => c.id)
              : (await runWatch(w, ctx)).map((p) => p.id);
          return [
            w.id,
            unseenIds(
              w.seenIds,
              ids.map((id) => ({ id })),
            ).length,
          ] as const;
        } catch {
          return [w.id, "err" as const] as const;
        }
      }),
    );
    setCounts(Object.fromEntries(entries));
    setChecking(false);
  }, [adapters.reddit, adapters.lemmy]);

  // Re-check every time the screen regains focus (cheap in-app polling).
  useFocusEffect(
    useCallback(() => {
      void refresh();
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
                  onPress: () => void refresh(),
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
        extraData={counts}
        renderItem={({ item }) => {
          const n = counts[item.id];
          return (
            <Pressable
              onPress={() =>
                navigation.navigate("WatchResults", { id: item.id })
              }
              onLongPress={() => confirmRemove(item)}
              accessibilityRole="button"
              accessibilityLabel={`Watch for ${item.query}${
                typeof n === "number" && n > 0 ? `, ${n} new` : ""
              }. Long-press to remove.`}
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
                color={
                  typeof n === "number" && n > 0
                    ? t.colors.accentText
                    : t.colors.textTertiary
                }
              />
              <View style={{ flex: 1, marginLeft: 12 }}>
                <Text
                  style={[
                    t.type.body,
                    { color: t.colors.text, fontWeight: "600" },
                  ]}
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
                  {scopeLabel(item)} ·{" "}
                  {item.lastCheckedAt
                    ? `checked ${relativeTime(item.lastCheckedAt)}`
                    : "not checked yet"}
                </Text>
              </View>
              {n === "err" ? (
                <Ionicons
                  name="cloud-offline-outline"
                  size={16}
                  color={t.colors.textTertiary}
                />
              ) : typeof n === "number" && n > 0 ? (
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
              ) : n === 0 ? (
                <Ionicons
                  name="checkmark"
                  size={16}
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
              detail="Run a search, then tap the bell to watch it. New matches across Reddit and Lemmy show up here."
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
        contentContainerStyle={{ paddingBottom: t.spacing.xxl }}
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
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  badge: { paddingHorizontal: 8, paddingVertical: 2 },
});
