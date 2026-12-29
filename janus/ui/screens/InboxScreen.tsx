import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { FlashList, type FlashListRef } from "@shopify/flash-list";
import * as Clipboard from "expo-clipboard";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";

import type { RootStackParamList } from "../types";
import { useAdapters } from "../AdapterContext";
import { useAggregateFeed, type AggregateSource } from "../hooks";
import { useTheme } from "../theme";
import { SPRING, useReduceMotion } from "../motion";
import { playHaptic } from "../haptics";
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
import { Button } from "../components/Button";
import { SegmentedControl } from "../components/SegmentedControl";
import { ActionSheet, type ActionItem } from "../components/ActionSheet";
import { CommentComposer } from "../components/CommentComposer";
import { showToast } from "../components/Toast";
import { relativeTime, spokenRelativeTime } from "../format";
import { a11yActionProps, announce } from "../a11y";
import { onInboxPoll } from "../inboxLive";
import { getAccountLedger } from "../../app/notify/ledger";
import type { PollResult } from "../../app/notify/poller";
import { getNotifyPrefs } from "../../app/notify/prefs";
import { spokenExcerpt, spokenSource } from "../spokenExcerpt";
import { notificationTarget } from "../inboxTarget";
import { queuedReplyMessage, sendReply } from "../sendReply";
import { writeErrorInfo, type WriteErrorInfo } from "../writeErrors";
import { draftKeys } from "../../app/drafts";
import {
  INBOX_CACHE,
  inboxKey,
  patchInboxReadState,
  type CachedInboxPage,
} from "../../app/userCaches";
import type { InboxView } from "../../core/adapter";
import type { JanusId } from "../../core/ids";
import type { Notification, NotificationKind } from "../../core/model";
import { atPriority } from "../../core/requestBudget";
import { useReadableInsets } from "../layout";
import { useAiLensVerdicts } from "../useAiLensVerdicts";
import { AiLensChip } from "../components/AiLensChip";
import { chipLabelFor } from "../../app/aiLensPolicy";
import type { AiStrikeSubject } from "../../app/aiLensAutoMute";
import { useScrollOdometer } from "../useScrollOdometer";

type Props = NativeStackScreenProps<RootStackParamList, "Inbox">;

/** A reply/mention as an auto-mute strike candidate (its thread + comment). */
function strikeOf(n: Notification): AiStrikeSubject | null {
  const text = n.body.text?.trim();
  const target = notificationTarget(n);
  if (!text || !n.author?.id || !target) return null;
  return {
    itemId: target.commentId ?? target.postId,
    kind: target.commentId ? "comment" : "post",
    postId: target.postId,
    text,
    author: { id: n.author.id, handle: n.author.handle },
  };
}
type Filter = "all" | "unread" | "replies" | "mentions";

const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "unread", label: "Unread" },
  { id: "replies", label: "Replies" },
  { id: "mentions", label: "Mentions" },
];

const KIND_ICON: Record<string, keyof typeof Ionicons.glyphMap> = {
  commentReply: "chatbubble-ellipses-outline",
  postReply: "chatbubble-ellipses-outline",
  mention: "at-outline",
  privateMessage: "mail-outline",
  modAction: "shield-outline",
  subscribed: "notifications-outline",
};

/**
 * Kinds whose body is someone's writing (a reply or a mention) — the rows AI
 * Lens judges. Mod actions and subscription pings are system text.
 */
const AI_LENS_KINDS: ReadonlySet<NotificationKind> = new Set([
  "commentReply",
  "postReply",
  "mention",
]);

/** Within this of the top, new rows scroll into view as they land. */
const NEAR_TOP = 120;

/** Does the tab `filter` list this one? DMs are on their own screen. */
function inView(n: Notification, filter: Filter): boolean {
  if (n.kind === "privateMessage") return false;
  if (filter === "unread") return !n.read;
  if (filter === "mentions") return n.kind === "mention";
  if (filter === "replies")
    return n.kind === "commentReply" || n.kind === "postReply";
  return true;
}

/** What the poller last read for an account, for when it can't be asked. */
const lastUnreadMessages = (accountId: string): number =>
  getAccountLedger(accountId).counts?.messages ?? 0;

/** "1 new reply", "3 new replies". */
function countOf(n: number, what: "notification" | "reply" | "mention") {
  const many = what === "reply" ? "replies" : `${what}s`;
  return `${n} new ${n === 1 ? what : many}`;
}

