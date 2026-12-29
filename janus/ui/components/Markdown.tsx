/**
 * The markdown renderer for both networks' posts, comments and messages.
 * janus/ui/markdownParser.ts reads the text (one parser for both dialects),
 * this file draws it: paragraphs, headings, nested quotes and lists, code,
 * tables, spoilers, links and pictures. The spoken and copied forms live in
 * janus/ui/markdownText.ts; both are re-exported here for their callers.
 */
import React, { useMemo, useState } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { Image as ExpoImage } from "expo-image";
import { Ionicons } from "@expo/vector-icons";
import { radius, useTheme, withAlpha, type Theme } from "../theme";
import { openLink, isHttpUrl } from "../links";
import { openImageViewer } from "../imageViewer";
import { playHaptic } from "../haptics";
import { useReduceMotion } from "../motion";
import type { PackImageTarget } from "../../app/packer";
import {
  blocksOf,
  parseBlocks,
  tokenizeInline,
  tokensOf,
  type Block,
  type InlineToken,
} from "../markdownParser";
import {
  flattenForPreview,
  tableA11yHeader,
  tableA11yRow,
} from "../markdownText";
import { Icon } from "./Icon";
import { showLinkMenu } from "./LinkMenu";
import { inlineCopy, MarkdownImage, type Obscured } from "./MarkdownImage";

export { parseBlocks, tokenizeInline } from "../markdownParser";
export {
  flattenForPreview,
  linkSpokenName,
  markdownLinks,
  markdownSpoilers,
  markdownToCopyText,
  markdownToPlainText,
  tableA11yHeader,
  tableA11yRow,
} from "../markdownText";
export { LinkMenuHost, showLinkMenu } from "./LinkMenu";

/** Heading sizes relative to the (font-scaled) body size, so they track Dynamic Type. */
const HEADING_SCALE: Record<number, number> = { 1: 1.33, 2: 1.2, 3: 1.07 };

/** A bare URL longer than this is cut: three lines of query say nothing. */
const MAX_URL_CHARS = 60;

/** A link's own words, or its URL when that's all it has, cut if it's long. */
export function displayUrl(url: string): string {
  if (url.length <= MAX_URL_CHARS || !/^(?:https?:\/\/|www\.)\S+$/i.test(url))
    return url;
  const bare = url.replace(/^https?:\/\/(?:www\.)?/i, "");
  return bare.length <= MAX_URL_CHARS
    ? bare
    : `${bare.slice(0, MAX_URL_CHARS - 1)}…`;
}

function renderTokens(
  tokens: InlineToken[],
  t: Theme,
  color: string,
): React.ReactNode[] {
  return tokens.map((tok, idx) => renderToken(tok, idx, t, color));
}

/** What a token wraps: its nested tokens, or just its text. */
function inside(
  tok: InlineToken & { children?: InlineToken[] },
  t: Theme,
  color: string,
): React.ReactNode {
  return tok.children ? renderTokens(tok.children, t, color) : tok.content;
}

