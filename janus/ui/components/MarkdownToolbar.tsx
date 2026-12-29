import React, { useState } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { MaterialCommunityIcons, Ionicons } from "@expo/vector-icons";
import { useTheme, withAlpha } from "../theme";
import { ActionSheet, type ActionItem } from "./ActionSheet";
import type { FormatAction } from "../markdownEditor";
import type { SourceKind } from "../../core/ids";

type McIcon = keyof typeof MaterialCommunityIcons.glyphMap;

interface ToolDef {
  action: FormatAction;
  icon: McIcon;
  label: string;
}

/** Ordered by how often they're used (W25); the rest live under "More". */
const PRIMARY: ToolDef[] = [
  { action: "bold", icon: "format-bold", label: "Bold" },
  { action: "italic", icon: "format-italic", label: "Italic" },
  { action: "link", icon: "link-variant", label: "Link" },
  { action: "quote", icon: "format-quote-close", label: "Quote" },
  { action: "spoiler", icon: "eye-off-outline", label: "Spoiler" },
  { action: "bullet", icon: "format-list-bulleted", label: "Bulleted list" },
];

const MORE: {
  action: FormatAction;
  icon: ActionItem["icon"];
  label: string;
}[] = [
  { action: "strikethrough", icon: "remove-outline", label: "Strikethrough" },
  { action: "numbered", icon: "list-outline", label: "Numbered list" },
  { action: "heading", icon: "text-outline", label: "Heading" },
  { action: "code", icon: "code-outline", label: "Inline code" },
  { action: "codeblock", icon: "code-slash-outline", label: "Code block" },
];

/**
 * What Hacker News can show, once sources/hn/text.ts has put it in the
 * site's own marks. Bold comes out as italics there, so it isn't offered.
 */
const HN_TOOLS: readonly FormatAction[] = [
  "italic",
  "link",
  "quote",
  "bullet",
  "numbered",
  "codeblock",
];

const BTN = 44;
/** The bar's minimum height — a layout estimate before it's measured. */
export const MARKDOWN_TOOLBAR_MIN_HEIGHT = BTN + 4;

/**
 * The markdown editor's formatting bar (W25): Bold, Italic, Link, Quote,
 * Spoiler, Bulleted list, then "More formatting" (an ActionSheet with the
 * rest). Trailing: emoji (when the instance has custom emoji), image (when the
 * host can upload), and the preview toggle (unless the host shows its own
 * Write/Preview control). Every button is a 44pt target. While previewing, the
 * format/emoji/image buttons are disabled — they'd edit text you can't see.
 *
 * API:
 *   <MarkdownToolbar
 *     onFormat(action)            // a format button (or a "More" item) tapped
 *     onEmoji?                    // show the custom-emoji button
 *     onImage?                    // show the insert-image button (W29)
 *     imageBusy?                  // an upload is in flight (button shows busy)
 *     onTogglePreview?            // show the preview toggle
 *     previewing                  // preview mode → format buttons disabled
 *     trailing?: ReactNode        // e.g. a CharCounter, right-aligned
 *   />
 */
