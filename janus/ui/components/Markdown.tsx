/**
 * A small, dependency-free markdown renderer. Both sources feed it markdown
 * (Reddit selftext + Lemmy content are both markdown), so one renderer serves
 * the whole app. Handles paragraphs, headings, blockquotes, bullet/numbered
 * lists, fenced code, GFM pipe tables, and inline bold/italic/strikethrough/
 * code/links/images, Reddit `>!spoilers!<` and `^superscript`. Parser
 * functions are exported for unit testing.
 */
import React, { useEffect, useMemo, useState } from "react";
import {
  ActionSheetIOS,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Image as ExpoImage } from "expo-image";
import { Ionicons } from "@expo/vector-icons";
import * as Clipboard from "expo-clipboard";
import { radius, useTheme, withAlpha, type Theme } from "../theme";
import { openLink, openExternal, isHttpUrl } from "../links";
import { openImageViewer } from "../imageViewer";
import { playHaptic } from "../haptics";
import { ActionSheet } from "./ActionSheet";
import { showToast } from "./Toast";

export type InlineToken =
  | { type: "text"; content: string }
  | { type: "bold"; content: string }
  | { type: "italic"; content: string }
  | { type: "strike"; content: string }
  | { type: "superscript"; content: string }
  | { type: "spoiler"; content: string }
  | { type: "code"; content: string }
  | { type: "link"; content: string; url: string }
  // Lemmy/Hexbear custom emoji: `![shortcode](url "emoji shortcode")`.
  | { type: "emoji"; content: string; url: string }
  // Any other markdown image `![alt](url)`.
  | { type: "image"; content: string; url: string };