/** Plain-language verb phrase per kind (W21) — never the internal enum name. */
export const KIND_LABEL: Record<NotificationKind, string> = {
  commentReply: "replied to your comment",
  postReply: "replied to your post",
  mention: "mentioned you",
  modAction: "mod action",
  privateMessage: "sent you a message",
  subscribed: "new activity",
};

// Swipe tuning: travel before the pan claims the touch, and the commit point.
const ACTIVATE_X = 14;
const COMMIT_X = 72;
const MAX_X = 110;
// The left edge is iOS's swipe back's, as in a thread.
const EDGE_BACK = 32;

/**
 * Whether a row can be marked unread. Rows Reddit's app API or its
 * notifications page listed can't: Reddit only marks those read.
 */
export function canMarkUnread(n: Notification): boolean {
  return !(n.ext.source === "reddit" && n.ext.markUnread === false);
}

/**
 * A row with two swipe actions (W22a): leading (drag right) toggles read,
 * trailing (drag left) replies. Built on gesture-handler + Reanimated like
 * SwipeableVoteRow; vertical drags never activate, so the list scrolls freely.
 * The same actions are VoiceOver custom actions on the row itself. Either
 * side can be off (`canToggleRead`, `canReply`).
 */
function SwipeRow({
  children,
  unread,
  canToggleRead,
  canReply,
  onToggleRead,
  onReply,
}: {
  children: React.ReactNode;
  unread: boolean;
  canToggleRead: boolean;
  canReply: boolean;
  onToggleRead: () => void;
  onReply: () => void;
}) {
  const t = useTheme();
  const tx = useSharedValue(0);
  const lastSide = useSharedValue(0);
  const [side, setSide] = useState<"leading" | "trailing" | null>(null);
  // Far enough that letting go does it: the backing takes the accent and it
  // ticks, as a vote does.
  const armed = useSharedValue(false);
  const [lit, setLit] = useState(false);
  const onArm = useCallback((on: boolean) => {
    setLit(on);
    if (on) playHaptic("selection");
  }, []);

  const gesture = useMemo(
    () =>
      Gesture.Pan()
        .withTestId("inbox-swipe")
        .activeOffsetX([-ACTIVATE_X, ACTIVATE_X])
        .failOffsetY([-10, 10])
        .hitSlop({ left: -EDGE_BACK })
        .onUpdate((e) => {
          const x = Math.max(
            canReply ? -MAX_X : 0,
            Math.min(canToggleRead ? MAX_X : 0, e.translationX),
          );
          tx.value = x;
          const next = x > 0 ? 1 : x < 0 ? -1 : 0;
          if (next !== lastSide.value) {
            lastSide.value = next;
            runOnJS(setSide)(
              next > 0 ? "leading" : next < 0 ? "trailing" : null,
            );
          }
          const on = Math.abs(x) > COMMIT_X;
          if (on !== armed.value) {
            armed.value = on;
            runOnJS(onArm)(on);
          }
        })
        .onEnd((e, finished) => {
          // Cancelled (a call, a notification pulled down) isn't letting go.
          const x = finished ? e.translationX : 0;
          if (x > COMMIT_X && canToggleRead) runOnJS(onToggleRead)();
          else if (x < -COMMIT_X && canReply) runOnJS(onReply)();
          armed.value = false;
          // The colour stays until the row is home, and the row carries on
          // with the finger's speed.
          tx.value = withSpring(
            0,
            { ...SPRING.snappy, velocity: e.velocityX },
            (home) => {
              if (home) runOnJS(setLit)(false);
            },
          );
        }),
    [
      canToggleRead,
      canReply,
      onToggleRead,
      onReply,
      onArm,
      tx,
      lastSide,
      armed,
    ],
  );
  const rowStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: tx.value }],
  }));
  // The icon is of what you did, not of what a second swipe would undo.
  const wasUnread = useRef(unread);
  if (!lit) wasUnread.current = unread;

  return (
    <View>
      <View
        style={[
          StyleSheet.absoluteFill,
          styles.swipeBg,
          {
            backgroundColor: lit ? t.colors.accentActive : t.colors.cardPressed,
            justifyContent: side === "trailing" ? "flex-end" : "flex-start",
          },
        ]}
        testID="inbox-swipe-backing"
        accessible={false}
        importantForAccessibility="no-hide-descendants"
      >
        <Ionicons
          name={
            side === "trailing"
              ? "arrow-undo"
              : wasUnread.current
                ? "mail-open-outline"
                : "mail-unread-outline"
          }
          size={t.iconSize.lg}
          color={lit ? t.colors.onAccent : t.colors.textSecondary}
        />
      </View>
      <GestureDetector gesture={gesture}>
        <Animated.View style={rowStyle}>{children}</Animated.View>
      </GestureDetector>
    </View>
  );
}

