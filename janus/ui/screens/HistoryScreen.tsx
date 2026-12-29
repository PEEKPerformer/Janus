import React, { useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { FlashList } from "@shopify/flash-list";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";

import type { RootStackParamList } from "../types";
import { useAdapters } from "../AdapterContext";
import { useAsync } from "../hooks";
import { useSearchField } from "../useSearchField";
import { radius, singleLineInputType, spacing, useTheme } from "../theme";
import {
  relativeTime,
  compactNumber,
  spokenQuantity,
  spokenRelativeTime,
} from "../format";
import { IconButton } from "../components/IconButton";
import { spokenHome } from "../spokenExcerpt";
import { sourceTint } from "../sourceLook";
import { EmptyView, ListSkeleton } from "../components/StateViews";
import { ScreenHeader } from "../components/ScreenHeader";
import {
  initThreadVisits,
  listHistory,
  clearHistory,
  type ThreadVisit,
} from "../../app/threadVisits";
import { clearRecentSearches } from "../../app/recentSearches";
import { parseId, type JanusId, type SourceKind } from "../../core/ids";
import { useReadableInsets } from "../layout";

type Props = NativeStackScreenProps<RootStackParamList, "History">;

/**
 * Browsing history — "what was that post from last night?", answered. Every
 * thread you've opened, most recent first, searchable by title/community.
 * Cross-network by construction: entries are keyed by JanusId, and tapping one
 * routes to whichever adapter (Reddit or any Lemmy instance) owns the post.
 */
export function HistoryScreen({ navigation }: Props) {
  const readable = useReadableInsets();
  const t = useTheme();
  const { adapterForEntity } = useAdapters();
  // Uncontrolled (useSearchField): a controlled `value` lost the tail of a
  // fast typing burst on iOS. `query` is the settled text.
  const search = useSearchField();
  const query = search.query;
  const [version, setVersion] = useState(0);
  const [openingId, setOpeningId] = useState<string | null>(null);

  const ready = useAsync(() => initThreadVisits().then(() => true), []);

  const entries = useMemo(() => {
    void ready.data;
    void version;
    const all = listHistory();
    const q = query.trim().toLowerCase();
    if (!q) return all;
    return all.filter(
      (e) =>
        e.title.toLowerCase().includes(q) ||
        e.community.toLowerCase().includes(q),
    );
  }, [ready.data, query, version]);

  const open = async (entry: ThreadVisit) => {
    if (openingId) return;
    setOpeningId(entry.id);
    try {
      const id = entry.id as JanusId;
      const parts = parseId(id);
      const adapter = adapterForEntity({
        source: parts.source as SourceKind,
        instance: parts.instance,
      });
      const post = await adapter.getPost(id);
      navigation.navigate("Post", { post });
    } catch {
      Alert.alert(
        "Couldn't open",
        "This post may have been deleted, or its network is unreachable.",
      );
    } finally {
      setOpeningId(null);
    }
  };

  const confirmClear = () => {
    Alert.alert(
      "Clear history",
      "Remove all browsing history and recent searches?",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Clear",
          style: "destructive",
          onPress: () => {
            clearHistory();
            // What you looked for says as much as what you opened.
            clearRecentSearches();
            setVersion((v) => v + 1);
          },
        },
      ],
    );
  };

  const sourceColor = (source: string) =>
    sourceTint(t.colors, source as SourceKind);

  return (
    <View style={[styles.fill, { backgroundColor: t.colors.bg }]}>
      <ScreenHeader
        title="History"
        back={() => navigation.goBack()}
        actions={
          entries.length > 0 || query
            ? [
                {
                  icon: "trash-outline",
                  label: "Clear history",
                  onPress: confirmClear,
                  tone: "secondary",
                },
              ]
            : undefined
        }
      />

      <View
        style={[
          styles.searchRow,
          {
            backgroundColor: t.colors.bgElevated,
            borderColor: t.colors.border,
            borderRadius: t.radius.md,
            marginHorizontal: t.spacing.lg,
          },
        ]}
      >
        <Ionicons
          name="search"
          size={t.iconSize.sm}
          color={t.colors.textTertiary}
          accessible={false}
        />
        <TextInput
          {...search.inputProps}
          placeholder="Search history…"
          autoCapitalize="none"
          placeholderTextColor={t.colors.textTertiary}
          autoCorrect={false}
          accessibilityLabel="Search history"
          style={[
            singleLineInputType(t.type.meta),
            { minHeight: 17 },
            styles.searchInput,
            { color: t.colors.text },
          ]}
        />
        {search.hasText ? (
          // A34: a 44pt target, not a 16pt glyph with hitSlop.
          <IconButton
            icon="close-circle"
            label="Clear search"
            size="sm"
            tone="tertiary"
            onPress={search.clear}
          />
        ) : null}
      </View>

      <FlashList
        data={entries}
        keyExtractor={(e) => e.id}
        extraData={openingId}
        renderItem={({ item }) => (
          <Pressable
            onPress={() => open(item)}
            accessibilityRole="button"
            // A36: content, not "Open …" (the role already says it's tappable).
            accessibilityLabel={`${item.title}. ${spokenHome(
              item.community,
              item.source,
            )}, visited ${spokenRelativeTime(item.visitedAt)}, ${spokenQuantity(
              item.commentCount,
              "comment",
            )}`}
            accessibilityState={{ busy: openingId === item.id }}
            style={({ pressed }) => [
              styles.row,
              {
                backgroundColor: pressed ? t.colors.cardPressed : t.colors.bg,
                borderBottomColor: t.colors.border,
                paddingHorizontal: t.spacing.lg,
              },
            ]}
          >
            <View style={styles.rowMeta}>
              <View
                style={[
                  styles.dot,
                  { backgroundColor: sourceColor(item.source) },
                ]}
              />
              <Text
                style={[t.type.small, { color: t.colors.textSecondary }]}
                numberOfLines={1}
              >
                {item.community}
              </Text>
              <Text
                style={[
                  t.type.small,
                  { color: t.colors.textTertiary, marginLeft: 6 },
                ]}
              >
                · {relativeTime(item.visitedAt)}
              </Text>
              <View style={{ flex: 1 }} />
              <Ionicons
                name="chatbubble-outline"
                size={12}
                color={t.colors.textTertiary}
              />
              <Text
                style={[
                  t.type.small,
                  { color: t.colors.textTertiary, marginLeft: spacing.xs },
                ]}
              >
                {compactNumber(item.commentCount)}
              </Text>
              {openingId === item.id ? (
                <ActivityIndicator
                  size="small"
                  color={t.colors.accentText}
                  style={{ marginLeft: spacing.sm }}
                />
              ) : null}
            </View>
            <Text
              style={[
                t.type.body,
                { color: t.colors.text, marginTop: spacing.xxs },
              ]}
              numberOfLines={2}
            >
              {item.title}
            </Text>
          </Pressable>
        )}
        ListEmptyComponent={
          ready.loading && !ready.data ? (
            <ListSkeleton variant="row" />
          ) : (
            <EmptyView
              title={query ? "No matches" : "No history yet"}
              detail={
                query
                  ? "Try a different search."
                  : "Threads you open will show up here."
              }
              icon="time-outline"
            />
          )
        }
        contentContainerStyle={{ ...readable, paddingBottom: t.spacing.xxl }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  searchRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 10,
    paddingVertical: spacing.sm,
    borderWidth: StyleSheet.hairlineWidth,
    marginTop: spacing.sm,
    marginBottom: spacing.sm,
  },
  searchInput: { flex: 1, marginLeft: 8, paddingVertical: 0 },
  row: {
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  rowMeta: { flexDirection: "row", alignItems: "center" },
  dot: { width: 7, height: 7, borderRadius: radius.pill, marginRight: 6 },
});
