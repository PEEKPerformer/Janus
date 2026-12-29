import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
  useWindowDimensions,
} from "react-native";
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { singleLineInputType, useTheme } from "../theme";
import { useKeyboardHeight, useKeyboardOffset } from "../useKeyboardHeight";
import { DURATION, SPRING } from "../motion";
import { playHaptic } from "../haptics";
import { stripUploadPlaceholders, useMarkdownEditor } from "./MarkdownInput";
import { ActionSheet, type ActionItem } from "./ActionSheet";
import { Button } from "./Button";
import { IconButton } from "./IconButton";
import { IdentityPill } from "./IdentityPill";
import { JText } from "./JText";
import { Markdown } from "./Markdown";
import type { Obscured } from "./MarkdownImage";
import { SegmentedControl } from "./SegmentedControl";
import { overLimit } from "./CharCounter";
import {
  getCommentDraft,
  writeCommentDraft,
  clearCommentDraft,
} from "../../app/drafts";
import { writeErrorMessage } from "../writeErrors";
import type { CustomEmoji } from "../../core/model";
import type { SourceKind } from "../../core/ids";
import type { AccountRef, JanusFile, SourceAdapter } from "../../core/adapter";
import { useOptionalAdapters } from "../AdapterContext";
import { useAnnounce } from "../a11y";

const DRAFT_DEBOUNCE_MS = 400;
/** Default limit when the host doesn't pass one (Reddit + Lemmy comments/DMs). */
const DEFAULT_LIMIT = 10000;
/** About how tall the composer is, until it has been laid out. */
const RISE = 300;

export interface CommentComposerProps {
  // --- Original props (PostScreen / ProfileScreen already pass these) ------
  /** "Replying to u/x", "Editing comment", "Message u/x"… */
  contextLabel: string;
  /** The host's request is in flight: Post shows a spinner, input locks. */
  submitting: boolean;
  /** Pre-filled text (an edit's current body, or a quote). */
  initialText?: string;
  /** "Post" (a11y "Post comment"), "Save" (edit mode), "Send" (DM). */
  submitLabel?: string;
  /** Drives source-specific markdown (spoilers) and the default limit. */
  source?: SourceKind;
  customEmojis?: CustomEmoji[];
  popularEmoji?: string[];
  emojiInstance?: string;
  /**
   * Submit the trimmed markdown. `extra.subject` is set when the `subject`
   * prop is on. May return a promise; a REJECTION keeps the draft (resolve or
   * void both count as "handed off" — see `draftKey` for when it's cleared).
   */
  onSubmit: (
    markdown: string,
    extra?: { subject?: string },
  ) => void | Promise<unknown>;
  /** Close the composer. Called after the discard/save-draft choice (W1). */
  onCancel: () => void;