// Image `![alt](url "title")` is matched FIRST (its leading `!` precedes the
// link `[..](..)` form). Underscore emphasis is intentionally NOT supported so
// snake_case identifiers don't italicize mid-word. Bare URLs greedily match to
// whitespace, then trailing punctuation / unbalanced parens are trimmed off.
// Trailing groups (7-9) add GFM strikethrough, Reddit `>!spoiler!<`, and
// Reddit superscript `^(text)` / `^word`.
const INLINE_RE =
  /(!\[[^\]]*\]\([^)]+\))|(`[^`]+`)|(\*\*[^*]+\*\*)|(\[[^\]]+\]\([^)]+\))|(\*[^*\s][^*]*\*)|(https?:\/\/[^\s]+)|(~~[^~]+~~)|(>!.+?!<)|(\^\([^)]+\)|\^[^\s)]+)/g;

/** Split an image's inner `(url "optional title")` into url + title. */
function parseImageInner(inner: string): { url: string; title?: string } {
  const m = /^(\S+)(?:\s+"([^"]*)")?\s*$/.exec(inner.trim());
  if (!m) return { url: inner.trim() };
  return { url: m[1], title: m[2] };
}

function trimBareUrl(raw: string): string {
  let url = raw.replace(/[.,;:!?]+$/, "");
  while (
    url.endsWith(")") &&
    url.split("(").length - 1 < url.split(")").length - 1
  ) {
    url = url.slice(0, -1);
  }
  return url;
}

export function tokenizeInline(text: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  INLINE_RE.lastIndex = 0;
  while ((m = INLINE_RE.exec(text)) !== null) {
    if (m.index > last)
      tokens.push({ type: "text", content: text.slice(last, m.index) });
    const raw = m[0];
    if (m[1]) {
      const img = /!\[([^\]]*)\]\(([^)]+)\)/.exec(raw)!;
      const alt = img[1];
      const { url, title } = parseImageInner(img[2]);
      // Lemmy marks custom emoji with a `"emoji <shortcode>"` title.
      if (title && /^emoji(\s|$)/i.test(title)) {
        tokens.push({
          type: "emoji",
          content: alt || title.replace(/^emoji\s*/i, ""),
          url,
        });
      } else {
        tokens.push({ type: "image", content: alt, url });
      }
    } else if (m[2]) tokens.push({ type: "code", content: raw.slice(1, -1) });
    else if (m[3]) tokens.push({ type: "bold", content: raw.slice(2, -2) });
    else if (m[4]) {
      const link = /\[([^\]]+)\]\(([^)]+)\)/.exec(raw)!;
      tokens.push({ type: "link", content: link[1], url: link[2] });
    } else if (m[5]) tokens.push({ type: "italic", content: raw.slice(1, -1) });
    else if (m[6]) {
      const url = trimBareUrl(raw);
      tokens.push({ type: "link", content: url, url });
      const suffix = raw.slice(url.length);
      if (suffix) tokens.push({ type: "text", content: suffix });
    } else if (m[7]) tokens.push({ type: "strike", content: raw.slice(2, -2) });
    else if (m[8]) tokens.push({ type: "spoiler", content: raw.slice(2, -2) });
    else if (m[9]) {
      const inner = raw.startsWith("^(") ? raw.slice(2, -1) : raw.slice(1);
      tokens.push({ type: "superscript", content: inner });
    }
    last = m.index + raw.length;
  }
  if (last < text.length)
    tokens.push({ type: "text", content: text.slice(last) });
  return tokens;
}

/** Heading sizes relative to the (font-scaled) body size, so they track Dynamic Type. */
const HEADING_SCALE: Record<number, number> = { 1: 1.33, 2: 1.2, 3: 1.07 };

export type TableAlign = "left" | "center" | "right";

export type Block =
  | { type: "heading"; level: number; text: string }
  | { type: "quote"; text: string }
  | { type: "code"; text: string }
  | { type: "list"; items: string[]; ordered: boolean }
  | { type: "table"; header: string[]; align: TableAlign[]; rows: string[][] }
  | { type: "hr" }
  | { type: "paragraph"; text: string };

/** Split a GFM table row into trimmed cells, dropping the outer pipes. */
function splitRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

/**
 * A `|---|:--:|--:|` divider line under a table header. Requires a pipe so a
 * bare `---` (horizontal rule) under a paragraph isn't mistaken for a table.
 */
function isTableSeparator(line: string): boolean {
  return (
    line.includes("-") &&
    line.includes("|") &&
    /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(line)
  );
}

function cellAlign(sep: string): TableAlign {
  const s = sep.trim();
  const l = s.startsWith(":");
  const r = s.endsWith(":");
  return l && r ? "center" : r ? "right" : "left";
}

export function parseBlocks(src: string): Block[] {
  const lines = src.replace(/\r\n/g, "\n").split("\n");
  const blocks: Block[] = [];
  let i = 0;
  let para: string[] = [];
  const flush = () => {
    if (para.length) {
      blocks.push({ type: "paragraph", text: para.join(" ").trim() });
      para = [];
    }
  };
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === "") {
      flush();
      i++;
      continue;
    }
    if (line.startsWith("```")) {
      flush();
      const buf: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith("```"))
        buf.push(lines[i++]);
      i++; // closing fence
      blocks.push({ type: "code", text: buf.join("\n") });
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      blocks.push({
        type: "heading",
        level: heading[1].length,
        text: heading[2],
      });
      i++;
      continue;
    }
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      flush();
      blocks.push({ type: "hr" });
      i++;
      continue;
    }
    if (line.startsWith(">")) {
      flush();
      const buf: string[] = [];
      while (i < lines.length && lines[i].startsWith(">"))
        buf.push(lines[i++].replace(/^>\s?/, ""));
      blocks.push({ type: "quote", text: buf.join(" ") });
      continue;
    }
    // GFM table: a header row, then a |---|---| separator, then body rows.
    if (
      line.includes("|") &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1])
    ) {
      flush();
      const header = splitRow(line);
      const align = splitRow(lines[i + 1]).map(cellAlign);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
        rows.push(splitRow(lines[i]));
        i++;
      }
      blocks.push({ type: "table", header, align, rows });
      continue;
    }
    const listMatch = /^\s*([-*+]|\d+\.)\s+/.test(line);
    if (listMatch) {
      flush();
      const ordered = /^\s*\d+\./.test(line);
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*+]|\d+\.)\s+/.test(lines[i])) {
        items.push(lines[i++].replace(/^\s*([-*+]|\d+\.)\s+/, ""));
      }
      blocks.push({ type: "list", items, ordered });
      continue;
    }
    para.push(line);
    i++;
  }
  flush();
  return blocks;
}