/**
 * Unified notifications: replies, mentions and mod actions from EVERY signed-in
 * account (Reddit + each Lemmy instance), merged newest-first with a provenance
 * pill on every row. Tap opens the post at that comment; swipe right toggles
 * read, swipe left replies in place (no PostScreen trip); long-press opens a
 * menu. DMs live behind the header chat button, which carries its own badge.
 */
export function InboxScreen({ navigation }: Props) {
  // "Your Janus" distance scrolled.
  const scrollY = useRef(0);
  const odometer = useScrollOdometer("inbox", (e) => {
    scrollY.current = e.nativeEvent.contentOffset?.y ?? 0;
  });
  const listRef = useRef<FlashListRef<Notification>>(null);
  const reduceMotion = useReduceMotion();
  const readable = useReadableInsets();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const {
    manager,
    adapterForEntity,
    accountVersion,
    requestLogin,
    activeSource,
  } = useAdapters();

  const [filter, setFilter] = useState<Filter>("all");
  // Local read-state overrides (optimistic mark read/unread).
  const [readOverride, setReadOverride] = useState<Map<JanusId, boolean>>(
    () => new Map(),
  );
  const [opening, setOpening] = useState<JanusId | null>(null);
  const [menuFor, setMenuFor] = useState<Notification | null>(null);
  const [confirmAll, setConfirmAll] = useState(false);
  const [replyTo, setReplyTo] = useState<Notification | null>(null);
  const [replyError, setReplyError] = useState<WriteErrorInfo>();
  const [replying, setReplying] = useState(false);
  const [messagesUnread, setMessagesUnread] = useState(0);

  const signedIn = useMemo(
    () => manager.signedInAdapters(),

    [manager, accountVersion],
  );
  // DMs have their own conversation screen: the inbox is activity (replies,
  // mentions, mod), and Unread asks each server for its unread part.
  const view: InboxView = filter === "all" ? "activity" : filter;
  const sources = useMemo<AggregateSource<Notification>[]>(
    () =>
      signedIn.map((a) => ({
        key: `${a.source}:${a.instance}`,
        origin: { source: a.source, instance: a.instance },
        fetch: (page, priority) =>
          atPriority(a, priority)
            .getInbox(view, page)
            .then((p) => ({
              ...p,
              items: p.items.filter((n) => n.kind !== "privateMessage"),
            })),
      })),
    [signedIn, view],
  );
  const accountIds = signedIn.map((a) => a.account.id);

  // Page 1 paints from disk (per account set + filter), then refetches.
  const inbox = useAggregateFeed<Notification>(
    sources,
    (n) => n.id,
    (n) => n.createdAt,
    [accountIds.join("|"), filter],
    {
      cache: INBOX_CACHE,
      key: signedIn.length > 0 ? inboxKey(accountIds, filter) : null,
      // The unread rows of the All page (its disk copy follows what you
      // read) paint the Unread tab while the servers answer.
      seed: () =>
        filter === "unread"
          ? (INBOX_CACHE.read<CachedInboxPage<Notification>>(
              inboxKey(accountIds, "all"),
              Date.now(),
              Number.MAX_SAFE_INTEGER,
            )?.value.items.filter((n) => !n.read) ?? null)
          : null,
    },
  );

  const signInAgain = useSignInAgain(inbox);

  // The poller reads the inbox every couple of minutes. What it finds goes
  // into this list, with no request of its own, where a toast would go on
  // another screen.
  const { lay } = inbox;
  const onPolled = (r: PollResult) => {
    setMessagesUnread(r.unread.messages);
    const polled = r.accounts.flatMap((a) => a.items ?? []);
    // Reddit's inbox routes give one reply different ids; its key is the same.
    const held = new Map(inbox.items.map((n) => [n.dedupKey, n.id]));
    const news = lay(
      polled.filter(
        (n) => inView(n, filter) && (held.get(n.dedupKey) ?? n.id) === n.id,
      ),
    ).filter((n) => !n.read);
    // Under a thread it only keeps up; the poller's toast does the telling.
    if (navigation.isFocused?.() === false) return;
    const showTop = () =>
      listRef.current?.scrollToOffset({ offset: 0, animated: !reduceMotion });
    // The list holds its place as rows land above it. At the top that would
    // hide them; further down it's what you want, with a way up.
    const atTop = scrollY.current < NEAR_TOP;
    if (news.length > 0 && atTop) {
      announce(countOf(news.length, "notification"));
      requestAnimationFrame(showTop);
    }
    // On Mentions, a new reply isn't in the list, and the poller leaves
    // telling you about it to this screen.
    const elsewhere = getNotifyPrefs().inAppBanners
      ? r.fresh.filter((f) => f.kind !== "messages" && !inView(f.item, filter))
      : [];
    const above = atTop ? 0 : news.length;
    if (above + elsewhere.length === 0) return;
    showToast({
      message:
        above > 0
          ? countOf(above + elsewhere.length, "notification")
          : countOf(
              elsewhere.length,
              elsewhere[0].kind === "mentions" ? "mention" : "reply",
            ),
      icon: "notifications-outline",
      action: {
        label: "Show",
        onPress: () => {
          if (elsewhere.length > 0) setFilter("all");
          requestAnimationFrame(showTop);
        },
      },
    });
  };
  const onPolledRef = useRef(onPolled);
  onPolledRef.current = onPolled;
  useEffect(() => onInboxPoll((r) => onPolledRef.current(r)), []);

  // W23: the Messages button carries the DM count the inbox doesn't list.
  const loadMessageCount = useCallback(async () => {
    const counts = await Promise.all(
      signedIn.map(async (a) => {
        try {
          return (await a.getUnreadCounts?.())?.messages ?? 0;
        } catch {
          return lastUnreadMessages(a.account.id);
        }
      }),
    );
    setMessagesUnread(counts.reduce((x, y) => x + y, 0));
  }, [signedIn]);
  useEffect(() => {
    void loadMessageCount();
    return navigation.addListener?.("focus", () => void loadMessageCount());
  }, [navigation, loadMessageCount]);

  const isRead = (n: Notification) => readOverride.get(n.id) ?? n.read;
  const setRead = (ids: JanusId[], read: boolean | undefined) =>
    setReadOverride((prev) => {
      const next = new Map(prev);
      for (const id of ids) {
        if (read === undefined) next.delete(id);
        else next.set(id, read);
      }
      return next;
    });

  const adapterOf = (n: Notification) =>
    adapterForEntity({ source: n.source, instance: n.instance });

  const markRead = async (n: Notification, read = true) => {
    if (isRead(n) === read) return;
    setRead([n.id], read);
    try {
      await adapterOf(n).markRead(n.id, read);
      // The disk copy (and the bell's cached count) follow, so a relaunch
      // never resurrects what was just read.
      patchInboxReadState([n.id], read, read ? -1 : 1, {
        accounts: [adapterOf(n).account.id],
      });
    } catch {
      setRead([n.id], !read);
      showToast({
        message: `Couldn't mark ${read ? "read" : "unread"}`,
        tone: "warning",
      });
    }
  };

  // W24: confirm, report per-account failures, put back what failed.
  const markAll = async () => {
    const all = inbox.items;
    setRead(
      all.map((n) => n.id),
      true,
    );
    const results = await Promise.allSettled(
      signedIn.map((a) => a.markAllRead()),
    );
    const failedAccounts = signedIn.filter(
      (_, i) => results[i].status === "rejected",
    );
    patchInboxReadState(
      failedAccounts.length === 0
        ? "all"
        : all
            .filter(
              (n) =>
                !failedAccounts.some(
                  (a) => a.source === n.source && a.instance === n.instance,
                ),
            )
            .map((n) => n.id),
      true,
      failedAccounts.length === 0 ? "zero" : 0,
      {
        accounts: signedIn
          .filter((_, i) => results[i].status === "fulfilled")
          .map((a) => a.account.id),
      },
    );
    // The accounts that did answer have nothing unread, whatever is listed.
    if (failedAccounts.length > 0)
      patchInboxReadState("all", true, "zero", {
        accounts: signedIn
          .filter((a) => !failedAccounts.includes(a))
          .map((a) => a.account.id),
      });
    // That was their private messages, too.
    setMessagesUnread(
      failedAccounts.reduce(
        (sum, a) => sum + lastUnreadMessages(a.account.id),
        0,
      ),
    );
    results.forEach((r, i) => {
      if (r.status !== "rejected") return;
      const a = signedIn[i];
      setRead(
        all
          .filter((n) => n.source === a.source && n.instance === a.instance)
          .map((n) => n.id),
        undefined,
      );
      showToast({
        message: `Couldn't mark ${a.source === "reddit" ? "Reddit" : a.instance} read`,
        tone: "warning",
        haptic: "warning",
      });
    });
  };

  const openNotification = async (n: Notification) => {
    void markRead(n, true);
    if (n.kind === "privateMessage" && n.author) {
      navigation.navigate("MessageThread", {
        correspondentId: n.author.id,
        source: n.source,
        instance: n.instance,
        handle: n.author.handle,
      });
      return;
    }
    const target = notificationTarget(n);
    if (!target) return;
    setOpening(n.id);
    try {
      const post = await adapterOf(n).getPost(target.postId);
      // Open AT the comment the notification is about, not the thread root.
      navigation.navigate("Post", { post, focusCommentId: target.commentId });
    } catch {
      // W21: never fail silently — a deleted post just spun and stopped.
      showToast({
        message: "Couldn't open — it may have been deleted",
        tone: "warning",
        action: { label: "Retry", onPress: () => void openNotification(n) },
      });
    } finally {
      setOpening(null);
    }
  };

  // --- Inline reply (W22b) --------------------------------------------------
  const startReply = (n: Notification) => {
    if (!notificationTarget(n)) return;
    setReplyError(undefined);
    setReplyTo(n);
  };
  const replyTarget = replyTo ? notificationTarget(replyTo) : null;
  const submitReply = async (markdown: string) => {
    if (!replyTo || !replyTarget || replying) return;
    setReplying(true);
    setReplyError(undefined);
    try {
      const sent = await sendReply(adapterOf(replyTo), {
        postId: replyTarget.postId,
        parentId: replyTarget.commentId ?? replyTarget.postId,
        markdown,
        postTitle: replyTo.subject ?? "Reply from your inbox",
      });
      setReplyTo(null);
      if (sent.queued) {
        showToast({
          message: queuedReplyMessage(sent),
          icon: "cloud-upload-outline",
          tone: "warning",
        });
        return;
      }
      void markRead(replyTo, true);
      playHaptic("success");
      showToast({
        message: "Reply sent",
        icon: "checkmark-circle",
        tone: "success",
      });
    } catch (e) {
      setReplyError(
        writeErrorInfo(e, {
          source: replyTo.source,
          instance: replyTo.instance,
          action: "reply",
        }),
      );
      // Reject so the composer keeps the draft — even if it was already
      // closed (Cancel → Save draft) while this was in flight.
      throw e;
    } finally {
      setReplying(false);
    }
  };

  // --- Long-press menu (W22c) -----------------------------------------------
  const menuItems = (n: Notification): ActionItem[] => {
    const items: ActionItem[] = [];
    if (notificationTarget(n)) {
      items.push({
        label: "Reply",
        icon: "arrow-undo-outline",
        onPress: () => startReply(n),
      });
      items.push({
        label: "View context",
        icon: "open-outline",
        onPress: () => void openNotification(n),
      });
    }
    if (!isRead(n))
      items.push({
        label: "Mark read",
        icon: "mail-open-outline",
        onPress: () => void markRead(n, true),
      });
    else if (canMarkUnread(n))
      items.push({
        label: "Mark unread",
        icon: "mail-unread-outline",
        onPress: () => void markRead(n, false),
      });
    if (n.author) {
      const author = n.author;
      items.push({
        label: "Open profile",
        icon: "person-circle-outline",
        onPress: () =>
          navigation.navigate("Profile", {
            userId: author.id,
            source: n.source,
            handle: author.handle,
          }),
      });
    }
    const text = n.body.markdown ?? n.body.text;
    if (text) {
      items.push({
        label: "Copy text",
        icon: "copy-outline",
        onPress: () => {
          void Clipboard.setStringAsync(text).then(() =>
            showToast({ message: "Copied", icon: "checkmark-circle" }),
          );
        },
      });
    }
    return items;
  };

  const header = (
    <View>
      <ScreenHeader
        title="Notifications"
        back={() => navigation.goBack()}
        actions={[
          {
            icon: "chatbubbles-outline",
            label: "Messages",
            badge: messagesUnread > 0 ? messagesUnread : undefined,
            onPress: () => navigation.navigate("Messages"),
          },
        ]}
        trailing={
          signedIn.length > 0 ? (
            <Button
              title="Mark all read"
              variant="ghost"
              size="sm"
              accessibilityLabel="Mark all as read"
              onPress={() => setConfirmAll(true)}
            />
          ) : undefined
        }
      />
      <SegmentedControl
        options={FILTERS}
        value={filter}
        onChange={setFilter}
        style={[styles.tabs, { marginHorizontal: t.spacing.lg }]}
      />
    </View>
  );

  const visible =
    filter === "unread"
      ? // Keep rows you just read in place (dimmed) until the next refresh.
        inbox.items.filter((n) => !n.read || readOverride.get(n.id) === false)
      : inbox.items;

  // A page can hold nothing for this tab with more behind it, and a list with
  // no rows can't be scrolled for the next one. The guard in useAggregateFeed
  // bounds this.
  const keepLooking =
    visible.length === 0 &&
    !inbox.loading &&
    !inbox.refreshing &&
    !inbox.atEnd &&
    !inbox.morePaused &&
    !inbox.loadMoreError &&
    inbox.partialFailures.length === 0 &&
    !inbox.error &&
    signedIn.length > 0;
  const checking =
    !!inbox.revalidating ||
    inbox.refreshing ||
    inbox.loadingMore ||
    keepLooking;
  const askNext =
    keepLooking && !inbox.loadingMore && !inbox.revalidating
      ? inbox.loadMore
      : null;
  // inbox.items: a new array per landed page re-arms this even when
  // loadingMore went true and back within one render.
  useEffect(() => {
    askNext?.();
  }, [askNext, inbox.items]);

  // AI Lens chips on replies/mentions (cache reads; "Everywhere" judges).
  const ai = useAiLensVerdicts(
    visible
      .filter((n) => AI_LENS_KINDS.has(n.kind))
      .map((n) => ({ id: n.id, text: n.body.text, strike: strikeOf(n) })),
  );
  const aiKey = [...ai.verdicts]
    .map(([id, v]) => `${id}:${v.index}`)
    .join(",")
    .concat(ai.showHuman ? "+h" : "");

  const renderItem = ({ item }: { item: Notification }) => {
    const unread = !isRead(item);
    const verdict = ai.verdicts.get(item.id);
    const aiLabel = verdict ? chipLabelFor(verdict.index, ai.showHuman) : null;
    const target = notificationTarget(item);
    const tappable = item.kind === "privateMessage" || target !== null;
    const who = item.author?.handle ?? "Someone";
    // Spoken in full. The row shortens the commonest one: name, server and
    // time share its line, and "your comment" was what got cut off.
    const kindLabel = KIND_LABEL[item.kind] ?? "notification";
    // A18: what the row shows — who/what, subject, the excerpt, where and
    // when (spoken, not "5m"), and unread state.
    const a11yLabel = [
      `${who} ${kindLabel}`,
      item.subject,
      unread ? "unread" : undefined,
      spokenSource(item.source, item.instance),
      spokenRelativeTime(item.createdAt),
      aiLabel ? `AI Lens: likely ${aiLabel}` : undefined,
    ]
      .filter(Boolean)
      .join(", ")
      .concat(item.body.text ? `. ${spokenExcerpt(item.body.text)}` : "");
    const canToggleRead = unread || canMarkUnread(item);
    const actions = [
      ...(canToggleRead
        ? [{ name: "toggleRead", label: unread ? "Mark read" : "Mark unread" }]
        : []),
      ...(target ? [{ name: "reply", label: "Reply" }] : []),
      { name: "menu", label: "More options" },
    ];
    const onAction = (name: string) => {
      if (name === "toggleRead" && canToggleRead) void markRead(item, unread);
      else if (name === "reply") startReply(item);
      else if (name === "menu") setMenuFor(item);
    };
    return (
      <SwipeRow
        unread={unread}
        canToggleRead={canToggleRead}
        canReply={!!target}
        onToggleRead={() => void markRead(item, unread)}
        onReply={() => startReply(item)}
      >
        <Pressable
          onPress={() => openNotification(item)}
          onLongPress={() => {
            playHaptic("medium");
            setMenuFor(item);
          }}
          delayLongPress={350}
          accessibilityRole="button"
          accessibilityLabel={a11yLabel}
          accessibilityState={{ busy: opening === item.id }}
          {...a11yActionProps(actions, onAction)}
          style={({ pressed }) => [
            styles.row,
            {
              borderBottomColor: t.colors.border,
              backgroundColor: pressed
                ? t.colors.cardPressed
                : unread
                  ? t.colors.bgElevated
                  : t.colors.bg,
            },
          ]}
        >
          <Ionicons
            name={KIND_ICON[item.kind] ?? "notifications-outline"}
            size={18}
            color={unread ? t.colors.accentText : t.colors.textTertiary}
            style={{ marginTop: 2 }}
          />
          <View style={{ flex: 1, marginLeft: 12 }}>
            <View style={styles.metaRow}>
              <JText
                variant={unread ? "label" : "meta"}
                numberOfLines={1}
                style={{ flexShrink: 1 }}
              >
                {who}{" "}
                <JText variant="meta" tone="secondary">
                  {item.kind === "commentReply" ? "replied to you" : kindLabel}
                </JText>
              </JText>
              <SourcePill
                source={item.source}
                instance={item.instance}
                size="xs"
              />
              <JText variant="small" tone="tertiary">
                · {relativeTime(item.createdAt)}
              </JText>
              {verdict && aiLabel ? (
                <>
                  {/* Trailing, after a spacer: an arriving verdict takes free
                      space. The row's label already says "AI Lens: …". */}
                  <View style={styles.fill} />
                  <AiLensChip
                    kind="verdict"
                    index={verdict.index}
                    label={aiLabel}
                    itemKey={item.id}
                    testID={`inbox-ai-chip-${item.id}`}
                  />
                </>
              ) : null}
            </View>
            {item.subject ? (
              <JText
                variant="small"
                tone="secondary"
                numberOfLines={1}
                style={{ marginTop: 2 }}
              >
                {item.subject}
              </JText>
            ) : null}
            {item.body.text ? (
              <View style={{ marginTop: 4 }} pointerEvents="none">
                <Markdown
                  source={item.body.text}
                  numberOfLines={3}
                  color={t.colors.textSecondary}
                />
              </View>
            ) : null}
          </View>
          {opening === item.id ? (
            <ActivityIndicator
              color={t.colors.accentText}
              size="small"
              style={{ marginLeft: 8 }}
            />
          ) : unread ? (
            <View style={[styles.dot, { backgroundColor: t.colors.accent }]} />
          ) : tappable ? (
            <Ionicons
              name="chevron-forward"
              size={16}
              color={t.colors.textTertiary}
              style={{ marginLeft: 8, marginTop: 2 }}
            />
          ) : null}
        </Pressable>
      </SwipeRow>
    );
  };

  const caughtUpDetail =
    messagesUnread > 0
      ? `No new notifications — ${messagesUnread} unread message${
          messagesUnread === 1 ? "" : "s"
        }.`
      : "No new notifications.";

  const failed = inbox.partialFailures;
  // An empty list is only good news once every account has answered and
  // there's no more to read.
  const empty = checking ? (
    <ListSkeleton variant="row" />
  ) : failed.length > 0 ? (
    <EmptyView
      title="Nothing else new"
      detail="Your other accounts are caught up."
      icon="checkmark-done-outline"
    />
  ) : !inbox.atEnd ? (
    <EmptyView
      title="Nothing recent"
      detail="Your latest notifications have none. There may be older ones."
      icon="notifications-outline"
    />
  ) : filter === "replies" || filter === "mentions" ? (
    <EmptyView
      title={filter === "replies" ? "No replies yet" : "No mentions yet"}
      detail={
        filter === "replies"
          ? "Replies to your posts and comments show up here."
          : "When someone names you in a thread, it shows up here."
      }
      icon={filter === "replies" ? "chatbubble-ellipses-outline" : "at-outline"}
    />
  ) : (
    <EmptyView
      title="All caught up"
      detail={caughtUpDetail}
      icon="checkmark-done-outline"
      action={
        messagesUnread > 0
          ? {
              label: "Open Messages",
              onPress: () => navigation.navigate("Messages"),
            }
          : undefined
      }
    />
  );
  let body: React.ReactNode;
  if (signedIn.length === 0)
    body = (
      <EmptyView
        title="Not signed in"
        detail="Sign in to a Reddit or Lemmy account to see notifications."
        icon="notifications-off-outline"
        action={{ label: "Sign in", onPress: () => requestLogin(activeSource) }}
      />
    );
  else if (inbox.loading) body = <ListSkeleton variant="row" />;
  else if (
    (inbox.error && inbox.items.length === 0) ||
    // Nobody answered, and nothing saved to show instead.
    (visible.length === 0 && !checking && failed.length >= signedIn.length)
  )
    body = (
      <ErrorView
        error={inbox.error ?? failed[0].error}
        onRetry={inbox.refresh}
        sourceLabel={failedNames(failed) || undefined}
      />
    );
  else
    body = (
      <FlashList
        ref={listRef}
        data={visible}
        keyExtractor={(n) => n.id}
        onScroll={odometer.onScroll}
        scrollEventThrottle={odometer.scrollEventThrottle}
        extraData={`${readOverride.size}:${[...readOverride.values()].join()}:${opening}:${aiKey}`}
        renderItem={renderItem}
        ListHeaderComponent={
          <FailedAccounts
            failures={failed}
            onRetry={inbox.refresh}
            onSignIn={signInAgain}
          />
        }
        ListEmptyComponent={empty}
        onEndReached={inbox.loadMore}
        onEndReachedThreshold={0.6}
        refreshing={inbox.refreshing}
        onRefresh={inbox.refresh}
        ListFooterComponent={
          // (The skeleton of an empty list already says it's loading.)
          visible.length === 0 && checking ? null : (
            <OlderFooter feed={inbox} what="notifications" />
          )
        }
        contentContainerStyle={{
          ...readable,
          paddingBottom: insets.bottom + 24,
        }}
      />
    );

  const accountsLabel = `${signedIn.length} account${
    signedIn.length === 1 ? "" : "s"
  }`;

  return (
    <View style={[styles.fill, { backgroundColor: t.colors.bg }]}>
      {header}
      <View style={styles.fill}>{body}</View>
      <ActionSheet
        visible={menuFor !== null}
        title={
          menuFor
            ? `${menuFor.author?.handle ?? "Notification"} ${KIND_LABEL[menuFor.kind] ?? ""}`.trim()
            : undefined
        }
        items={menuFor ? menuItems(menuFor) : []}
        onClose={() => setMenuFor(null)}
      />
      <ActionSheet
        visible={confirmAll}
        title={`Mark all read across ${accountsLabel}?`}
        items={[
          {
            label: "Mark all read",
            icon: "checkmark-done-outline",
            onPress: () => void markAll(),
          },
        ]}
        onClose={() => setConfirmAll(false)}
      />
      {replyTo && replyTarget ? (
        <CommentComposer
          contextLabel={`Replying to ${replyTo.author?.handle ?? "notification"}`}
          submitting={replying}
          source={replyTo.source}
          identity={adapterOf(replyTo).account}
          parent={{
            author: replyTo.author?.handle ?? "Notification",
            markdown: replyTo.body.markdown ?? replyTo.body.text ?? "",
          }}
          draftKey={draftKeys.reply(
            replyTarget.commentId ?? replyTarget.postId,
          )}
          error={replyError?.message}
          canRetry={replyError?.retryable}
          errorAction={
            replyError?.signIn
              ? {
                  label: "Sign in",
                  onPress: () => {
                    setReplyTo(null);
                    requestLogin(replyTo.source, replyTo.instance);
                  },
                }
              : replyError?.kind === "mayHaveSent"
                ? {
                    // Where it would be. The draft stays with that comment.
                    label: "Open thread",
                    onPress: () => {
                      setReplyTo(null);
                      void openNotification(replyTo);
                    },
                  }
                : undefined
          }
          onSubmit={submitReply}
          onCancel={() => setReplyTo(null)}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  tabs: { marginTop: 4, marginBottom: 8 },
  swipeBg: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 24,
  },
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  metaRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 4, marginLeft: 8, marginTop: 6 },
});
