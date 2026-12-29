import React, { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { FlashList, type FlashListRef } from "@shopify/flash-list";
import * as Clipboard from "expo-clipboard";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import {
  KeyboardGestureArea,
  useKeyboardState,
} from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";

import type { RootStackParamList } from "../types";
import { useAdapters } from "../AdapterContext";
import { useAsync, useFeed } from "../hooks";
import { useLiveConversation } from "../useLiveConversation";
import { useKeyboardFloating, useKeyboardOffset } from "../useKeyboardHeight";
import { useTheme, withAlpha } from "../theme";
import { held } from "../haptics";
import { Markdown } from "../components/Markdown";
import { useMarkdownEditor } from "../components/MarkdownInput";
import { popularEmojiFor } from "../emojiPopular";
import { JText } from "../components/JText";
import { SourcePill } from "../components/SourcePill";
import { Banner } from "../components/Banner";
import { ErrorView, ListSkeleton } from "../components/StateViews";
import { ScreenHeader } from "../components/ScreenHeader";
import { IdentityPill } from "../components/IdentityPill";
import { ActionSheet, type ActionItem } from "../components/ActionSheet";
import { SelectTextModal } from "../components/SelectTextModal";
import { showToast, useToastsAbove } from "../components/Toast";
import { useScreenFocused } from "./post/useLiveThread";
import { relativeTime, spokenRelativeTime } from "../format";
import { a11yActionProps, announce } from "../a11y";
import { spokenExcerpt } from "../spokenExcerpt";
import { writeErrorInfo } from "../writeErrors";
import {
  addFailedMessage,
  draftKeys,
  getCommentDraft,
  getFailedMessages,
  removeFailedMessage,
  writeCommentDraft,
} from "../../app/drafts";
import { patchInboxReadState } from "../../app/userCaches";
import type { DirectMessage } from "../../core/model";
import { usePaneWidth, useReadableInsets } from "../layout";

type Props = NativeStackScreenProps<RootStackParamList, "MessageThread">;

/** "unsure": it went out and no answer came back, so it may have arrived. */
type SendStatus = "sending" | "sent" | "failed" | "unsure";
interface LocalMessage {
  msg: DirectMessage;
  status: SendStatus;
  error?: string;
  /**
   * Server message ids already loaded when this was (re)sent — none of them
   * can be its echo (an earlier identical "ok" must not hide the new one).
   */
  seen?: ReadonlySet<string>;
}
type Row = DirectMessage & { localStatus?: SendStatus; localError?: string };

const DRAFT_DEBOUNCE_MS = 400;
/** After a send that got no answer, when to look whether it arrived. */
const LOOK_AGAIN_MS = 5_000;
/** Empty pages (other people's DMs) to skip before showing an empty thread. */
const MAX_EMPTY_PAGES = 8;
/** A sent local bubble is replaced by the server's copy within this window. */
const ECHO_WINDOW_MS = 5 * 60 * 1000;

/**
 * Which local bubbles (sent, or maybe sent) the server copy now covers —
 * one-to-one: each
 * server message echoes at most one local bubble, and never one whose send
 * saw it already loaded.
 */
export function echoedLocalIds(
  server: readonly DirectMessage[],
  local: readonly LocalMessage[],
): Set<string> {
  const used = new Set<string>();
  const out = new Set<string>();
  for (const l of local) {
    if (l.status !== "sent" && l.status !== "unsure") continue;
    const hit = server.find(
      (m) =>
        m.fromMe &&
        !used.has(m.id) &&
        !l.seen?.has(m.id) &&
        (m.body.text ?? m.body.markdown) === l.msg.body.text &&
        Math.abs(m.createdAt - l.msg.createdAt) < ECHO_WINDOW_MS,
    );
    if (hit) {
      used.add(hit.id);
      out.add(l.msg.id);
    }
  }
  return out;
}

/**
 * One DM conversation, rendered as a chat: their messages left, yours right.
 * Opens at the newest message (W18) and pages older history in from the top.
 * Sends are instant (W19): the bubble appears at once (dimmed while sending),
 * then settles as sent, or failed with "Not delivered · Tap to retry". One that
 * got no answer may have arrived, so it says that and never resends on a tap.
 * Received
 * unread messages are marked read on open, and the unsent text is kept as a
 * per-conversation draft.
 *
 * The composer is the shared markdown editor in a compact chat layout: a
 * growing input, a send button, the formatting bar collapsed behind "Aa", and
 * @mention autocomplete searched on the conversation's own account.
 *
 * Keyboard: the list and composer ride the keyboard together, frame-synced
 * (keyboard-controller), and the list dismisses it interactively — drag down
 * through the composer and the keyboard follows your finger, the composer and
 * the newest messages with it.
 */
export function MessageThreadScreen({ route, navigation }: Props) {
  const readable = useReadableInsets();
  // I7: bubbles take 78% of the readable column, never more than 520pt.
  const paneW = usePaneWidth();
  const bubbleMax = Math.min(
    0.78 * Math.max(0, paneW - 2 * readable.paddingHorizontal - 24),
    520,
  );
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardOffset();
  // "Couldn't send" mustn't cover what you're typing next.
  const composerLayout = useToastsAbove(useScreenFocused(navigation));
  const { correspondentId, source, instance, handle } = route.params;
  const { adapterForEntity } = useAdapters();
  const adapter = adapterForEntity({ source, instance });
  const draftKey = draftKeys.dm(source, instance, correspondentId);

  const thread = useFeed<DirectMessage>(
    (page) => adapter.getMessageThread(correspondentId, page),
    [correspondentId, instance],
  );

  // What they write while you're here (`thread` reads history once).
  const live = useLiveConversation({
    adapter,
    correspondentId,
    history: thread.items,
    ready: !thread.loading && !thread.error,
    navigation,
  });
  const { messages, peek } = live;
  const checkNow = async () => {
    try {
      if ((await live.check()) === 0)
        showToast({ message: "No new messages", icon: "checkmark-circle" });
    } catch {
      showToast({
        message: "Couldn't check for new messages",
        tone: "warning",
        action: { label: "Retry", onPress: () => void checkNow() },
      });
    }
  };

  // Undelivered messages from an earlier visit come back as failed bubbles.
  const [local, setLocal] = useState<LocalMessage[]>(() =>
    getFailedMessages(draftKeys.dm(source, instance, correspondentId)).map(
      (f) => ({
        msg: localMessage(f.id, f.text, f.ts),
        status: f.maybeSent ? ("unsure" as const) : ("failed" as const),
        error: f.maybeSent ? undefined : "Not delivered",
      }),
    ),
  );
  const [draft, setDraft] = useState("");
  /** The "Aa" toggle: the formatting bar is collapsed by default. */
  const [formatOpen, setFormatOpen] = useState(false);
  const [menuFor, setMenuFor] = useState<Row | null>(null);
  const [selectText, setSelectText] = useState<string | null>(null);
  const counter = useRef(0);
  const listRef = useRef<FlashListRef<Row>>(null);
  const typed = useRef(false);

  // --- Composer: the shared markdown editor, compact -----------------------
  const customEmojis = useAsync(
    () =>
      adapter.getCustomEmojis ? adapter.getCustomEmojis() : Promise.resolve([]),
    [source, instance],
  );
  const editor = useMarkdownEditor({
    value: draft,
    onChangeValue: (v) => {
      typed.current = true;
      setDraft(v);
    },
    // The identity pill above already says who's sending; repeating it here
    // wrapped the one-line field's placeholder onto two lines.
    placeholder: "Message",
    accessibilityLabel: "Message text",
    source,
    customEmojis: customEmojis.data ?? undefined,
    popularEmoji: popularEmojiFor(instance),
    emojiInstance: instance,
    minHeight: 40,
    maxHeight: 120,
    // @user / !community autocomplete, searched as the account you write from.
    mentionAdapter: adapter.account.isGuest ? null : adapter,
    inputStyle: [
      styles.input,
      {
        backgroundColor: t.colors.bgElevated,
        borderColor: t.colors.border,
      },
    ],
  });

  // --- Draft per conversation ---------------------------------------------
  useEffect(() => {
    let alive = true;
    void getCommentDraft(draftKey).then((d) => {
      if (alive && d && !typed.current) setDraft(d);
    });
    return () => {
      alive = false;
    };
  }, [draftKey]);
  useEffect(() => {
    if (!typed.current) return;
    const id = setTimeout(
      () => writeCommentDraft(draftKey, draft),
      DRAFT_DEBOUNCE_MS,
    );
    return () => clearTimeout(id);
  }, [draft, draftKey]);

  // Lemmy pages over ALL private messages, so the newest page can hold none
  // of this conversation — and an empty list never fires onStartReached. Keep
  // paging (bounded) until something of this thread shows up or history ends.
  // That bound is this screen's own: loadMore's guard against runaway lists
  // stops sooner, for a scroll that nobody can do over a skeleton.
  const emptyPages = useRef(0);
  const {
    items: threadItems,
    loading: threadLoading,
    loadingMore: threadLoadingMore,
    atEnd: threadAtEnd,
    error: threadError,
    loadMoreError: threadMoreError,
    morePaused: threadPaused,
    loadMoreNow: loadMoreThread = thread.loadMore,
  } = thread;
  const autoPaging =
    threadItems.length === 0 &&
    !threadLoading &&
    !threadAtEnd &&
    !threadError &&
    !threadMoreError &&
    !threadPaused &&
    emptyPages.current < MAX_EMPTY_PAGES;
  useEffect(() => {
    if (!autoPaging || threadLoadingMore) return;
    emptyPages.current++;
    loadMoreThread();
    // threadItems: a new (still empty) array per landed page re-arms this
    // even when loadingMore's true→false flip batched into one render.
  }, [autoPaging, threadLoadingMore, threadItems, loadMoreThread]);

  // --- Mark received messages read on open (best-effort) -------------------
  const marked = useRef(new Set<string>());
  useEffect(() => {
    for (const m of messages) {
      if (m.fromMe || m.read || marked.current.has(m.id)) continue;
      marked.current.add(m.id);
      Promise.resolve()
        .then(() => adapter.markRead(m.id, true))
        // The bell and the cached inbox count it read, too.
        .then(() =>
          patchInboxReadState([m.id], true, -1, {
            accounts: [adapter.account.id],
          }),
        )
        .catch(() => {
          marked.current.delete(m.id);
        });
    }
  }, [messages, adapter]);

  // --- Announce incoming messages (A17) -------------------------------------
  // The first landed page is history, not news; afterwards a new message
  // from them (a refresh or live poll) is spoken. Only messages NEWER than
  // the newest already heard count: an older page paged in by scrolling up
  // (loadMore appends history) is not an arrival.
  const heard = useRef<Set<string> | null>(null);
  const newestHeard = useRef(-Infinity);
  useEffect(() => {
    if (messages.length === 0) return;
    const newest = Math.max(...messages.map((m) => m.createdAt));
    if (heard.current === null) {
      heard.current = new Set(messages.map((m) => m.id as string));
      newestHeard.current = newest;
      return;
    }
    const fresh = messages.filter(
      (m) =>
        !m.fromMe &&
        !heard.current!.has(m.id as string) &&
        m.createdAt > newestHeard.current,
    );
    for (const m of messages) heard.current.add(m.id as string);
    newestHeard.current = Math.max(newestHeard.current, newest);
    const last = fresh[fresh.length - 1];
    if (last)
      announce(
        `New message from ${handle}: ${spokenExcerpt(
          last.body.text ?? last.body.markdown,
        )}`,
      );
  }, [messages, handle]);

  // --- Merge server + local bubbles ----------------------------------------
  const echoed = echoedLocalIds(messages, local);
  const rows: Row[] = [
    ...messages,
    ...local
      .filter((l) => !echoed.has(l.msg.id))
      .map((l) => ({
        ...l.msg,
        localStatus: l.status,
        localError: l.error,
      })),
  ].sort((a, b) => a.createdAt - b.createdAt);

  // The server has it after all: forget the kept copy, too.
  const landed = local
    .filter((l) => l.status === "unsure" && echoed.has(l.msg.id))
    .map((l) => l.msg.id as string)
    .join("|");
  useEffect(() => {
    for (const id of landed ? landed.split("|") : [])
      removeFailedMessage(draftKey, id);
  }, [landed, draftKey]);

  const lookAgain = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(lookAgain.current), []);
  const itemsRef = useRef(messages);
  itemsRef.current = messages;
  const deliver = useCallback(
    async (localId: string, text: string, createdAt: number) => {
      const seen = new Set(itemsRef.current.map((m) => m.id as string));
      setLocal((prev) =>
        prev.map((l) =>
          l.msg.id === localId
            ? {
                ...l,
                msg: { ...l.msg, createdAt },
                status: "sending",
                error: undefined,
                seen,
              }
            : l,
        ),
      );
      try {
        await adapter.sendMessage({ to: correspondentId, markdown: text });
        removeFailedMessage(draftKey, localId);
        setLocal((prev) =>
          prev.map((l) =>
            l.msg.id === localId ? { ...l, status: "sent" } : l,
          ),
        );
        announce("Message sent");
      } catch (e) {
        const info = writeErrorInfo(e, { source, instance, action: "message" });
        const unsure = info.kind === "mayHaveSent";
        // Persist it: the bubble alone dies with the screen.
        addFailedMessage(draftKey, {
          id: localId,
          text,
          ts: createdAt,
          ...(unsure ? { maybeSent: true } : {}),
        });
        setLocal((prev) =>
          prev.map((l) =>
            l.msg.id === localId
              ? {
                  ...l,
                  status: unsure ? "unsure" : "failed",
                  error: info.message,
                }
              : l,
          ),
        );
        showToast({ message: info.message, tone: "danger", haptic: "warning" });
        // Look whether it arrived, once a slow server has had a moment.
        if (unsure) {
          clearTimeout(lookAgain.current);
          lookAgain.current = setTimeout(peek, LOOK_AGAIN_MS);
        }
      }
    },
    [adapter, correspondentId, source, instance, draftKey, peek],
  );
  const discardFailed = useCallback(
    (localId: string) => {
      removeFailedMessage(draftKey, localId);
      setLocal((prev) => prev.filter((l) => l.msg.id !== localId));
    },
    [draftKey],
  );

  function localMessage(id: string, text: string, ts: number): DirectMessage {
    return {
      id: id as DirectMessage["id"],
      dedupKey: id as DirectMessage["dedupKey"],
      source,
      instance,
      read: true,
      createdAt: ts,
      from: {
        id: adapter.account.id,
        username: adapter.account.username,
        handle:
          source === "reddit"
            ? `u/${adapter.account.username}`
            : adapter.account.username,
        avatarUrl: adapter.account.avatarUrl,
      },
      to: { id: correspondentId, username: handle, handle },
      body: { text, markdown: text },
      fromMe: true,
    };
  }

  const send = () => {
    const text = draft.trim();
    if (!text) return;
    const n = counter.current++;
    const now = Date.now();
    // Unique across visits: restored undelivered bubbles keep their ids.
    const msg = localMessage(`local:${now}-${n}`, text, now);
    setLocal((prev) => [...prev, { msg, status: "sending" }]);
    setDraft("");
    writeCommentDraft(draftKey, "");
    requestAnimationFrame(() =>
      listRef.current?.scrollToEnd({ animated: true }),
    );
    void deliver(msg.id, text, now);
  };

  // Sent now, whenever it was written: it moves down to where the server will
  // put it. (Left at its old time, the server's copy, stamped today, wouldn't
  // be recognised as this one and would show beside it.)
  const resend = (id: string, text: string) => {
    void deliver(id, text, Date.now());
    requestAnimationFrame(() =>
      listRef.current?.scrollToEnd({ animated: true }),
    );
  };

  const copyText = (text: string) => {
    void Clipboard.setStringAsync(text).then(() =>
      showToast({ message: "Copied", icon: "checkmark-circle" }),
    );
  };

  const menuItems = (m: Row): ActionItem[] => {
    const text = m.body.text ?? m.body.markdown ?? "";
    const unsure = m.localStatus === "unsure";
    const discard: ActionItem[] =
      m.localStatus === "failed" || unsure
        ? [
            {
              label: unsure ? "Remove this copy" : "Delete unsent message",
              icon: "trash-outline",
              destructive: true,
              onPress: () => discardFailed(m.id),
            },
          ]
        : [];
    return [
      ...(unsure
        ? [
            {
              label: "Send again",
              icon: "refresh" as const,
              onPress: () => resend(m.id, text),
            },
          ]
        : []),
      {
        label: "Copy",
        icon: "copy-outline",
        onPress: () => copyText(text),
      },
      {
        label: "Select text",
        icon: "text-outline",
        onPress: () => setSelectText(text),
      },
      ...discard,
    ];
  };

  const renderItem = ({ item }: { item: Row }) => {
    const mine = item.fromMe;
    const failed = item.localStatus === "failed";
    const unsure = item.localStatus === "unsure";
    const sending = item.localStatus === "sending";
    const text = item.body.text ?? item.body.markdown ?? "";
    // A17: who sent it and when, then the message; the menu (long-press for
    // sighted users) is reachable as custom actions.
    const sender = mine ? "You" : item.from?.handle || handle;
    const when = sending ? "sending" : spokenRelativeTime(item.createdAt);
    const a11yLabel = `${sender}, ${when}: ${spokenExcerpt(text, 2000)}${
      failed ? ". Not delivered" : unsure ? ". May have been sent" : ""
    }`;
    const bubbleActions = [
      ...(failed ? [{ name: "retry", label: "Retry sending" }] : []),
      { name: "copy", label: "Copy" },
      { name: "menu", label: "More options" },
    ];
    const onBubbleAction = (name: string) => {
      if (name === "retry") resend(item.id, text);
      else if (name === "copy") copyText(text);
      else if (name === "menu") setMenuFor(item);
    };
    return (
      <View
        style={[
          styles.bubbleRow,
          { alignItems: mine ? "flex-end" : "flex-start" },
        ]}
      >
        <Pressable
          onPress={
            failed
              ? () => resend(item.id, text)
              : unsure
                ? () => setMenuFor(item)
                : undefined
          }
          onLongPress={held(() => setMenuFor(item))}
          delayLongPress={350}
          accessible
          accessibilityRole={failed || unsure ? "button" : "text"}
          accessibilityLabel={a11yLabel}
          accessibilityHint={
            failed
              ? "Double-tap to retry"
              : unsure
                ? "Double-tap for options"
                : undefined
          }
          accessibilityState={{ busy: sending }}
          {...a11yActionProps(bubbleActions, onBubbleAction)}
          testID={`dm-bubble-${item.id}`}
          style={[
            styles.bubble,
            {
              maxWidth: bubbleMax,
              backgroundColor: mine ? t.colors.accentActive : t.colors.card,
              borderColor: failed
                ? t.colors.danger
                : unsure
                  ? t.colors.warning
                  : t.colors.border,
              borderTopRightRadius: mine ? 4 : 16,
              borderTopLeftRadius: mine ? 16 : 4,
              opacity: sending ? 0.6 : 1,
            },
          ]}
        >
          <Markdown
            source={text}
            color={mine ? t.colors.onAccent : t.colors.text}
            onAccent={mine}
          />
          <JText
            variant="small"
            style={[
              styles.time,
              {
                color: mine
                  ? withAlpha(t.colors.onAccent, 0.85)
                  : t.colors.textTertiary,
              },
            ]}
          >
            {sending ? "Sending…" : relativeTime(item.createdAt)}
          </JText>
        </Pressable>
        {failed ? (
          <Pressable
            onPress={() => resend(item.id, text)}
            accessibilityRole="button"
            accessibilityLabel={`Retry sending. Not delivered${
              item.localError ? `: ${item.localError}` : ""
            }`}
            hitSlop={8}
            style={styles.failedRow}
          >
            <Ionicons
              name="alert-circle"
              size={t.iconSize.xs}
              color={t.colors.danger}
              accessible={false}
            />
            <JText variant="small" tone="danger" style={{ marginLeft: 4 }}>
              Not delivered · Tap to retry
            </JText>
          </Pressable>
        ) : unsure ? (
          // Not a retry: a tap here would send a second copy of one that
          // may well have arrived. (The bubble says this to VoiceOver.)
          <Pressable
            onPress={() => setMenuFor(item)}
            accessible={false}
            importantForAccessibility="no-hide-descendants"
            hitSlop={8}
            style={styles.failedRow}
          >
            <Ionicons
              name="help-circle"
              size={t.iconSize.xs}
              color={t.colors.warning}
            />
            <JText variant="small" tone="warning" style={{ marginLeft: 4 }}>
              May have been sent · Tap for options
            </JText>
          </Pressable>
        ) : null}
      </View>
    );
  };

  const header = (
    <ScreenHeader
      title={handle}
      back={() => navigation.goBack()}
      onTitlePress={() =>
        navigation.navigate("Profile", {
          userId: correspondentId,
          source,
          handle,
        })
      }
      titleAccessibilityLabel={`Open ${handle}'s profile`}
      titleAccessory={
        <SourcePill source={source} instance={instance} size="xs" />
      }
      actions={[
        {
          icon: "refresh",
          label: "Check for new messages",
          disabled: live.checking || thread.loading,
          onPress: () => void (thread.error ? thread.refresh() : checkNow()),
        },
      ]}
    />
  );

  // Ride the keyboard on the UI thread, frame-synced — including an
  // interactive drag-to-dismiss. The keyboard covers the home-indicator area
  // the composer's paddingBottom already reserves, so lift by the rest. The
  // list moves WITH the composer (translate, not a resize), so the newest
  // messages stay glued above it the way they do in Messages.
  const liftStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: -Math.max(keyboard.value - insets.bottom, 0) }],
  }));
  // Lifted, the list's top slides under the header; once the keyboard has
  // settled, inset the scroll content by the same amount so the oldest
  // messages stay reachable.
  // keyboard-controller reports a docked height even for a floating iPad
  // keyboard (which lifts nothing — see useKeyboardOffset): no inset then.
  const settledKeyboard = useKeyboardState((s) => (s.isVisible ? s.height : 0));
  const floatingKeyboard = useKeyboardFloating();
  const topInset = floatingKeyboard
    ? 0
    : Math.max(settledKeyboard - insets.bottom, 0);

  let body: React.ReactNode;
  if ((thread.loading || autoPaging) && rows.length === 0)
    body = <ListSkeleton variant="row" />;
  else if (thread.error && rows.length === 0)
    body = <ErrorView error={thread.error} onRetry={thread.refresh} />;
  else
    body = (
      <FlashList
        ref={listRef}
        data={rows}
        keyExtractor={(m) => m.id}
        renderItem={renderItem}
        extraData={local}
        // W18: open at the newest message; older pages load in at the top.
        maintainVisibleContentPosition={{
          startRenderingFromBottom: true,
          autoscrollToBottomThreshold: 0.2,
        }}
        onStartReached={thread.loadMore}
        onStartReachedThreshold={0.6}
        // Drag down to take the keyboard away with your finger; the lifted
        // composer and list follow it frame by frame.
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
        contentInset={{ top: topInset }}
        scrollIndicatorInsets={{ top: topInset }}
        ListHeaderComponent={
          // Only undelivered messages to show, and the rest didn't load.
          thread.error ? (
            <Banner
              tone="warning"
              icon="cloud-offline-outline"
              message="Couldn't load this conversation — tap to retry"
              onPress={thread.refresh}
            />
          ) : null
        }
        ListFooterComponent={<View style={{ height: 12 }} />}
        contentContainerStyle={{ ...readable, paddingTop: 8, paddingBottom: 8 }}
      />
    );

  const canSend = draft.trim().length > 0 && !editor.uploading;

  return (
    <View style={[styles.fill, { backgroundColor: t.colors.bg }]}>
      {header}
      {/* Clips the lifted list under the header. The gesture area gives
          Android the iOS-style finger-following dismissal; on iOS the list's
          keyboardDismissMode="interactive" does it natively. No `offset` /
          textInputNativeID: on iOS that's an invisible input accessory view,
          and with one attached (keyboard-controller 1.20.7) the keyboard
          stays up over the previous screen when you go back mid-typing. */}
      <KeyboardGestureArea style={styles.clip} interpolator="ios">
        <Animated.View style={[styles.fill, liftStyle]}>
          <View style={styles.fill}>{body}</View>
          <View
            style={[
              styles.composer,
              {
                borderTopColor: t.colors.border,
                backgroundColor: t.colors.bg,
                paddingBottom: insets.bottom + 8,
              },
            ]}
            onLayout={composerLayout}
            testID="dm-composer"
          >
            <View style={styles.identityRow}>
              <IdentityPill account={adapter.account} prefix="as" />
            </View>
            {/* Mention suggestions / alt-text chip show even while the
                formatting bar is collapsed. */}
            {editor.assist}
            {formatOpen ? editor.formatBar : null}
            <View style={styles.inputRow}>
              <Pressable
                onPress={() => setFormatOpen((o) => !o)}
                hitSlop={4}
                accessibilityRole="button"
                accessibilityLabel="Formatting"
                accessibilityHint={
                  formatOpen
                    ? "Hides the formatting bar"
                    : "Shows bold, italic, links and more"
                }
                accessibilityState={{ expanded: formatOpen }}
                testID="dm-format-toggle"
                style={[
                  styles.aa,
                  formatOpen && { backgroundColor: t.colors.bgElevated },
                ]}
              >
                <JText
                  variant="headline"
                  tone={formatOpen ? "accent" : "secondary"}
                  maxScale={1.2}
                >
                  Aa
                </JText>
              </Pressable>
              <View style={styles.fill}>{editor.input}</View>
              <Pressable
                onPress={send}
                disabled={!canSend}
                hitSlop={4}
                accessibilityRole="button"
                accessibilityLabel="Send message"
                accessibilityState={{ disabled: !canSend }}
                style={[
                  styles.send,
                  {
                    backgroundColor: canSend
                      ? t.colors.accentActive
                      : t.colors.bgElevated,
                  },
                ]}
              >
                <Ionicons
                  name="arrow-up"
                  size={t.iconSize.md}
                  color={canSend ? t.colors.onAccent : t.colors.textTertiary}
                />
              </Pressable>
            </View>
          </View>
        </Animated.View>
      </KeyboardGestureArea>
      {editor.overlays}
      <ActionSheet
        visible={menuFor !== null}
        title="Message"
        items={menuFor ? menuItems(menuFor) : []}
        onClose={() => setMenuFor(null)}
      />
      <SelectTextModal
        visible={selectText !== null}
        text={selectText ?? ""}
        onClose={() => setSelectText(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  clip: { flex: 1, overflow: "hidden" },
  bubbleRow: { paddingHorizontal: 12, marginVertical: 2 },
  bubble: {
    maxWidth: "78%",
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
  },
  time: { marginTop: 4, alignSelf: "flex-end" },
  failedRow: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 4,
    minHeight: 24,
  },
  composer: {
    paddingHorizontal: 12,
    paddingTop: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  identityRow: { marginBottom: 6 },
  inputRow: { flexDirection: "row", alignItems: "flex-end" },
  input: {
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 10,
  },
  aa: {
    width: 44,
    height: 44,
    borderRadius: 22,
    marginRight: 4,
    alignItems: "center",
    justifyContent: "center",
  },
  send: {
    width: 44,
    height: 44,
    borderRadius: 22,
    marginLeft: 8,
    alignItems: "center",
    justifyContent: "center",
  },
});