function renderToken(
  tok: InlineToken,
  idx: number,
  t: Theme,
  color: string,
): React.ReactNode {
  if (tok.type === "bold")
    return (
      <Text key={idx} style={{ fontWeight: "700", color }}>
        {tok.content}
      </Text>
    );
  if (tok.type === "italic")
    return (
      <Text key={idx} style={{ fontStyle: "italic", color }}>
        {tok.content}
      </Text>
    );
  if (tok.type === "strike")
    return (
      <Text key={idx} style={{ textDecorationLine: "line-through", color }}>
        {tok.content}
      </Text>
    );
  if (tok.type === "superscript")
    // RN Text has no real vertical-align; approximate a footnote with a
    // smaller glyph (Reddit superscript is mostly tiny disclaimers anyway).
    return (
      <Text
        key={idx}
        style={{ fontSize: Math.round(t.type.small.fontSize * 0.85), color }}
      >
        {tok.content}
      </Text>
    );
  if (tok.type === "spoiler")
    return <SpoilerText key={idx} content={tok.content} color={color} t={t} />;
  if (tok.type === "code")
    return (
      <Text
        key={idx}
        style={{
          fontFamily: "SpaceMono",
          fontSize: t.type.meta.fontSize,
          color: t.colors.accentText,
        }}
      >
        {tok.content}
      </Text>
    );
  if (tok.type === "link" || tok.type === "image")
    return (
      <Text
        key={idx}
        accessibilityRole="link"
        accessibilityLabel={
          tok.type === "image" ? `Image: ${tok.content || "open"}` : undefined
        }
        accessibilityHint="Long-press for link options"
        style={{ color: t.colors.accentText, textDecorationLine: "underline" }}
        onPress={() => {
          void openLink(tok.url);
        }}
        onLongPress={() => showLinkMenu(tok.url)}
      >
        {tok.type === "image" ? (
          <>
            <Ionicons
              name="image-outline"
              size={t.type.body.fontSize}
              color={t.colors.accentText}
            />{" "}
            {tok.content || "image"}
          </>
        ) : (
          tok.content
        )}
      </Text>
    );
  if (tok.type === "emoji")
    return (
      <ExpoImage
        key={idx}
        source={{ uri: tok.url }}
        style={styles.emoji}
        // expo-image is skipped by VoiceOver unless `accessible` (A36).
        accessible
        accessibilityRole="image"
        accessibilityLabel={`${tok.content.replace(/_/g, " ")} emoji`}
        contentFit="contain"
        cachePolicy="memory-disk"
      />
    );
  return (
    <Text key={idx} style={{ color }}>
      {tok.content}
    </Text>
  );
}

function Inline({ text, t, color }: { text: string; t: Theme; color: string }) {
  return (
    <>
      {tokenizeInline(text).map((tok, idx) => renderToken(tok, idx, t, color))}
    </>
  );
}

/** Reddit `>!spoiler!<` — a blacked-out bar that reveals its text on tap. */
function SpoilerText({
  content,
  color,
  t,
}: {
  content: string;
  color: string;
  t: Theme;
}) {
  const [revealed, setRevealed] = useState(false);
  if (revealed) return <Text style={{ color }}>{content}</Text>;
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
      {spoilerBar(content)}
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
    <ScrollView horizontal showsHorizontalScrollIndicator>
      {table}
    </ScrollView>
  );
}

const TABLE_COL_WIDTH = 120;

/** VoiceOver label for a table's header row: its shape, then the headers. */
export function tableA11yHeader(
  block: Extract<Block, { type: "table" }>,
): string {
  const n = block.rows.length;
  const cols = block.header.length;
  return `Table, ${cols} ${cols === 1 ? "column" : "columns"}, ${n} ${
    n === 1 ? "row" : "rows"
  }. ${block.header.map(inlineToPlain).join(", ")}`;
}

/** VoiceOver label for body row `ri`: each cell paired with its header. */
export function tableA11yRow(
  block: Extract<Block, { type: "table" }>,
  ri: number,
): string {
  const row = block.rows[ri] ?? [];
  const cells = block.header.map((h, j) => {
    const head = inlineToPlain(h).trim();
    const val = inlineToPlain(row[j] ?? "").trim() || "empty";
    return head ? `${head}: ${val}` : val;
  });
  return `Row ${ri + 1}. ${cells.join(", ")}`;
}