  // --- New, optional (W1/W3/W6/W7/W9/W29/W33/W37/W39) ----------------------
  /**
   * Persist the text as a draft under this key (W1). Use `draftKeys` from
   * app/drafts: `reply:${targetId}`, `edit:${targetId}`,
   * `dm:${source}:${instance}:${userId}`. Behaviour:
   *  - on mount, a saved draft that differs from `initialText` is restored and
   *    a "Draft restored · Discard" row appears;
   *  - autosaves 400 ms after typing stops;
   *  - cleared when the composer UNMOUNTS after a submit while no `error` is
   *    showing (the host closed it on success), or on "Discard";
   *  - Cancel with unsaved changes asks Discard / Save draft / Keep editing.
   * Without a draftKey, Cancel with changes asks Discard / Keep editing.
   */
  draftKey?: string;
  /** Who you're writing as (W6): `adapterForEntity(target).account`. */
  identity?: AccountRef;
  /** Makes the identity pill a button (switch account). */
  onIdentityPress?: () => void;
  /**
   * What you're replying to (W7): shown as a collapsible 3-line excerpt above
   * the input, with a "Quote" button that inserts it as `> ` lines at the caret.
   * `obscurePictures`: opened, its pictures are covered like the thread's.
   */
  parent?: {
    author: string;
    markdown: string;
    /** Its pictures wait for a tap, as they do in the thread. */
    obscurePictures?: Obscured;
  };
  /**
   * Inline submit error (W3), shown above the toolbar in the danger tone with
   * a Retry button; a warning haptic plays when it appears. The host clears it
   * (e.g. on the next submit). Prefer this over a toast — toasts render behind
   * the composer.
   */
  error?: string;
  /** Retry handler; defaults to submitting the current text again. */
  onRetry?: () => void;
  /**
   * False hides Retry (WriteErrorInfo's `retryable`): one that may have
   * posted already mustn't go out twice on one tap. The submit button stays
   * for whoever has looked.
   */
  canRetry?: boolean;
  /** An extra action next to Retry, e.g. `{ label: "Sign in", onPress }`. */
  errorAction?: { label: string; onPress: () => void };
  /**
   * "edit" disables Save until the text actually changed (W33). Inferred as
   * "edit" when `submitLabel === "Save"`, else "reply".
   */
  mode?: "reply" | "edit" | "message";
  /** Show a Subject field above the body (Reddit DMs, W37). */
  subject?: { initial?: string; placeholder?: string };
  /** Character limit for the counter + submit gate (default 10,000). */
  limit?: number;
  /** Upload handler for the toolbar's Image button (W29), e.g. Lemmy pict-rs. */
  onUploadImage?: (file: JanusFile) => Promise<string>;
  /** Placeholder for the body (default "Share your thoughts…"). */
  placeholder?: string;
  /**
   * The adapter @user / !community autocomplete searches (W30). Defaults to
   * the adapter that owns `identity` (via AdapterContext); pass `null` to
   * turn autocomplete off.
   */
  mentionAdapter?: SourceAdapter | null;
  testID?: string;
}

/**
 * Rich, Reddit-style markdown comment composer (bottom panel over the thread).
 * The editing surface — formatting toolbar, custom emoji, preview — is the
 * shared {@link MarkdownInput}, so comments, DMs, and post bodies all behave
 * the same. Output stays markdown so edits round-trip.
 *
 * It is a proper modal: VoiceOver can't reach the thread behind it, the
 * two-finger escape runs the cancel flow, and tapping the dimmed backdrop only
 * dismisses the keyboard (it never throws your text away). It rides the
 * keyboard on the UI thread, frame-synced (useKeyboardOffset, backed by
 * react-native-keyboard-controller) — toolbar and mention strip included, as
 * they live inside the sheet — and can expand to full height.
 * See {@link CommentComposerProps} for the optional draft / identity / parent /
 * error / subject wiring.
 */
