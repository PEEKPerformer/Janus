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
import { isHttpUrl } from "../links";
import {
  applyFormat,
  insertQuote as quoteInto,
  linkifyPaste,
  type EditResult,
  type FormatAction,
  type Selection,
} from "../markdownEditor";
import type { CustomEmoji } from "../../core/model";
import type { JanusFile } from "../../core/adapter";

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
  source?: "reddit" | "lemmy";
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
  /** Called when an image pick/upload fails (host shows the error). */
  onUploadError?: (e: unknown) => void;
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
 * The editor as parts, for hosts that need to place the toolbar themselves
 * (ComposeScreen pins it above the keyboard, outside its ScrollView — W12).
 * {@link MarkdownInput} is the all-in-one wrapper.
 *
 * Returns `{ input, toolbar, overlays, handle, previewing }`: render `input`
 * where the text goes, `toolbar` where the bar goes, and `overlays` anywhere
 * (the emoji sheet).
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
      const ImagePicker = await import("expo-image-picker");
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        onUploadError?.(
          new Error("Photo library access is needed to attach an image."),
        );
        return;
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"],
        quality: 0.8,
      });
      const asset = result.canceled ? undefined : result.assets?.[0];
      if (!asset) return;
      const token = `![Uploading image ${++uploadSeq}…]()`;
      insertText(`${token} `);
      setUploading((n) => n + 1);
      try {
        const url = await onUploadImage({
          uri: asset.uri,
          name: asset.fileName ?? "image.jpg",
          mimeType: asset.mimeType ?? "image/jpeg",
        });
        const v = valueRef.current;
        if (v.includes(token)) {
          const next = v.replace(token, `![](${url})`);
          valueRef.current = next;
          onChangeValue(next);
        }
      } catch (e) {
        const v = valueRef.current;
        const next = v.replace(`${token} `, "").replace(token, "");
        valueRef.current = next;
        onChangeValue(next);
        onUploadError?.(e);
      } finally {
        setUploading((n) => n - 1);
      }
    } catch (e) {
      onUploadError?.(e);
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
        if (pendingSel) setPendingSel(undefined);
      }}
      selection={pendingSel}
      multiline
      autoFocus={autoFocus}
      placeholder={placeholder}
      placeholderTextColor={t.colors.textTertiary}
      onFocus={onFocus}
      onBlur={onBlur}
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

  const toolbar = (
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

  const overlays =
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

  return {
    input,
    toolbar,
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
});