/** A real, collapsible inline image — replaces the old "🖼 image" text link. */
function MarkdownImage({ uri, alt }: { uri: string; alt: string }) {
  const t = useTheme();
  const [collapsed, setCollapsed] = useState(false);
  const [ratio, setRatio] = useState(1.6);
  const label = alt?.trim() || "Image";

  return (
    <View style={{ marginVertical: t.spacing.sm }}>
      <Pressable
        onPress={() => setCollapsed((c) => !c)}
        accessibilityRole="button"
        accessibilityState={{ expanded: !collapsed }}
        accessibilityLabel={
          collapsed ? `Show image: ${label}` : `Hide image: ${label}`
        }
        style={[
          styles.imgHeader,
          {
            backgroundColor: t.colors.bgElevated,
            borderColor: t.colors.border,
          },
        ]}
      >
        <Ionicons
          name="image-outline"
          size={t.iconSize.xs}
          color={t.colors.textTertiary}
        />
        <Text
          style={[
            t.type.small,
            { color: t.colors.textSecondary, flex: 1, marginLeft: 6 },
          ]}
          numberOfLines={1}
        >
          {label}
        </Text>
        <Ionicons
          name={collapsed ? "chevron-down" : "chevron-up"}
          size={t.iconSize.sm}
          color={t.colors.textTertiary}
        />
      </Pressable>
      {!collapsed ? (
        <Pressable
          onPress={() =>
            openImageViewer(
              [uri],
              0,
              undefined,
              alt?.trim() ? [label] : undefined,
            )
          }
          accessibilityRole="imagebutton"
          accessibilityLabel={`Open image: ${label}`}
        >
          <ExpoImage
            source={{ uri }}
            style={{
              width: "100%",
              aspectRatio: ratio,
              borderBottomLeftRadius: t.radius.sm,
              borderBottomRightRadius: t.radius.sm,
              backgroundColor: t.colors.skeleton,
            }}
            contentFit="contain"
            transition={120}
            onLoad={(e) => {
              const { width, height } = e.source ?? {};
              if (width && height)
                setRatio(Math.min(Math.max(width / height, 0.5), 2.2));
            }}
          />
        </Pressable>
      ) : null}
    </View>
  );
}

/**
 * Render a paragraph, splitting standalone markdown images out as real
 * (collapsible) image blocks while keeping surrounding text inline. Images on
 * their own line — the common case in posts/comments — become actual images
 * instead of a "🖼 image" link.
 */
function BlockText({
  text,
  t,
  color,
  topMargin,
}: {
  text: string;
  t: Theme;
  color: string;
  topMargin: number;
}) {
  const tokens = tokenizeInline(text);
  const hasImage = tokens.some((tok) => tok.type === "image");
  if (!hasImage) {
    return (
      <Text style={[t.type.body, { color, marginTop: topMargin }]}>
        {tokens.map((tok, idx) => renderToken(tok, idx, t, color))}
      </Text>
    );
  }
  // Interleave text runs and image blocks.
  const out: React.ReactNode[] = [];
  let run: InlineToken[] = [];
  let part = 0;
  const flush = () => {
    if (run.length) {
      const tokensForRun = run;
      out.push(
        <Text key={`t${part}`} style={[t.type.body, { color }]}>
          {tokensForRun.map((tok, idx) => renderToken(tok, idx, t, color))}
        </Text>,
      );
      run = [];
      part += 1;
    }
  };
  tokens.forEach((tok, idx) => {
    if (tok.type === "image" && isHttpUrl(tok.url)) {
      flush();
      out.push(
        <MarkdownImage key={`img${idx}`} uri={tok.url} alt={tok.content} />,
      );
    } else {
      run.push(tok);
    }
  });
  flush();
  return <View style={{ marginTop: topMargin }}>{out}</View>;
}

/**
 * One-paragraph text for a clamped preview: block markers (quote `>`,
 * heading `#`, list bullets) are dropped per line before the lines are
 * joined — otherwise "> quoted" shows up as a literal "> quoted" mid-line.
 */