export function MarkdownToolbar({
  onFormat,
  onEmoji,
  onImage,
  imageBusy,
  onTogglePreview,
  previewing,
  trailing,
  source,
}: {
  onFormat: (action: FormatAction) => void;
  /** Shown only when the instance has custom emoji (e.g. hexbear). */
  onEmoji?: () => void;
  onImage?: () => void;
  imageBusy?: boolean;
  onTogglePreview?: () => void;
  previewing: boolean;
  trailing?: React.ReactNode;
  /** Where it's going: Hacker News is offered only what it can show. */
  source?: SourceKind;
}) {
  const t = useTheme();
  const [moreOpen, setMoreOpen] = useState(false);
  const [overflow, setOverflow] = useState({ content: 0, viewport: 0, x: 0 });
  const works = (tool: { action: FormatAction }) =>
    source !== "hn" || HN_TOOLS.includes(tool.action);
  const showFade =
    overflow.content > overflow.viewport + 2 &&
    overflow.x + overflow.viewport < overflow.content - 2;

  const btn = (
    key: string,
    icon: React.ReactNode,
    label: string,
    onPress: () => void,
    opts: { active?: boolean; disabled?: boolean; busy?: boolean } = {},
  ) => (
    <Pressable
      key={key}
      onPress={onPress}
      disabled={opts.disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{
        selected: !!opts.active,
        disabled: !!opts.disabled,
        busy: !!opts.busy,
      }}
      style={({ pressed }) => [
        styles.btn,
        {
          backgroundColor: opts.active
            ? t.colors.accentActive
            : pressed
              ? t.colors.cardPressed
              : "transparent",
          borderRadius: t.radius.sm,
          opacity: opts.disabled ? 0.35 : 1,
        },
      ]}
    >
      {icon}
    </Pressable>
  );
  const mc = (name: McIcon, active = false) => (
    <MaterialCommunityIcons
      name={name}
      size={t.iconSize.md}
      color={active ? t.colors.onAccent : t.colors.text}
    />
  );

  const fadeSteps = [0.0, 0.45, 0.8];

  return (
    <View
      style={[
        styles.bar,
        {
          backgroundColor: t.colors.bgElevated,
          borderTopColor: t.colors.border,
        },
      ]}
    >
      <View style={styles.flex}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="always"
          contentContainerStyle={styles.scroll}
          onLayout={(e) => {
            const viewport = e.nativeEvent.layout.width;
            setOverflow((o) => ({ ...o, viewport }));
          }}
          onContentSizeChange={(content) =>
            setOverflow((o) => ({ ...o, content }))
          }
          onScroll={(e) => {
            const x = e.nativeEvent.contentOffset.x;
            setOverflow((o) => (Math.abs(o.x - x) > 4 ? { ...o, x } : o));
          }}
          scrollEventThrottle={64}
        >
          {PRIMARY.filter(works).map((a) =>
            btn(a.action, mc(a.icon), a.label, () => onFormat(a.action), {
              disabled: previewing,
            }),
          )}
          {btn(
            "more",
            mc("dots-horizontal"),
            "More formatting",
            () => setMoreOpen(true),
            { disabled: previewing },
          )}
        </ScrollView>
        {/* Trailing-edge fade: hints the row scrolls (no gradient lib, so a
            few stepped strips of the bar colour). */}
        {showFade ? (
          <View pointerEvents="none" style={styles.fade}>
            {fadeSteps.map((a) => (
              <View
                key={a}
                style={[
                  styles.fadeStep,
                  { backgroundColor: withAlpha(t.colors.bgElevated, a) },
                ]}
              />
            ))}
          </View>
        ) : null}
      </View>

      <View style={[styles.trailing, { borderLeftColor: t.colors.border }]}>
        {trailing}
        {onImage
          ? btn(
              "image",
              mc("image-outline"),
              imageBusy ? "Uploading image" : "Insert image",
              onImage,
              { disabled: previewing || imageBusy, busy: imageBusy },
            )
          : null}
        {onEmoji
          ? btn(
              "emoji",
              mc("emoticon-happy-outline"),
              "Insert emoji",
              onEmoji,
              { disabled: previewing },
            )
          : null}
        {onTogglePreview
          ? btn(
              "preview",
              <Ionicons
                name={previewing ? "create-outline" : "eye-outline"}
                size={t.iconSize.md}
                color={previewing ? t.colors.onAccent : t.colors.text}
              />,
              previewing ? "Edit" : "Preview",
              onTogglePreview,
              { active: previewing },
            )
          : null}
      </View>

      <ActionSheet
        visible={moreOpen}
        title="Formatting"
        items={MORE.filter(works).map((m) => ({
          label: m.label,
          icon: m.icon,
          onPress: () => onFormat(m.action),
        }))}
        onClose={() => setMoreOpen(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 2,
    minHeight: MARKDOWN_TOOLBAR_MIN_HEIGHT,
  },
  flex: { flex: 1 },
  scroll: { alignItems: "center", paddingHorizontal: 2 },
  fade: {
    position: "absolute",
    right: 0,
    top: 0,
    bottom: 0,
    flexDirection: "row",
  },
  fadeStep: { width: 8 },
  trailing: {
    flexDirection: "row",
    alignItems: "center",
    borderLeftWidth: StyleSheet.hairlineWidth,
    paddingLeft: 2,
    marginLeft: 2,
  },
  btn: {
    width: BTN,
    height: BTN,
    alignItems: "center",
    justifyContent: "center",
  },
});