function renderToken(
  tok: InlineToken,
  idx: number,
  t: Theme,
  color: string,
): React.ReactNode {
  switch (tok.type) {
    case "bold":
      return (
        <Text key={idx} style={{ fontWeight: "700", color }}>
          {inside(tok, t, color)}
        </Text>
      );
    case "italic":
      return (
        <Text key={idx} style={{ fontStyle: "italic", color }}>
          {inside(tok, t, color)}
        </Text>
      );
    case "strike":
      return (
        <Text key={idx} style={{ textDecorationLine: "line-through", color }}>
          {inside(tok, t, color)}
        </Text>
      );
    case "superscript":
      // RN Text has no real vertical-align; approximate a footnote with a
      // smaller glyph (Reddit superscript is mostly tiny disclaimers anyway).
      return (
        <Text
          key={idx}
          style={{ fontSize: Math.round(t.type.small.fontSize * 0.85), color }}
        >
          {inside(tok, t, color)}
        </Text>
      );
    case "spoiler":
      return <SpoilerText key={idx} tok={tok} color={color} t={t} />;
    case "code":
      return (
        <Text
          key={idx}
          style={{
            fontFamily: CODE_FONT,
            fontSize: t.type.meta.fontSize,
            color: t.colors.accentText,
          }}
        >
          {tok.content}
        </Text>
      );
    case "link":
      return (
        <Text
          key={idx}
          accessibilityRole="link"
          accessibilityHint="Long-press for link options"
          style={{
            color: t.colors.accentText,
            textDecorationLine: "underline",
          }}
          onPress={() => void openLink(tok.url)}
          onLongPress={() => showLinkMenu(tok.url)}
        >
          {tok.children
            ? renderTokens(tok.children, t, t.colors.accentText)
            : displayUrl(tok.content)}
        </Text>
      );
    case "image":
      return <ImageChip key={idx} tok={tok} t={t} />;
    case "emoji":
      return <InlineEmoji key={idx} tok={tok} t={t} />;
    default:
      return (
        <Text key={idx} style={{ color }}>
          {tok.content}
        </Text>
      );
  }
}

function Inline({ text, t, color }: { text: string; t: Theme; color: string }) {
  return <>{renderTokens(tokensOf(text), t, color)}</>;
}

/** Custom emoji and Reddit emotes: text-sized, or larger when on their own. */
function InlineEmoji({
  tok,
  t,
  scale = 1.35,
}: {
  tok: Extract<InlineToken, { type: "emoji" }>;
  t: Theme;
  scale?: number;
}) {
  // An image in a line of text doesn't follow Dynamic Type by itself.
  const { fontScale } = useWindowDimensions();
  // Reddit's own emotes are looping GIFs.
  const reduceMotion = useReduceMotion();
  const size = Math.round(t.type.body.fontSize * scale * (fontScale || 1));
  return (
    <ExpoImage
      source={{ uri: tok.url }}
      style={{ width: size, height: size }}
      // expo-image is skipped by VoiceOver unless `accessible` (A36).
      accessible
      accessibilityRole="image"
      accessibilityLabel={`${tok.content.replace(/_/g, " ")} emoji`}
      contentFit="contain"
      autoplay={!reduceMotion}
      cachePolicy="memory-disk"
    />
  );
}

/**
 * A picture where there's no room to draw one (a table cell, a heading, a
 * clamped preview), or one whose address never resolved.
 */
function ImageChip({
  tok,
  t,
}: {
  tok: Extract<InlineToken, { type: "image" }>;
  t: Theme;
}) {
  const real = isHttpUrl(tok.url);
  const color = real ? t.colors.accentText : t.colors.textTertiary;
  const name = tok.content.trim();
  return (
    <Text
      accessibilityRole={real ? "link" : undefined}
      accessibilityLabel={`Image: ${name || (real ? "open" : "unavailable")}`}
      accessibilityHint={real ? "Long-press for link options" : undefined}
      style={{ color, textDecorationLine: real ? "underline" : "none" }}
      onPress={
        real
          ? () =>
              openImageViewer(
                [tok.url],
                0,
                undefined,
                name ? [name] : undefined,
              )
          : undefined
      }
      onLongPress={real ? () => showLinkMenu(tok.url) : undefined}
    >
      <Ionicons
        name="image-outline"
        size={t.type.body.fontSize}
        color={color}
      />{" "}
      {name || "image"}
    </Text>
  );
}

