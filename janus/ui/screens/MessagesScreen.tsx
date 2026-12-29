import React, { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { Image } from "expo-image";
import { FlashList } from "@shopify/flash-list";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";

import type { RootStackParamList } from "../types";
import { useAdapters } from "../AdapterContext";
import { useAggregateFeed, type AggregateSource } from "../hooks";
import { onInboxPoll } from "../inboxLive";
import { radius, spacing, useTheme, withAlpha } from "../theme";
import { Markdown } from "../components/Markdown";
import { JText } from "../components/JText";
import { SourcePill } from "../components/SourcePill";
import {
  FailedAccounts,
  failedNames,
  OlderFooter,
  useSignInAgain,
} from "../components/AccountFeedParts";
import { ErrorView, EmptyView, ListSkeleton } from "../components/StateViews";
import { ScreenHeader } from "../components/ScreenHeader";
import { NewMessageSheet } from "../components/NewMessageSheet";
import { relativeTime, spokenRelativeTime } from "../format";
import { spokenExcerpt, spokenSource } from "../spokenExcerpt";
import { isHttpUrl } from "../links";
import { INBOX_CACHE, inboxKey } from "../../app/userCaches";
import type { Conversation } from "../../core/model";
import { atPriority } from "../../core/requestBudget";
import { useReadableInsets } from "../layout";

type Props = NativeStackScreenProps<RootStackParamList, "Messages">;

/**
 * One person's conversation as two pages show it. Each page groups its own
 * messages by who they're with, so an older page brings the same person back
 * with an older message: the newer one stays, and unread ones add up.
 */
export function mergeConversations(
  held: Conversation,
  next: Conversation,
): Conversation {
  // The same last message on both is one page read twice, not more unread.
  if (held.lastMessage.id === next.lastMessage.id) return next;
  const newest =
    next.lastMessage.createdAt > held.lastMessage.createdAt ? next : held;
  return { ...newest, unreadCount: held.unreadCount + next.unreadCount };
}

/**
 * Cross-account direct-message inbox: every signed-in identity's conversation
 * threads, merged and sorted by latest activity. Each row is provenance-tagged
 * so a message from your Lemmy.world account is never confused with a Reddit DM.
 */
export function MessagesScreen({ navigation }: Props) {
  const readable = useReadableInsets();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { manager, accountVersion, requestLogin, activeSource } = useAdapters();

  const signedIn = useMemo(
    () => manager.signedInAdapters(),

    [manager, accountVersion],
  );
  const sources = useMemo<AggregateSource<Conversation>[]>(
    () =>
      signedIn.map((a) => ({
        key: `${a.source}:${a.instance}`,
        origin: { source: a.source, instance: a.instance },
        fetch: (page, priority) =>
          atPriority(a, priority).getConversations(page),
      })),
    [signedIn],
  );
  const accountIds = signedIn.map((a) => a.account.id);

  const convos = useAggregateFeed<Conversation>(
    sources,
    (c) => c.id,
    (c) => c.lastMessage.createdAt,
    [accountIds.join("|")],
    {
      cache: INBOX_CACHE,
      key: signedIn.length > 0 ? inboxKey(accountIds, "conversations") : null,
    },
    mergeConversations,
  );
  const signInAgain = useSignInAgain(convos);

  // Your own reading: a conversation you opened isn't unread any more, up to
  // the message it showed then.
  const [opened, setOpened] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );
  const isUnread = (c: Conversation) =>
    c.unreadCount > 0 && opened.get(c.id) !== c.lastMessage.id;
  const stale = useRef<string | null>(null);
  const openThread = (to: RootStackParamList["MessageThread"]) => {
    stale.current = `${to.source}:${to.instance}`;
    navigation.navigate("MessageThread", to);
  };
  const open = (c: Conversation) => {
    setOpened((prev) => new Map(prev).set(c.id, c.lastMessage.id));
    openThread({
      correspondentId: c.id,
      source: c.source,
      instance: c.instance,
      handle: c.correspondent.handle,
    });
  };

  // Keeping up: back from a conversation (you may have replied), and when the
  // inbox poller sees a message newer than its row. One request, for the
  // account it's about.
  const { catchUp } = convos;
  useEffect(
    () =>
      navigation.addListener?.("focus", () => {
        const key = stale.current;
        stale.current = null;
        if (key) void catchUp(key);
      }),
    [navigation, catchUp],
  );
  const itemsRef = useRef(convos.items);
  itemsRef.current = convos.items;
  useEffect(
    () =>
      onInboxPoll((r) => {
        const last = new Map(
          itemsRef.current.map((c) => [
            c.id.toLowerCase(),
            c.lastMessage.createdAt,
          ]),
        );
        const behind = new Set<string>();
        for (const n of r.accounts.flatMap((a) => a.items ?? []))
          if (
            n.kind === "privateMessage" &&
            n.author &&
            n.createdAt > (last.get(n.author.id.toLowerCase()) ?? 0)
          )
            behind.add(`${n.source}:${n.instance}`);
        for (const key of behind) void catchUp(key);
      }),
    [catchUp],
  );

  const [composing, setComposing] = useState(false);
  const header = (
    <ScreenHeader
      title="Messages"
      back={() => navigation.goBack()}
      actions={
        signedIn.length > 0
          ? [
              {
                icon: "create-outline",
                label: "New message",
                onPress: () => setComposing(true),
              },
            ]
          : undefined
      }
    />
  );

  const renderItem = ({ item }: { item: Conversation }) => {
    const unread = isUnread(item);
    const last = item.lastMessage;
    return (
      <Pressable
        onPress={() => open(item)}
        accessibilityRole="button"
        // A18: who, unread count, where, when, and the last message.
        accessibilityLabel={[
          `Conversation with ${item.correspondent.handle}`,
          unread ? `${item.unreadCount} unread` : undefined,
          spokenSource(item.source, item.instance),
          spokenRelativeTime(last.createdAt),
        ]
          .filter(Boolean)
          .join(", ")
          .concat(
            last.body.text
              ? `. ${last.fromMe ? "You: " : ""}${spokenExcerpt(last.body.text)}`
              : "",
          )}
        style={({ pressed }) => [
          styles.row,
          {
            borderBottomColor: t.colors.border,
            backgroundColor: pressed
              ? t.colors.cardPressed
              : unread
                ? t.colors.bgElevated
                : "transparent",
          },
        ]}
      >
        {isHttpUrl(item.correspondent.avatarUrl) ? (
          <Image
            source={{ uri: item.correspondent.avatarUrl }}
            style={styles.avatar}
            contentFit="cover"
            accessible={false}
          />
        ) : (
          <View
            style={[
              styles.avatar,
              { backgroundColor: withAlpha(t.colors.textTertiary, 0.15) },
            ]}
          >
            <Ionicons
              name="person"
              size={18}
              color={t.colors.textTertiary}
              accessible={false}
            />
          </View>
        )}
        <View style={{ flex: 1, marginLeft: spacing.md }}>
          <View style={styles.metaRow}>
            <Text
              style={[
                t.type.meta,
                {
                  color: t.colors.text,
                  fontWeight: unread ? "700" : "600",
                  flexShrink: 1,
                },
              ]}
              numberOfLines={1}
            >
              {item.correspondent.handle}
            </Text>
            <SourcePill
              source={item.source}
              instance={item.instance}
              size="xs"
            />
            <Text
              style={[
                t.type.small,
                { color: t.colors.textTertiary, marginLeft: spacing.xs },
              ]}
            >
              {relativeTime(last.createdAt)}
            </Text>
          </View>
          <View style={{ marginTop: spacing.xxs }} pointerEvents="none">
            <Markdown
              source={`${last.fromMe ? "You: " : ""}${last.body.text ?? ""}`}
              numberOfLines={2}
              color={unread ? t.colors.text : t.colors.textSecondary}
            />
          </View>
        </View>
        {unread ? (
          <View
            style={[styles.badge, { backgroundColor: t.colors.accentActive }]}
          >
            <JText variant="micro" tone="onAccent">
              {item.unreadCount > 9 ? "9+" : item.unreadCount}
            </JText>
          </View>
        ) : null}
      </Pressable>
    );
  };

  let body: React.ReactNode;
  if (signedIn.length === 0)
    body = (
      <EmptyView
        title="Not signed in"
        detail="Sign in to a Reddit or Lemmy account to see your messages."
        icon="chatbubbles-outline"
        action={{ label: "Sign in", onPress: () => requestLogin(activeSource) }}
      />
    );
  else if (convos.loading) body = <ListSkeleton variant="row" />;
  else if (convos.error && convos.items.length === 0)
    body = (
      <ErrorView
        error={convos.error}
        onRetry={convos.refresh}
        sourceLabel={failedNames(convos.partialFailures) || undefined}
      />
    );
  else
    body = (
      <FlashList
        data={convos.items}
        keyExtractor={(c) => c.id}
        renderItem={renderItem}
        extraData={opened}
        ListHeaderComponent={
          <FailedAccounts
            failures={convos.partialFailures}
            onRetry={convos.refresh}
            onSignIn={signInAgain}
          />
        }
        ListEmptyComponent={
          <EmptyView
            title="No messages"
            detail="Conversations with people on Reddit and Lemmy show up here."
            icon="chatbubbles-outline"
            action={{ label: "New message", onPress: () => setComposing(true) }}
          />
        }
        onEndReached={convos.loadMore}
        onEndReachedThreshold={0.6}
        refreshing={convos.refreshing}
        onRefresh={convos.refresh}
        ListFooterComponent={<OlderFooter feed={convos} what="messages" />}
        contentContainerStyle={{
          ...readable,
          paddingBottom: insets.bottom + 24,
        }}
      />
    );

  return (
    <View style={[styles.fill, { backgroundColor: t.colors.bg }]}>
      {header}
      <View style={styles.fill}>{body}</View>
      <NewMessageSheet
        visible={composing}
        onClose={() => setComposing(false)}
        adapters={signedIn}
        recent={convos.items}
        onPick={(to) =>
          openThread({
            correspondentId: to.id,
            source: to.source,
            instance: to.instance,
            handle: to.handle,
          })
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  avatar: {
    width: 36,
    height: 36,
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  metaRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  badge: {
    minWidth: 18,
    minHeight: 18,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.xs,
    alignItems: "center",
    justifyContent: "center",
    marginLeft: spacing.sm,
  },
});