export function CommentComposer({
  contextLabel,
  submitting,
  initialText = "",
  submitLabel = "Post",
  source,
  customEmojis,
  popularEmoji = [],
  emojiInstance,
  onSubmit,
  onCancel,
  draftKey,
  identity,
  onIdentityPress,
  parent,
  error,
  onRetry,
  canRetry = true,
  errorAction,
  mode: modeProp,
  subject,
  limit = DEFAULT_LIMIT,
  onUploadImage,
  placeholder = "Share your thoughts…",
  mentionAdapter: mentionAdapterProp,
  testID,
}: CommentComposerProps) {
  const t = useTheme();
  const adapterCtx = useOptionalAdapters();
  const adapterFor = adapterCtx?.adapterForEntity;
  const derivedAdapter = useMemo(
    () =>
      identity && adapterFor ? safeAdapterFor(adapterFor, identity) : null,
    [adapterFor, identity?.source, identity?.instance],
  );
  const mentionAdapter =
    mentionAdapterProp !== undefined ? mentionAdapterProp : derivedAdapter;
  const insets = useSafeAreaInsets();
  const { height: winH } = useWindowDimensions();
  const keyboard = useKeyboardOffset();
  const keyboardNow = useKeyboardHeight();
  const mode = modeProp ?? (submitLabel === "Save" ? "edit" : "reply");

  const [text, setText] = useState(initialText);
  const [subjectText, setSubjectText] = useState(subject?.initial ?? "");
  const [restored, setRestored] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [parentOpen, setParentOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  /** Re-sends the image whose upload failed (same file, no re-pick). */
  const uploadRetry = useRef<(() => void) | null>(null);

  // --- Drafts (W1) ---------------------------------------------------------
  const touched = useRef(false);
  const submitted = useRef(false);
  /** The host's submit promise while it's in flight (see the unmount flush). */
  const inflight = useRef<Promise<unknown> | null>(null);
  const discarded = useRef(false);
  const errorRef = useRef(error);
  errorRef.current = error;
  const textRef = useRef(text);
  textRef.current = text;

  useEffect(() => {
    if (!draftKey) return;
    let alive = true;
    void getCommentDraft(draftKey).then((d) => {
      // Don't clobber anything typed while the draft was loading.
      if (!alive || touched.current || !d || !d.trim()) return;
      if (d === initialText) return;
      setText(d);
      setRestored(true);
    });
    return () => {
      alive = false;
    };
    // Mount-only: a composer instance is bound to one target.
  }, []);

  useEffect(() => {
    if (!draftKey || !touched.current) return;
    const id = setTimeout(() => {
      if (discarded.current) return;
      // An in-flight upload's placeholder never belongs in a saved draft.
      const keep = stripUploadPlaceholders(text);
      if (keep.trim() && keep !== initialText)
        writeCommentDraft(draftKey, keep);
      else writeCommentDraft(draftKey, "");
    }, DRAFT_DEBOUNCE_MS);
    return () => clearTimeout(id);
  }, [text, draftKey, initialText]);

  // On unmount: a successful hand-off (submitted, no error showing) clears the
  // draft; otherwise flush the latest text so nothing typed is lost. Closed
  // (Cancel → Save draft) while the request is still in flight, the draft is
  // kept until the request settles — cleared only if it succeeded.
  useEffect(
    () => () => {
      if (!draftKey) return;
      if (discarded.current) {
        void clearCommentDraft(draftKey);
        return;
      }
      const latest = stripUploadPlaceholders(textRef.current);
      const keep = () => {
        if (latest.trim() && latest !== initialText)
          writeCommentDraft(draftKey, latest);
      };
      const pending = inflight.current;
      if (submitted.current && pending) {
        keep();
        pending.then(
          () => void clearCommentDraft(draftKey),
          () => keep(),
        );
        return;
      }
      if (submitted.current && !errorRef.current) {
        void clearCommentDraft(draftKey);
        return;
      }
      if (touched.current) keep();
    },
    [],
  );

  // --- Submit / error (W3, W9, W33) ----------------------------------------
  const trimmed = text.trim();
  const changed = mode !== "edit" || trimmed !== initialText.trim();
  const tooLong = overLimit(text, limit);
  const canSendText = trimmed.length > 0 && changed && !tooLong && !submitting;

  const submit = () => {
    if (!canSend) return;
    submitted.current = true;
    const extra = subject ? { subject: subjectText.trim() } : undefined;
    const result = extra ? onSubmit(trimmed, extra) : onSubmit(trimmed);
    if (result && typeof (result as Promise<unknown>).then === "function") {
      const p = result as Promise<unknown>;
      inflight.current = p;
      p.then(
        () => {
          if (inflight.current === p) inflight.current = null;
        },
        () => {
          submitted.current = false;
          if (inflight.current === p) inflight.current = null;
        },
      );
    }
  };

  useEffect(() => {
    if (error) {
      submitted.current = false;
      playHaptic("warning");
    }
  }, [error]);
  // iOS ignores live regions / role="alert": speak the errors (A2).
  useAnnounce(error);
  useAnnounce(uploadError ? `Upload failed. ${uploadError}` : null);

  // --- Cancel (W1, W26) ------------------------------------------------------
  // Down and out with the keyboard; the host lets go of it once it's gone.
  const arrival = useSharedValue(0);
  const leave = () => {
    Keyboard.dismiss();
    arrival.value = withTiming(0, { duration: DURATION.dismiss }, (done) => {
      if (done) runOnJS(onCancel)();
    });
  };
  const dirty = trimmed.length > 0 && text !== initialText;
  const noun =
    mode === "edit" ? "changes" : mode === "message" ? "message" : "reply";
  const requestCancel = () => {
    if (!dirty) {
      if (draftKey && !text.trim()) void clearCommentDraft(draftKey);
      leave();
      return;
    }
    Keyboard.dismiss();
    setConfirmOpen(true);
  };
  const confirmItems: ActionItem[] = [
    {
      label: `Discard ${noun}`,
      icon: "trash-outline",
      destructive: true,
      onPress: () => {
        discarded.current = true;
        if (draftKey) writeCommentDraft(draftKey, "");
        leave();
      },
    },
    ...(draftKey
      ? [
          {
            label: "Save draft",
            icon: "bookmark-outline" as const,
            onPress: () => {
              writeCommentDraft(draftKey, stripUploadPlaceholders(text));
              leave();
            },
          },
        ]
      : []),
    {
      label: "Keep editing",
      icon: "create-outline",
      onPress: () => editorRef.current?.focus(),
    },
  ];

  const discardRestored = () => {
    touched.current = true;
    setText(initialText);
    setRestored(false);
    if (draftKey) writeCommentDraft(draftKey, "");
  };

  // --- Layout (W8, W39) ------------------------------------------------------
  // Collapsed, the sheet slides on the keyboard (a transform: no per-frame
  // layout). Expanded, it must fill exactly the space above the keyboard, so
  // the margin itself follows the keyboard.
  const bottomInset = insets.bottom;
  // It comes up from the edge with the keyboard, and the dim comes with it.
  const below = useSharedValue(RISE);
  useEffect(() => {
    arrival.value = withSpring(1, SPRING.gentle);
  }, [arrival]);
  const dimStyle = useAnimatedStyle(() => ({
    opacity: Math.min(1, arrival.value),
  }));
  const sheetStyle = useAnimatedStyle(
    () =>
      expanded
        ? {
            marginBottom: Math.max(keyboard.value, bottomInset),
            transform: [{ translateY: (1 - arrival.value) * below.value }],
          }
        : {
            marginBottom: bottomInset,
            transform: [
              {
                translateY:
                  (1 - arrival.value) * below.value -
                  Math.max(keyboard.value - bottomInset, 0),
              },
            ],
          },
    [expanded, bottomInset],
  );
  // Expanded: the input takes what's left above the keyboard under the chrome.
  const chrome = 200 + (parent ? 64 : 0) + (subject ? 52 : 0);
  const expandedMax = Math.max(
    160,
    winH - insets.top - Math.max(keyboardNow, insets.bottom) - chrome,
  );
  const inputMax = expanded ? expandedMax : 240;

  const a11ySubmit = submitLabel === "Post" ? "Post comment" : submitLabel;

  const editor = useMarkdownEditor({
    value: text,
    onChangeValue: (v) => {
      touched.current = true;
      setText(v);
    },
    onUploadError: (e, retry) => {
      uploadRetry.current = retry ?? null;
      setUploadError(
        e instanceof Error && /^Photo library/.test(e.message)
          ? e.message
          : writeErrorMessage(e, { source, action: "upload" }),
      );
    },
    placeholder,
    accessibilityLabel: "Comment text",
    source,
    customEmojis,
    popularEmoji,
    emojiInstance,
    autoFocus: true,
    editable: !submitting,
    maxHeight: inputMax,
    limit,
    onUploadImage,
    mentionAdapter,
    previewing,
    onPreviewingChange: setPreviewing,
  });
  const editorRef = { current: editor.handle };
  // Never send (or save) `![Uploading image 1…]()` — wait for the upload.
  const canSend = canSendText && !editor.uploading;

  return (
    <View
      style={[StyleSheet.absoluteFill, styles.backdrop, styles.flexEnd]}
      testID={testID}
    >
      {/* Tapping the dim only dismisses the keyboard (W1); not a VO element. */}
      <Animated.View style={[StyleSheet.absoluteFill, dimStyle]}>
        <Pressable
          style={[StyleSheet.absoluteFill, { backgroundColor: t.colors.scrim }]}
          onPress={() => Keyboard.dismiss()}
          accessible={false}
          importantForAccessibility="no"
          testID="composer-backdrop"
        />
      </Animated.View>
      <Animated.View
        accessibilityViewIsModal
        onAccessibilityEscape={requestCancel}
        onLayout={(e) => {
          below.value = e.nativeEvent.layout.height + bottomInset;
        }}
        style={[
          styles.sheet,
          {
            backgroundColor: t.colors.bgElevated,
            borderColor: t.colors.border,
            borderTopLeftRadius: t.radius.sheet,
            borderTopRightRadius: t.radius.sheet,
            paddingHorizontal: t.spacing.lg,
          },
          expanded && { flex: 1, marginTop: insets.top + t.spacing.sm },
          sheetStyle,
        ]}
      >
        <View style={styles.bar}>
          <Button
            title="Cancel"
            variant="ghost"
            size="sm"
            accessibilityLabel="Cancel comment"
            onPress={requestCancel}
          />
          <View style={styles.center}>
            <JText
              variant="label"
              tone="secondary"
              numberOfLines={1}
              style={styles.centerText}
            >
              {contextLabel}
            </JText>
            {identity ? (
              <View style={styles.identity}>
                <IdentityPill
                  account={identity}
                  prefix="as"
                  onPress={onIdentityPress}
                  testID="composer-identity"
                />
              </View>
            ) : null}
          </View>
          {submitting ? (
            <View style={styles.spinner}>
              <ActivityIndicator
                color={t.colors.accentText}
                accessibilityLabel="Sending"
              />
            </View>
          ) : (
            <Button
              title={submitLabel}
              size="sm"
              disabled={!canSend}
              accessibilityLabel={a11ySubmit}
              onPress={submit}
            />
          )}
        </View>

        {restored ? (
          <View style={styles.row}>
            <JText variant="small" tone="tertiary" style={styles.flex}>
              Draft restored
            </JText>
            <Button
              title="Discard"
              variant="ghost"
              size="sm"
              accessibilityLabel="Discard restored draft"
              onPress={discardRestored}
            />
          </View>
        ) : null}

        {parent ? (
          <View
            style={[
              styles.parent,
              {
                borderLeftColor: t.colors.border,
                maxHeight: parentOpen ? winH * 0.4 : undefined,
              },
            ]}
          >
            <Pressable
              onPress={() => setParentOpen((o) => !o)}
              accessibilityRole="button"
              accessibilityLabel={`${parent.author} wrote`}
              accessibilityHint={
                parentOpen ? "Collapse the excerpt" : "Expand the excerpt"
              }
              accessibilityState={{ expanded: parentOpen }}
              style={styles.flex}
            >
              <JText variant="small" tone="tertiary">
                {parent.author}
              </JText>
              {parentOpen ? (
                <ScrollView style={{ maxHeight: winH * 0.4 - 24 }}>
                  <Markdown
                    source={parent.markdown}
                    obscurePictures={parent.obscurePictures}
                  />
                </ScrollView>
              ) : (
                // Drawn, not raw: a reply mustn't spoil what it answers.
                <View pointerEvents="none">
                  <Markdown
                    source={parent.markdown}
                    numberOfLines={3}
                    color={t.colors.textSecondary}
                  />
                </View>
              )}
            </Pressable>
            <Button
              title="Quote"
              variant="ghost"
              size="sm"
              icon="chatbox-ellipses-outline"
              accessibilityLabel={`Quote ${parent.author}`}
              disabled={previewing || submitting}
              onPress={() => {
                touched.current = true;
                editorRef.current?.insertQuote(parent.markdown);
              }}
            />
          </View>
        ) : null}

        <View style={styles.row}>
          <SegmentedControl
            label="Editor"
            value={previewing ? "preview" : "write"}
            onChange={(v) => setPreviewing(v === "preview")}
            options={[
              { id: "write", label: "Write" },
              { id: "preview", label: "Preview" },
            ]}
            style={styles.segment}
          />
          <View style={styles.flex} />
          <IconButton
            icon={expanded ? "contract-outline" : "expand-outline"}
            label={expanded ? "Shrink composer" : "Expand composer"}
            size="md"
            tone="secondary"
            onPress={() => setExpanded((e) => !e)}
          />
        </View>

        {subject ? (
          <TextInput
            value={subjectText}
            onChangeText={(s) => {
              touched.current = true;
              setSubjectText(s);
            }}
            placeholder={subject.placeholder ?? "Subject (optional)"}
            placeholderTextColor={t.colors.textTertiary}
            maxLength={100}
            editable={!submitting}
            accessibilityLabel="Message subject"
            style={[
              singleLineInputType(t.type.body),
              { minHeight: 37 },
              styles.subject,
              { color: t.colors.text, borderBottomColor: t.colors.border },
            ]}
          />
        ) : null}

        <View style={expanded ? styles.flex : undefined}>{editor.input}</View>

        {error ? (
          <View style={[styles.row, styles.error]}>
            <JText
              variant="small"
              tone="danger"
              style={styles.flex}
              accessibilityRole="alert"
            >
              {error}
            </JText>
            {errorAction ? (
              <Button
                title={errorAction.label}
                variant="ghost"
                size="sm"
                onPress={errorAction.onPress}
              />
            ) : null}
            {canRetry ? (
              <Button
                title="Retry"
                variant="ghost"
                size="sm"
                accessibilityLabel="Retry"
                disabled={submitting}
                onPress={onRetry ?? submit}
              />
            ) : null}
          </View>
        ) : null}

        {uploadError ? (
          <View style={[styles.row, styles.error]}>
            <JText
              variant="small"
              tone="danger"
              style={styles.flex}
              accessibilityRole="alert"
            >
              {uploadError}
            </JText>
            {uploadRetry.current ? (
              <Button
                title="Retry"
                variant="ghost"
                size="sm"
                accessibilityLabel="Retry upload"
                testID="upload-retry"
                onPress={() => {
                  const retry = uploadRetry.current;
                  uploadRetry.current = null;
                  setUploadError(null);
                  retry?.();
                }}
              />
            ) : null}
            <Button
              title="Dismiss"
              variant="ghost"
              size="sm"
              accessibilityLabel="Dismiss upload error"
              onPress={() => {
                uploadRetry.current = null;
                setUploadError(null);
              }}
            />
          </View>
        ) : null}

        {/* Pinned under the input, riding the keyboard with the sheet. */}
        {editor.toolbar}
      </Animated.View>
      {editor.overlays}

      <ActionSheet
        visible={confirmOpen}
        title={`Discard this ${noun === "changes" ? "edit" : noun}?`}
        items={confirmItems}
        onClose={() => setConfirmOpen(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: { zIndex: 200 },
  flexEnd: { flex: 1, justifyContent: "flex-end" },
  flex: { flex: 1 },
  sheet: { borderTopWidth: StyleSheet.hairlineWidth },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 6,
    gap: 8,
  },
  center: { flex: 1, alignItems: "center" },
  centerText: { textAlign: "center" },
  identity: { marginTop: 2, maxWidth: "100%" },
  spinner: { minWidth: 56, minHeight: 32, justifyContent: "center" },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  parent: {
    flexDirection: "row",
    alignItems: "flex-start",
    borderLeftWidth: 3,
    paddingLeft: 8,
    marginVertical: 4,
    gap: 4,
  },
  segment: { minWidth: 180 },
  subject: {
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    marginBottom: 4,
  },
  error: { paddingVertical: 4 },
});

/** The adapter for an identity's instance, or null when none is registered. */
function safeAdapterFor(
  adapterFor: (e: {
    source: AccountRef["source"];
    instance: string;
  }) => SourceAdapter,
  identity: AccountRef,
): SourceAdapter | null {
  try {
    return adapterFor({ source: identity.source, instance: identity.instance });
  } catch {
    return null;
  }
}