/** Reddit `>!spoiler!<` — a blacked-out bar that reveals its text on tap. */
function SpoilerText({
  tok,
  color,
  t,
}: {
  tok: InlineToken;
  color: string;
  t: Theme;
}) {
  const [revealed, setRevealed] = useState(false);
  if (revealed)
    // The tint stays, so it's still clear which words were the spoiler.
    return (
      <Text
        style={{
          color,
          backgroundColor: withAlpha(t.colors.textTertiary, 0.18),
        }}
      >
        {inside(tok, t, color)}
      </Text>
    );
  // Unrevealed: the bar is drawn from no-break spaces, NOT the hidden text in
  // a transparent colour — VoiceOver reads a paragraph's whole string, so the
  // real text would be spoken (A8). Roughly the text's width, capped.
  return (
    <Text
      onPress={() => setRevealed(true)}
      accessibilityRole="link"
      accessibilityLabel="Spoiler, double-tap to reveal"
      style={{ color, backgroundColor: t.colors.textTertiary }}
    >
      {spoilerBar(tok.content)}
    </Text>
  );
}

/** The placeholder run drawn for an unrevealed spoiler. */
export function spoilerBar(content: string): string {
  return "\u00a0".repeat(Math.max(3, Math.min(content.length, 40)));
}

/** A GFM pipe table — header row bold, equal-width columns, per-column align. */
function MarkdownTable({
  block,
  t,
  color,
}: {
  block: Extract<Block, { type: "table" }>;
  t: Theme;
  color: string;
}) {
  const cols = block.header.length;
  // Wide tables keep a readable column width and scroll sideways instead of
  // crushing every column into an equal sliver of the screen.
  const wide = cols > 3;
  const cell = (text: string, idx: number, bold: boolean) => (
    <Text
      key={idx}
      style={[
        t.type.small,
        {
          ...(wide ? { width: TABLE_COL_WIDTH } : { flex: 1 }),
          color: bold ? color : t.colors.textSecondary,
          fontWeight: bold ? "700" : "400",
          textAlign: block.align[idx] ?? "left",
          paddingVertical: 5,
          paddingHorizontal: 6,
        },
      ]}
    >
      <Inline text={text} t={t} color={bold ? color : t.colors.textSecondary} />
    </Text>
  );
  const table = (
    <View style={[styles.table, { borderColor: t.colors.border }]}>
      <View
        // VoiceOver reads a table row by row (A36): the header row announces
        // the table's shape, each body row pairs its cells with their headers.
        accessible
        accessibilityLabel={tableA11yHeader(block)}
        style={[
          styles.tableRow,
          {
            backgroundColor: t.colors.bgElevated,
            borderColor: t.colors.border,
          },
        ]}
      >
        {block.header.map((h, j) => cell(h, j, true))}
      </View>
      {block.rows.map((r, ri) => (
        <View
          key={ri}
          accessible
          accessibilityLabel={tableA11yRow(block, ri)}
          style={[
            styles.tableRow,
            {
              borderColor: t.colors.border,
              borderBottomWidth:
                ri === block.rows.length - 1 ? 0 : StyleSheet.hairlineWidth,
            },
          ]}
        >
          {Array.from({ length: cols }).map((_, j) =>
            cell(r[j] ?? "", j, false),
          )}
        </View>
      ))}
    </View>
  );
  if (!wide) return table;
  return (
    <ScrollView {...SIDEWAYS} showsHorizontalScrollIndicator>
      {table}
    </ScrollView>
  );
}

const TABLE_COL_WIDTH = 120;

/**
 * Code and wide tables scroll sideways inside a list. iOS ignores a tap on
 * the status bar while two scroll views on screen would both answer it, so
 * these don't; and one that fits doesn't bounce, which would take the drag
 * from the comment's own swipe.
 */
const SIDEWAYS = {
  horizontal: true,
  scrollsToTop: false,
  alwaysBounceHorizontal: false,
} as const;

/**
 * A paragraph. Pictures get a line of their own between the runs of text
 * around them, and a paragraph of nothing but a few emoji is drawn large.
 */
