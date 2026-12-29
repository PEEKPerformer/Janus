import React, { useImperativeHandle, useRef, useState } from "react";
import {
  Platform,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import * as Clipboard from "expo-clipboard";
import { useTheme } from "../theme";
import { EmojiPickerSheet } from "./EmojiPicker";
import { JText } from "./JText";
import { Markdown } from "./Markdown";
import { MarkdownToolbar } from "./MarkdownToolbar";
import { CharCounter } from "./CharCounter";
import { MentionSuggestions } from "./MentionSuggestions";
import { AltTextSheet } from "./AltTextSheet";
import { Button } from "./Button";
import { IconButton } from "./IconButton";
import { useMentionAutocomplete } from "../useMentionAutocomplete";
import { isHttpUrl } from "../links";
import { pickLibraryImage } from "../imagePicker";
import {
  applyFormat,
  imageAt,
  insertQuote as quoteInto,
  linkifyPaste,
  setImageAlt,
  type EditResult,
  type ImageRef,
  type FormatAction,
  type Selection,
} from "../markdownEditor";
import type { CustomEmoji } from "../../core/model";
import type { SourceKind } from "../../core/ids";
import type { JanusFile, SourceAdapter } from "../../core/adapter";
import { announce, focusOn } from "../a11y";

/** Imperative handle (W7 quote insert, focus after restoring a draft). */
export interface MarkdownInputHandle {
  focus(): void;
  blur(): void;
  /** Insert raw text at the caret (replacing the selection). */
  insertText(text: string): void;
  /** Insert `markdown` as a `> ` blockquote paragraph at the caret. */
  insertQuote(markdown: string): void;
}

export interface MarkdownEditorOptions {
  value: string;
  onChangeValue: (v: string) => void;
  placeholder?: string;
  accessibilityLabel?: string;
  /** Drives source-specific syntax (e.g. spoilers). */
  source?: SourceKind;
  customEmojis?: CustomEmoji[];
  popularEmoji?: string[];
  emojiInstance?: string;
  autoFocus?: boolean;
  editable?: boolean;
  minHeight?: number;
  maxHeight?: number;
  inputStyle?: StyleProp<ViewStyle>;
  /** Character limit: shows a {@link CharCounter} from 80% (W9). */
  limit?: number;
  /**
   * Upload an image and resolve its public URL (W29). When set, the toolbar
   * gets an Image button that inserts `![](url)` at the caret, with an
   * "Uploading…" placeholder in the meantime.
   */
  onUploadImage?: (file: JanusFile) => Promise<string>;
  /**
   * Called when an image pick/upload fails (host shows the error). For a
   * failed UPLOAD, `retry` re-sends the same picked file (no re-pick).
   */
  onUploadError?: (e: unknown, retry?: () => void) => void;
  /**
   * The adapter that OWNS what's being written (W2) — enables @user /
   * !community (Lemmy) and u/ / r/ (Reddit) autocomplete (W30): a suggestion
   * strip above the toolbar, searched on this adapter. Omit to disable.
   */
  mentionAdapter?: SourceAdapter | null;
  /**
   * Controlled preview (W27). Pass both to drive Write/Preview from a host
   * control (the comment composer's SegmentedControl); the toolbar then hides
   * its own preview toggle. Omit both for the toolbar toggle.
   */
  previewing?: boolean;
  onPreviewingChange?: (previewing: boolean) => void;
  onFocus?: () => void;
  onBlur?: () => void;
  testID?: string;
}

/** An http(s) URL on the clipboard, without tripping iOS's paste banner when there isn't one. */
async function clipboardUrl(): Promise<string | undefined> {
  try {
    if (Platform.OS === "ios") {
      if (!(await Clipboard.hasUrlAsync())) return undefined;
      const u = (await Clipboard.getUrlAsync())?.trim();
      return u && isHttpUrl(u) ? u : undefined;
    }
    const s = (await Clipboard.getStringAsync())?.trim();
    return s && isHttpUrl(s) && !/\s/.test(s) ? s : undefined;
  } catch {
    return undefined;
  }
}

let uploadSeq = 0;

/**
 * The text minus any in-flight upload placeholders (`![Uploading image 3…]()`
 * plus its trailing space) — what's safe to persist as a draft.
 */
export function stripUploadPlaceholders(text: string): string {
  return text.replace(/!\[Uploading image \d+…\]\(\) ?/g, "");
}

/**
 * The editor as parts, for hosts that need to place the toolbar themselves
 * (ComposeScreen pins it above the keyboard, outside its ScrollView — W12).
 * {@link MarkdownInput} is the all-in-one wrapper.
 *
 * Returns `{ input, toolbar, overlays, handle, previewing }`: render `input`
 * where the text goes, `toolbar` where the bar goes, and `overlays` anywhere
 * (the emoji sheet). `toolbar` is `assist` (the mention strip / alt-text chip,
 * or null) stacked on `formatBar`; a compact host (the DM composer) can place
 * them separately, e.g. keep `assist` visible while the format bar is
 * collapsed.
 */
export function useMarkdownEditor(opts: MarkdownEditorOptions) {
  const {
    value,
    onChangeValue,
    placeholder,
    accessibilityLabel = "Markdown text",
    source,
    customEmojis,
    popularEmoji = [],
    emojiInstance,
    autoFocus,
    editable = true,
    minHeight = 120,
    maxHeight = 240,
    inputStyle,
    limit,
    onUploadImage,
    onUploadError,
    onFocus,
    onBlur,
    testID,
  } = opts;
  const t = useTheme();
  const controlled = opts.previewing !== undefined;
  const [ownPreview, setOwnPreview] = useState(false);
  const previewing = controlled ? !!opts.previewing : ownPreview;
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [uploading, setUploading] = useState(0);
  const [pendingSel, setPendingSel] = useState<Selection | undefined>(
    undefined,
  );
  const selRef = useRef<Selection>({ start: value.length, end: value.length });
  // The caret as state too: the mention strip and the alt-text chip follow it.
  const [sel, setSel] = useState<Selection>(selRef.current);
  const [focused, setFocused] = useState(false);
  /** The image just uploaded inline — offer "Add alt text" for it (W14). */
  const [altPrompt, setAltPrompt] = useState<ImageRef | null>(null);
  /** The image whose alt text the sheet is editing. */
  const [altFor, setAltFor] = useState<ImageRef | null>(null);
  const inputRef = useRef<TextInput>(null);
  // Latest value, for async edits (image upload) that land after more typing.
  const valueRef = useRef(value);
  valueRef.current = value;
  const hasEmoji = !!customEmojis && customEmojis.length > 0;

  const focusSoon = () =>
    requestAnimationFrame(() => inputRef.current?.focus());

  const apply = (result: EditResult) => {
    valueRef.current = result.text;
    onChangeValue(result.text);
    selRef.current = result.selection;
    setSel(result.selection);
    setPendingSel(result.selection);
    focusSoon();
  };

  const format = (action: FormatAction) => {
    if (previewing) return; // W25: never edit text you can't see
    if (action === "link") {
      // W28: use a URL from the clipboard instead of a literal "url".
      void clipboardUrl().then((url) =>
        apply(
          applyFormat("link", valueRef.current, selRef.current, {
            source,
            url,
          }),
        ),
      );
      return;
    }
    apply(applyFormat(action, valueRef.current, selRef.current, { source }));
  };

  const insertText = (text: string) => {
    const v = valueRef.current;
    const sel = selRef.current;
    const next = v.slice(0, sel.start) + text + v.slice(sel.end);
    const pos = sel.start + text.length;
    apply({ text: next, selection: { start: pos, end: pos } });
  };

  const insertEmoji = (e: CustomEmoji) => {
    const v = valueRef.current;
    const sel = selRef.current;
    const needsSpace = sel.start > 0 && !/\s$/.test(v.slice(0, sel.start));
    insertText(`${needsSpace ? " " : ""}${e.markdown} `);
  };

  const setPreviewing = (next: boolean) => {
    if (next) inputRef.current?.blur();
    else {
      // W27: back in Write, put the caret where it was.
      setPendingSel(selRef.current);
      focusSoon();
    }
    if (controlled) opts.onPreviewingChange?.(next);
    else setOwnPreview(next);
  };

  const pickImage = async () => {
    if (!onUploadImage || previewing) return;
    try {
      const pick = await pickLibraryImage();
      if (pick.kind === "denied") {
        onUploadError?.(
          new Error("Photo library access is needed to attach an image."),
        );
        return;
      }
      if (pick.kind !== "picked") return;
      await uploadFile(pick.file);
    } catch (e) {
      onUploadError?.(e);
    }
  };

  // The upload placeholder at `at` (oldLen chars) became newLen chars: keep
  // the caret where the user left it instead of mid-URL (QA: it landed
  // inside "…/1200/900" after an upload).
  const keepCaretAcross = (at: number, oldLen: number, newLen: number) => {
    const move = (p: number) =>
      p >= at + oldLen ? p + newLen - oldLen : p > at ? at + newLen : p;
    const cur = selRef.current;
    const next = { start: move(cur.start), end: move(cur.end) };
    if (next.start === cur.start && next.end === cur.end) return;
    selRef.current = next;
    setSel(next);
    setPendingSel(next);
  };

  // Upload one picked file at the caret; on failure the host gets a retry
  // that re-sends the same file.
  const uploadFile = async (file: JanusFile): Promise<void> => {
    if (!onUploadImage) return;
    const token = `![Uploading image ${++uploadSeq}…]()`;
    insertText(`${token} `);
    setUploading((n) => n + 1);
    try {
      const url = await onUploadImage(file);
      const v = valueRef.current;
      if (v.includes(token)) {
        const image = `![](${url})`;
        const next = v.replace(token, image);
        valueRef.current = next;
        onChangeValue(next);
        keepCaretAcross(v.indexOf(token), token.length, image.length);
        setAltPrompt({ start: v.indexOf(token), end: 0, alt: "", url });
        // The placeholder just turned into a link — say so (A2).
        announce("Image uploaded. Add alt text is available below the field.");
      }
    } catch (e) {
      const v = valueRef.current;
      const at = v.indexOf(token);
      const removed = v.includes(`${token} `) ? `${token} ` : token;
      const next = v.replace(removed, "");
      valueRef.current = next;
      onChangeValue(next);
      if (at >= 0) keepCaretAcross(at, removed.length, 0);
      onUploadError?.(e, () => void uploadFile(file));
    } finally {
      setUploading((n) => n - 1);
    }
  };

  const handle: MarkdownInputHandle = {
    focus: () => inputRef.current?.focus(),
    blur: () => inputRef.current?.blur(),
    insertText,
    insertQuote: (markdown) =>
      apply(quoteInto(valueRef.current, selRef.current, markdown)),
  };

  const onChangeText = (next: string) => {
    // W28: a URL pasted over selected text becomes [text](url).
    const linked = linkifyPaste(valueRef.current, next, selRef.current);
    if (linked) {
      apply(linked);
      return;
    }
    valueRef.current = next;
    onChangeValue(next);
  };

  const input = previewing ? (
    <View
      style={[styles.preview, { minHeight }]}
      accessibilityLabel={`${accessibilityLabel} preview`}
      testID={testID ? `${testID}-preview` : undefined}
    >
      {value.trim() ? (
        <ScrollView style={{ maxHeight }}>
          <Markdown source={value} />
        </ScrollView>
      ) : (
        <JText tone="tertiary">Nothing to preview yet.</JText>
      )}
    </View>
  ) : (
    <TextInput
      ref={inputRef}
      value={value}
      onChangeText={onChangeText}
      onSelectionChange={(e) => {
        selRef.current = e.nativeEvent.selection;
        setSel(e.nativeEvent.selection);
        if (pendingSel) setPendingSel(undefined);
      }}
      selection={pendingSel}
      multiline
      autoFocus={autoFocus}
      placeholder={placeholder}
      placeholderTextColor={t.colors.textTertiary}
      onFocus={() => {
        setFocused(true);
        onFocus?.();
      }}
      onBlur={() => {
        setFocused(false);
        onBlur?.();
      }}
      style={[
        t.type.body,
        styles.input,
        { color: t.colors.text, minHeight, maxHeight },
        inputStyle,
      ]}
      accessibilityLabel={accessibilityLabel}
      editable={editable}
      testID={testID}
    />
  );

  // --- W30 mention autocomplete ----------------------------------------------
  const mentions = useMentionAutocomplete({
    adapter: opts.mentionAdapter,
    text: value,
    selection: sel,
    enabled: !!opts.mentionAdapter && focused && !previewing && editable,
  });

  // --- W14 alt text for inline images -----------------------------------------
  // The just-uploaded image (until it's described, dismissed, or deleted), else
  // the image the caret is in.
  const promptImage =
    altPrompt && value.includes(`](${altPrompt.url})`) ? altPrompt : null;
  const caretImage = focused && !previewing ? imageAt(value, sel) : null;
  const altTarget = promptImage ?? caretImage;
  const openAlt = (img: ImageRef) => {
    const live =
      imageAt(valueRef.current, { start: img.start, end: img.start }) ?? img;
    setAltPrompt(null);
    setAltFor(live.url === img.url ? live : img);
  };
  const saveAlt = (alt: string) => {
    if (!altFor) return;
    const r = setImageAlt(valueRef.current, altFor, alt);
    if (r) apply(r);
  };

  const assist = mentions.visible ? (
    <MentionSuggestions
      items={mentions.items}
      loading={mentions.loading}
      onSelect={(item) => {
        const r = mentions.select(item);
        if (r) {
          apply(r);
          // The tapped suggestion disappears: put VoiceOver back in the
          // field it was typing in (A3).
          focusOn(inputRef, 150);
        }
      }}
    />
  ) : altTarget && !previewing ? (
    <View
      style={[styles.altRow, { borderTopColor: t.colors.border }]}
      testID="alt-text-chip"
    >
      <JText
        variant="meta"
        tone="secondary"
        numberOfLines={1}
        style={styles.flex}
      >
        {altTarget === promptImage
          ? "Image added"
          : altTarget.alt
            ? `Alt: ${altTarget.alt}`
            : "Image has no alt text"}
      </JText>
      <Button
        title={altTarget.alt ? "Edit alt text" : "Add alt text"}
        variant="ghost"
        size="sm"
        onPress={() => openAlt(altTarget)}
        testID="alt-text-open"
      />
      {altTarget === promptImage ? (
        <IconButton
          icon="close"
          label="Dismiss alt text prompt"
          size="sm"
          tone="tertiary"
          onPress={() => setAltPrompt(null)}
        />
      ) : null}
    </View>
  ) : null;

  const toolbarBar = (
    <MarkdownToolbar
      onFormat={format}
      onEmoji={hasEmoji ? () => setEmojiOpen(true) : undefined}
      onImage={onUploadImage ? () => void pickImage() : undefined}
      imageBusy={uploading > 0}
      onTogglePreview={
        controlled ? undefined : () => setPreviewing(!previewing)
      }
      previewing={previewing}
      trailing={
        limit ? (
          <CharCounter
            length={value.length}
            limit={limit}
            style={styles.counter}
          />
        ) : null
      }
    />
  );
  const toolbar = (
    <>
      {assist}
      {toolbarBar}
    </>
  );

  const emojiSheet =
    hasEmoji && customEmojis ? (
      <EmojiPickerSheet
        visible={emojiOpen}
        emojis={customEmojis}
        popular={popularEmoji}
        instance={emojiInstance}
        onSelect={insertEmoji}
        onClose={() => {
          setEmojiOpen(false);
          focusSoon();
        }}
      />
    ) : null;
  const overlays = (
    <>
      {emojiSheet}
      <AltTextSheet
        visible={altFor !== null}
        imageUri={altFor?.url}
        initial={altFor?.alt ?? ""}
        onSave={saveAlt}
        onClose={() => {
          setAltFor(null);
          focusSoon();
        }}
      />
    </>
  );

  return {
    input,
    toolbar,
    assist,
    formatBar: toolbarBar,
    overlays,
    handle,
    previewing,
    setPreviewing,
    uploading: uploading > 0,
  };
}

/**
 * Reusable rich markdown editor: a multiline input with a formatting toolbar
 * (bold/italic/link/quote/spoiler/list + More), custom-emoji insertion, an
 * optional image button, a character counter near the limit, and preview.
 * The toolbar renders directly beneath the input; the host container lifts it
 * above the keyboard (InputAccessoryView is unsupported for multiline inputs).
 * Shared by the comment composer, DMs, and the post body so every place you
 * write markdown behaves identically. Controlled via `value`/`onChangeValue`;
 * pass `ref` for the {@link MarkdownInputHandle}.
 */
export function MarkdownInput({
  ref,
  ...opts
}: MarkdownEditorOptions & { ref?: React.Ref<MarkdownInputHandle> }) {
  const editor = useMarkdownEditor(opts);
  useImperativeHandle(ref, () => editor.handle);
  return (
    <>
      {editor.input}
      {editor.toolbar}
      {editor.overlays}
    </>
  );
}

const styles = StyleSheet.create({
  input: { textAlignVertical: "top", paddingTop: 4, paddingBottom: 12 },
  preview: { paddingVertical: 6 },
  counter: { marginRight: 6 },
  flex: { flex: 1 },
  altRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 12,
    paddingRight: 4,
    minHeight: 44,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
