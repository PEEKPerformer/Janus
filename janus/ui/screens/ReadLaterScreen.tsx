import React, { useMemo, useState } from "react";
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
import type { NativeStackScreenProps } from "@react-navigation/native-stack";

import type { RootStackParamList } from "../types";
import { useAdapters } from "../AdapterContext";
import { useAsync } from "../hooks";
import { radius, spacing, useTheme } from "../theme";
import {
  relativeTime,
  compactNumber,
  spokenQuantity,
  spokenRelativeTime,
} from "../format";
import { a11yActionProps } from "../a11y";
import { spokenHome } from "../spokenExcerpt";
import { EmptyView, ListSkeleton } from "../components/StateViews";
import { ScreenHeader } from "../components/ScreenHeader";
import {
  initReadLater,
  listReadLater,
  removeReadLater,
  clearReadLater,
  type ReadLaterEntry,
} from "../../app/readLater";
import { getVisit } from "../../app/threadVisits";
import { isOffline } from "../../app/offline";
import { getPackedPost } from "../../app/offlinePack";
import { parseId, type JanusId, type SourceKind } from "../../core/ids";
import { useReadableInsets } from "../layout";
import { sourceTint } from "../sourceLook";

type Props = NativeStackScreenProps<RootStackParamList, "ReadLater">;

/**
 * The Read Later queue — local, account-free bookmarks that work signed-out
 * and span both networks. Tapping refetches the post through whichever
 * adapter owns it (Reddit or any Lemmy instance); the row badges "+N" when
 * the thread has grown since you last opened it.
 */
export function ReadLaterScreen({ navigation }: Props) {
  const readable = useReadableInsets();
  const t = useTheme();
  const { adapterForEntity } = useAdapters();
  const [version, setVersion] = useState(0);
  const [openingId, setOpeningId] = useState<string | null>(null);

  const ready = useAsync(() => initReadLater().then(() => true), []);

  const entries = useMemo(() => {
    void ready.data;
    void version;
    return listReadLater();
  }, [ready.data, version]);

  const open = async (entry: ReadLaterEntry) => {
    if (openingId) return;
    // Offline: a plane-mode packed snapshot opens with zero network.
    if (isOffline()) {
      const packed = getPackedPost(entry.id);
      if (packed) {
        navigation.navigate("Post", { post: packed });
        return;
      }
    }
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
      const packed = getPackedPost(entry.id);
      if (packed) {
        navigation.navigate("Post", { post: packed });
      } else {
        Alert.alert(
          "Couldn't open",
          "This post may have been deleted, or its network is unreachable.",
        );
      }
    } finally {
      setOpeningId(null);
    }
  };

  const remove = (id: string) => {
    removeReadLater(id);
    setVersion((v) => v + 1);
  };

  const confirmClear = () => {
    Alert.alert("Clear Read Later", "Remove everything from the queue?", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Clear",
        style: "destructive",
        onPress: () => {
          clearReadLater();
          setVersion((v) => v + 1);
        },
      },
    ]);
  };

  const sourceColor = (source: string) =>
    sourceTint(t.colors, source as SourceKind);

  return (
    <View style={[styles.fill, { backgroundColor: t.colors.bg }]}>
      <ScreenHeader
        title="Read Later"
        back={() => navigation.goBack()}
        actions={
          entries.length > 0
            ? [
                {
                  icon: "trash-outline",
                  label: "Clear Read Later",
                  onPress: confirmClear,
                  tone: "secondary",
                },
              ]
            : undefined
        }
      />

      <FlashList
        data={entries}
        keyExtractor={(e) => e.id}
        extraData={openingId}
        renderItem={({ item }) => {
          // Has the thread grown since you last opened it?
          const visit = getVisit(item.id);
          const grown = visit
            ? Math.max(0, item.commentCount - visit.commentCount)
            : 0;
          return (
            <Pressable
              onPress={() => open(item)}
              accessibilityRole="button"
              // A36: content, not "Open …". The row hides its nested Remove
              // button from VoiceOver, so removal is a custom action.
              accessibilityLabel={`${item.title}. ${spokenHome(
                item.community,
                item.source,
              )}, added ${spokenRelativeTime(item.addedAt)}, ${spokenQuantity(
                item.commentCount,
                "comment",
              )}${grown > 0 ? `, ${grown} new` : ""}`}
              accessibilityState={{ busy: openingId === item.id }}
              {...a11yActionProps(
                [{ name: "remove", label: "Remove from Read Later" }],
                () => remove(item.id),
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
                  · added {relativeTime(item.addedAt)}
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
                {grown > 0 ? (
                  <Text
                    style={[
                      t.type.label,
                      {
                        color: t.colors.accentText,
                        marginLeft: spacing.xs,
                      },
                    ]}
                  >
                    +{compactNumber(grown)}
                  </Text>
                ) : null}
                {openingId === item.id ? (
                  <ActivityIndicator
                    size="small"
                    color={t.colors.accentText}
                    style={{ marginLeft: spacing.sm }}
                  />
                ) : (
                  <Pressable
                    onPress={() => remove(item.id)}
                    accessibilityRole="button"
                    accessibilityLabel={`Remove ${item.title} from Read Later`}
                    hitSlop={14}
                    style={{ marginLeft: spacing.md }}
                  >
                    <Ionicons
                      name="close-circle"
                      size={t.iconSize.sm}
                      color={t.colors.textTertiary}
                    />
                  </Pressable>
                )}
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
          );
        }}
        ListEmptyComponent={
          ready.loading && !ready.data ? (
            <ListSkeleton variant="row" />
          ) : (
            <EmptyView
              title="Nothing queued"
              detail="Tap the clock on any post to save it for later — no account needed."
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
  row: {
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  rowMeta: { flexDirection: "row", alignItems: "center" },
  dot: { width: 7, height: 7, borderRadius: radius.pill, marginRight: 6 },
});