function BlockText({
  text,
  t,
  color,
  topMargin,
  obscurePictures,
}: {
  text: string;
  topMargin: number;
} & Pick<BlockStyle, "t" | "color" | "obscurePictures">) {
  const tokens = tokensOf(text);
  const emoji = loneEmoji(tokens);
  if (emoji)
    return (
      <View style={[styles.emojiRow, { marginTop: topMargin }]}>
        {emoji.map((tok, idx) => (
          <InlineEmoji key={idx} tok={tok} t={t} scale={2.8} />
        ))}
      </View>
    );
  if (!tokens.some((tok) => pictureOf(tok)))
    return (
      <Text style={[t.type.body, { color, marginTop: topMargin }]}>
        {renderTokens(tokens, t, color)}
      </Text>
    );
  // Interleave text runs and pictures.
  const out: React.ReactNode[] = [];
  let run: InlineToken[] = [];
  const flush = () => {
    const words = trimRun(run);
    run = [];
    if (!words.length) return;
    out.push(
      <Text key={`t${out.length}`} style={[t.type.body, { color }]}>
        {renderTokens(words, t, color)}
      </Text>,
    );
  };
  for (const tok of tokens) {
    const picture = pictureOf(tok);
    if (!picture) {
      run.push(tok);
      continue;
    }
    flush();
    out.push(
      <MarkdownImage
        // By address: the composer's live preview changes it in place.
        key={`${out.length}:${picture.uri}`}
        {...picture}
        obscured={obscurePictures}
      />,
    );
  }
  flush();
  return <View style={{ marginTop: topMargin }}>{out}</View>;
}

/** The picture a token stands for: an image, or a link around just one. */
function pictureOf(
  tok: InlineToken,
): { uri: string; alt: string; href?: string } | null {
  if (tok.type === "image")
    return isHttpUrl(tok.url) ? { uri: tok.url, alt: tok.content } : null;
  if (tok.type !== "link" || tok.children?.length !== 1) return null;
  const inner = pictureOf(tok.children[0]);
  // A thumbnail linked to its own full size just opens the full size.
  return inner && { ...inner, href: tok.url };
}

/**
 * The pictures a text draws, in order, as the pack stores them: the copy that
 * is drawn, and the original when that's a resize of it.
 */
export function picturesIn(source: string): PackImageTarget[] {
  const out: PackImageTarget[] = [];
  const visit = (blocks: Block[]) => {
    for (const b of blocks) {
      if (b.type === "quote" || b.type === "spoiler") visit(b.blocks);
      else if (b.type === "list") b.items.forEach(visit);
      else if (b.type === "paragraph")
        // Not the remembered parse: a pack would push out what's on screen.
        for (const tok of tokenizeInline(b.text)) {
          const picture = pictureOf(tok);
          if (!picture) continue;
          const url = inlineCopy(picture.uri, picture.alt);
          out.push(
            url === picture.uri ? { url } : { url, original: picture.uri },
          );
        }
    }
  };
  visit(parseBlocks(source));
  return out;
}

/** The emoji of a paragraph that is nothing else (and not a wall of them). */
function loneEmoji(
  tokens: InlineToken[],
): Extract<InlineToken, { type: "emoji" }>[] | null {
  const emoji = tokens.filter((tok) => tok.type === "emoji");
  if (!emoji.length || emoji.length > 4) return null;
  return tokens.every((tok) => tok.type === "emoji" || !tok.content.trim())
    ? emoji
    : null;
}

/** A run of text between pictures, without the space that separated them. */
function trimRun(run: InlineToken[]): InlineToken[] {
  const out = [...run];
  const first = out[0];
  if (first?.type === "text")
    out[0] = { type: "text", content: first.content.trimStart() };
  const last = out[out.length - 1];
  if (last?.type === "text")
    out[out.length - 1] = { type: "text", content: last.content.trimEnd() };
  return out.filter((tok) => tok.type !== "text" || tok.content);
}

/** The theme seen by markdown drawn on an accent fill (see `onAccent`). */
function onAccentTheme(t: Theme): Theme {
  const ink = t.colors.onAccent;
  return {
    ...t,
    colors: {
      ...t.colors,
      text: ink,
      textSecondary: ink,
      accent: ink,
      accentText: ink,
      border: withAlpha(ink, 0.4),
    },
  };
}