export function flattenForPreview(source: string): string {
  return source
    .split("\n")
    .map((l) =>
      l.replace(/^\s{0,3}(?:(?:>\s?)+|#{1,6}\s+|[-*+]\s+|\d+\.\s+)/, ""),
    )
    .filter((l) => !/^\s*(?:```|~~~)/.test(l))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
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

/**
 * Memoized: a comment row re-rendering for an unrelated reason (a vote, a
 * search keystroke) never re-parses its body. Callers inside recycled list
 * cells should pass `key={comment.id}` so per-instance state (a revealed
 * spoiler, a hidden image) can't leak into the next comment the cell shows.
 */
export const Markdown = React.memo(function Markdown({
  source,
  color,
  numberOfLines,
  onAccent = false,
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
}) {
  const base = useTheme();
  const t = useMemo(
    () => (onAccent ? onAccentTheme(base) : base),
    [base, onAccent],
  );
  const textColor = color ?? t.colors.text;
  const blocks = useMemo(
    () => (numberOfLines || !source?.trim() ? [] : parseBlocks(source)),
    [source, numberOfLines],
  );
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
      {blocks.map((b, i) => {
        if (b.type === "heading")
          return (
            <Text
              key={i}
              accessibilityRole="header"
              style={{
                fontWeight: "700",
                color: textColor,
                marginTop: i ? t.spacing.md : 0,
                marginBottom: t.spacing.xs,
                fontSize: Math.round(
                  t.type.body.fontSize * (HEADING_SCALE[b.level] ?? 1),
                ),
              }}
            >
              <Inline text={b.text} t={t} color={textColor} />
            </Text>
          );
        if (b.type === "code")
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
              <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                <Text
                  style={{
                    fontFamily: "SpaceMono",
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
        if (b.type === "quote")
          return (
            <View
              key={i}
              style={[styles.quote, { borderLeftColor: t.colors.accent }]}
            >
              <Text
                style={[
                  t.type.body,
                  { color: t.colors.textSecondary, fontStyle: "italic" },
                ]}
              >
                <Inline text={b.text} t={t} color={t.colors.textSecondary} />
              </Text>
            </View>
          );
        if (b.type === "table")
          return <MarkdownTable key={i} block={b} t={t} color={textColor} />;
        if (b.type === "hr")
          return (
            <View
              key={i}
              style={[styles.hr, { backgroundColor: t.colors.border }]}
            />
          );
        if (b.type === "list")
          return (
            <View key={i} style={{ marginVertical: t.spacing.xs }}>
              {b.items.map((it, j) => (
                <View key={j} style={styles.listRow}>
                  <Text
                    style={[
                      t.type.body,
                      { color: t.colors.textSecondary, width: 22 },
                    ]}
                  >
                    {b.ordered ? `${j + 1}.` : "•"}
                  </Text>
                  <Text style={[t.type.body, { color: textColor, flex: 1 }]}>
                    <Inline text={it} t={t} color={textColor} />
                  </Text>
                </View>
              ))}
            </View>
          );
        return (
          <BlockText
            key={i}
            text={b.text}
            t={t}
            color={textColor}
            topMargin={i ? t.spacing.sm : 0}
          />
        );
      })}
    </View>
  );
});

// ---------------------------------------------------------------------------
// Plain text (VoiceOver labels, copy)
// ---------------------------------------------------------------------------

function inlineToPlain(text: string): string {
  return tokenizeInline(text)
    .map((tok) => {
      if (tok.type === "spoiler") return "spoiler";
      if (tok.type === "image") return `image: ${tok.content || "untitled"}`;
      if (tok.type === "emoji") return `:${tok.content}:`;
      return tok.content;
    })
    .join("");
}

/**
 * Markdown → readable plain text for a VoiceOver label: formatting dropped,
 * links read as their text, spoilers as "spoiler" (never their content),
 * images as "image: alt". Blocks are separated by a sentence break.
 */
export function markdownToPlainText(src: string): string {
  if (!src?.trim()) return "";
  const parts: string[] = [];
  for (const b of parseBlocks(src)) {
    if (b.type === "hr") continue;
    if (b.type === "code") parts.push(b.text);
    else if (b.type === "list")
      parts.push(b.items.map(inlineToPlain).join(", "));
    else if (b.type === "table")
      parts.push(
        [b.header, ...b.rows]
          .map((r) => r.map(inlineToPlain).join(", "))
          .join(". "),
      );
    else parts.push(inlineToPlain(b.text));
  }
  return parts
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join(". ");
}

/** A link or image found in a markdown body (for VoiceOver custom actions). */
export interface MarkdownLink {
  kind: "link" | "image";
  /** The link text / image alt ("" when the image has none). */
  text: string;
  url: string;
}

/** Every inline-bearing string of a block (paragraph, list items, cells…). */
function blockInlineTexts(b: Block): string[] {
  switch (b.type) {
    case "heading":
    case "quote":
    case "paragraph":
      return [b.text];
    case "list":
      return b.items;
    case "table":
      return [...b.header, ...b.rows.flat()];
    default:
      return [];
  }
}

/**
 * The links and images in a markdown body, in reading order, de-duplicated by
 * URL. A comment row is one VoiceOver element, so these become its "Open
 * link: …" custom actions (A7). Custom emoji are not links.
 */
export function markdownLinks(src: string): MarkdownLink[] {
  if (!src?.trim()) return [];
  const out: MarkdownLink[] = [];
  const seen = new Set<string>();
  for (const b of parseBlocks(src)) {
    for (const text of blockInlineTexts(b)) {
      for (const tok of tokenizeInline(text)) {
        if (tok.type !== "link" && tok.type !== "image") continue;
        if (seen.has(tok.url)) continue;
        seen.add(tok.url);
        out.push({ kind: tok.type, text: tok.content, url: tok.url });
      }
    }
  }
  return out;
}

/** The `>!spoiler!<` texts in a markdown body, in reading order. */
export function markdownSpoilers(src: string): string[] {
  if (!src?.trim()) return [];
  const out: string[] = [];
  for (const b of parseBlocks(src))
    for (const text of blockInlineTexts(b))
      for (const tok of tokenizeInline(text))
        if (tok.type === "spoiler") out.push(tok.content);
  return out;
}

/** Short spoken name for a link: its text, or the URL's host when bare. */
export function linkSpokenName(l: MarkdownLink): string {
  const text = l.text.trim();
  if (text && text !== l.url) return text;
  const m = /^https?:\/\/(?:www\.)?([^/?#]+)/i.exec(l.url);
  return m ? m[1] : l.url;
}

// ---------------------------------------------------------------------------
// Link long-press menu (Open · Copy link · Share)
// ---------------------------------------------------------------------------

type LinkMenuOpener = (url: string) => void;
/** Mounted hosts, oldest first; the newest one handles the long-press. */
const linkMenuHosts: LinkMenuOpener[] = [];

/**
 * Long-press on a markdown link. Shown by the most recently mounted
 * {@link LinkMenuHost}; without one (a screen that doesn't mount a host),
 * falls back to the native iOS action sheet so the gesture always works.
 */
export function showLinkMenu(url: string): void {
  playHaptic("medium");
  const host = linkMenuHosts[linkMenuHosts.length - 1];
  if (host) {
    host(url);
    return;
  }
  ActionSheetIOS.showActionSheetWithOptions(
    {
      title: url,
      options: ["Open", "Copy link", "Share", "Cancel"],
      cancelButtonIndex: 3,
    },
    (i) =>
      runLinkAction(
        i === 0 ? "open" : i === 1 ? "copy" : i === 2 ? "share" : null,
        url,
      ),
  );
}

function runLinkAction(
  action: "open" | "copy" | "share" | null,
  url: string,
): void {
  if (action === "open") void openExternal(url);
  else if (action === "copy")
    void Clipboard.setStringAsync(url).then(() =>
      showToast({
        message: "Link copied",
        icon: "checkmark-circle",
        tone: "success",
      }),
    );
  else if (action === "share")
    void Share.share({ url, message: url }).catch(() => {});
}

/** Renders the design-system ActionSheet for markdown link long-presses. */
export function LinkMenuHost() {
  const [url, setUrl] = useState<string | null>(null);
  const [shown, setShown] = useState("");
  useEffect(() => {
    const open: LinkMenuOpener = (u) => {
      setShown(u);
      setUrl(u);
    };
    linkMenuHosts.push(open);
    return () => {
      const i = linkMenuHosts.indexOf(open);
      if (i >= 0) linkMenuHosts.splice(i, 1);
    };
  }, []);
  return (
    <ActionSheet
      visible={url !== null}
      title={shown}
      onClose={() => setUrl(null)}
      items={[
        {
          label: "Open link",
          icon: "open-outline",
          onPress: () => runLinkAction("open", shown),
        },
        {
          label: "Copy link",
          icon: "copy-outline",
          onPress: () => runLinkAction("copy", shown),
        },
        {
          label: "Share link",
          icon: "share-outline",
          onPress: () => runLinkAction("share", shown),
        },
      ]}
    />
  );
}

const styles = StyleSheet.create({
  emoji: { width: 20, height: 20 },
  imgHeader: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderWidth: StyleSheet.hairlineWidth,
    borderTopLeftRadius: radius.sm,
    borderTopRightRadius: radius.sm,
  },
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
});