/** How a level of markdown is drawn; handed down to nested blocks. */
interface BlockStyle {
  t: Theme;
  /** The app's own theme, for panels that keep it on an accent fill. */
  base: Theme;
  color: string;
  /** Bulleted lists around this one, which pick the bullet. */
  bullets?: number;
  /** Why the pictures wait for a tap, when they do. */
  obscurePictures?: Obscured;
}

const BULLETS = ["•", "◦", "▪"];

function Blocks({ blocks, ...style }: { blocks: Block[] } & BlockStyle) {
  return <>{blocks.map((b, i) => renderBlock(b, i, style))}</>;
}

function renderBlock(b: Block, i: number, style: BlockStyle): React.ReactNode {
  const { t, base, color, bullets = 0 } = style;
  switch (b.type) {
    case "heading":
      return (
        <Text
          key={i}
          accessibilityRole="header"
          style={{
            fontWeight: "700",
            color,
            marginTop: i ? t.spacing.md : 0,
            marginBottom: t.spacing.xs,
            fontSize: Math.round(
              t.type.body.fontSize * (HEADING_SCALE[b.level] ?? 1),
            ),
          }}
        >
          <Inline text={b.text} t={t} color={color} />
        </Text>
      );
    case "code":
      return (
        <View
          key={i}
          style={[
            styles.codeBlock,
            {
              backgroundColor: t.colors.bgElevated,
              borderColor: t.colors.border,
              borderRadius: t.radius.sm,
            },
          ]}
        >
          <ScrollView {...SIDEWAYS} showsHorizontalScrollIndicator={false}>
            <Text
              style={{
                fontFamily: CODE_FONT,
                fontSize: t.type.meta.fontSize,
                // Its own bgElevated panel: the base ink, even on accent.
                color: base.colors.textSecondary,
              }}
            >
              {b.text}
            </Text>
          </ScrollView>
        </View>
      );
    case "quote":
      return (
        <View
          key={i}
          style={[styles.quote, { borderLeftColor: t.colors.accent }]}
        >
          <Blocks {...style} blocks={b.blocks} color={t.colors.textSecondary} />
        </View>
      );
    case "table":
      return <MarkdownTable key={i} block={b} t={t} color={color} />;
    case "hr":
      return (
        <View
          key={i}
          style={[styles.hr, { backgroundColor: t.colors.border }]}
        />
      );
    case "list": {
      const first = b.start ?? 1;
      // Room for the widest number, so the text of every item lines up.
      const digits = String(first + b.items.length - 1).length;
      const markerWidth = Math.max(
        22,
        Math.ceil(t.type.body.fontSize * (0.62 * digits + 0.6)),
      );
      return (
        <View key={i} style={{ marginVertical: t.spacing.xs }}>
          {b.items.map((item, j) => (
            <View key={j} style={styles.listRow}>
              <Text
                style={[
                  t.type.body,
                  { color: t.colors.textSecondary, minWidth: markerWidth },
                ]}
              >
                {b.ordered
                  ? `${first + j}.`
                  : BULLETS[Math.min(bullets, BULLETS.length - 1)]}
              </Text>
              <View style={styles.listItem}>
                <Blocks
                  {...style}
                  blocks={item}
                  bullets={b.ordered ? bullets : bullets + 1}
                />
              </View>
            </View>
          ))}
        </View>
      );
    }
    case "spoiler":
      return <SpoilerBlock key={i} block={b} style={style} />;
    default:
      return (
        <BlockText
          key={i}
          text={b.text}
          t={t}
          color={color}
          topMargin={i ? t.spacing.sm : 0}
          obscurePictures={style.obscurePictures}
        />
      );
  }
}

/** Lemmy's `::: spoiler Title`: the title, and the rest once you ask for it. */
function SpoilerBlock({
  block,
  style,
}: {
  block: Extract<Block, { type: "spoiler" }>;
  style: BlockStyle;
}) {
  const [open, setOpen] = useState(false);
  const { t, base } = style;
  // Its own panel, like code: the app's ink, even on an accent bubble.
  const c = base.colors;
  return (
    <View
      style={[
        styles.spoiler,
        {
          backgroundColor: c.bgElevated,
          borderColor: c.border,
          borderRadius: t.radius.sm,
        },
      ]}
    >
      <Pressable
        onPress={() => {
          playHaptic("selection");
          setOpen((o) => !o);
        }}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={block.title ? `Spoiler: ${block.title}` : "Spoiler"}
        accessibilityHint={open ? "Hides it again" : "Shows what's hidden"}
        style={[styles.spoilerHeader, { minHeight: t.hit }]}
      >
        <Icon
          name={open ? "chevron-down" : "chevron-forward"}
          size={t.iconSize.sm}
          color={c.textTertiary}
        />
        <Text style={[t.type.label, styles.spoilerTitle, { color: c.text }]}>
          {block.title || "Spoiler"}
        </Text>
      </Pressable>
      {open ? (
        <View style={styles.spoilerBody}>
          <Blocks {...style} t={base} blocks={block.blocks} color={c.text} />
        </View>
      ) : null}
    </View>
  );
}

/**
 * Memoized, and the parse behind it is remembered (markdownParser.ts): a
 * comment row re-rendering for an unrelated reason (a vote, a search
 * keystroke) never re-parses its body. Callers inside recycled list cells
 * should pass `key={comment.id}` so per-instance state (a revealed spoiler,
 * a hidden image) can't leak into the next comment the cell shows.
 */
export const Markdown = React.memo(function Markdown({
  source,
  color,
  numberOfLines,
  onAccent = false,
  obscurePictures,
}: {
  source: string;
  color?: string;
  numberOfLines?: number;
  /**
   * Rendered ON an accent fill (your own DM bubble): links, inline code,
   * quote bars and secondary text all take the `onAccent` ink — accent-
   * coloured code or links on an accent fill are unreadable.
   */
  onAccent?: boolean;
  /**
   * The post is marked NSFW or a spoiler and the reader has such media
   * blurred: each picture in the text is covered until tapped.
   */
  obscurePictures?: Obscured;
}) {
  const base = useTheme();
  const t = useMemo(
    () => (onAccent ? onAccentTheme(base) : base),
    [base, onAccent],
  );
  const textColor = color ?? t.colors.text;
  if (!source?.trim()) return null;

  // Collapsed preview: one paragraph, clamped.
  if (numberOfLines) {
    return (
      <Text
        numberOfLines={numberOfLines}
        style={[t.type.body, { color: textColor }]}
      >
        <Inline text={flattenForPreview(source)} t={t} color={textColor} />
      </Text>
    );
  }

  return (
    <View>
      <Blocks
        blocks={blocksOf(source)}
        t={t}
        base={base}
        color={textColor}
        obscurePictures={obscurePictures}
      />
    </View>
  );
});

/** iOS ships it. (The "SpaceMono" named here before was never bundled, so code drew in the body font.) */
const CODE_FONT = "Menlo";

const styles = StyleSheet.create({
  emojiRow: { flexDirection: "row", flexWrap: "wrap", gap: 4 },
  codeBlock: {
    padding: 10,
    borderWidth: StyleSheet.hairlineWidth,
    marginVertical: 6,
  },
  quote: { borderLeftWidth: 3, paddingLeft: 10, marginVertical: 6 },
  hr: { height: StyleSheet.hairlineWidth, marginVertical: 12 },
  table: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.sm,
    marginVertical: 6,
    overflow: "hidden",
  },
  tableRow: {
    flexDirection: "row",
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  listRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    marginVertical: 2,
  },
  listItem: { flex: 1 },
  spoiler: { borderWidth: StyleSheet.hairlineWidth, marginVertical: 6 },
  spoilerHeader: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  spoilerTitle: { flex: 1, marginLeft: 6 },
  spoilerBody: { paddingHorizontal: 12, paddingBottom: 12 },
});
