/**
 * Markdown as plain text: what VoiceOver reads, what "Copy text" copies, the
 * one-paragraph preview, and the links and spoilers a comment row offers as
 * VoiceOver actions. All of it walks markdownParser's output, so a spoiler
 * the screen hides is never spoken, previewed or listed either.
 */
import {
  blocksOf,
  tokensOf,
  type Block,
  type InlineToken,
} from "./markdownParser";

type TableBlock = Extract<Block, { type: "table" }>;

// ---------------------------------------------------------------------------
// Spoken (VoiceOver labels)
// ---------------------------------------------------------------------------

function spokenTokens(tokens: InlineToken[], reveal: boolean): string {
  return tokens
    .map((tok) => {
      if (tok.type === "spoiler" && !reveal) return "spoiler";
      if (tok.type === "image") return `image: ${tok.content || "untitled"}`;
      if (tok.type === "emoji") return `:${tok.content}:`;
      if ("children" in tok && tok.children)
        return spokenTokens(tok.children, reveal);
      return tok.content;
    })
    .join("");
}

/** One run of inline markdown as spoken text (spoilers stay "spoiler"). */
export function inlineToPlain(text: string): string {
  return spokenTokens(tokensOf(text), false);
}

function spokenBlocks(blocks: Block[], reveal: boolean): string {
  const inline = (text: string) => spokenTokens(tokensOf(text), reveal);
  const parts = blocks.map((b): string => {
    switch (b.type) {
      case "hr":
        return "";
      case "code":
        return b.text;
      case "quote":
        return spokenBlocks(b.blocks, reveal);
      case "list":
        return b.items
          .map((item) => spokenBlocks(item, reveal))
          .filter(Boolean)
          .join(", ");
      case "table":
        return [b.header, ...b.rows]
          .map((row) => row.map(inline).join(", "))
          .join(". ");
      case "spoiler": {
        const name = b.title ? `spoiler: ${b.title}` : "spoiler";
        return reveal ? `${name}. ${spokenBlocks(b.blocks, true)}` : name;
      }
      default:
        return inline(b.text);
    }
  });
  let out = "";
  for (const part of parts) {
    const text = part.replace(/\s+/g, " ").trim();
    if (!text) continue;
    // A sentence break between blocks, unless the block already ended one.
    if (out) out += /[.!?:;…]$/.test(out) ? " " : ". ";
    out += text;
  }
  return out;
}

/**
 * Markdown → readable plain text for a VoiceOver label: formatting dropped,
 * links read as their text, spoilers as "spoiler" (never their content),
 * images as "image: alt". Blocks are separated by a sentence break.
 */
export function markdownToPlainText(src: string): string {
  return src?.trim() ? spokenBlocks(blocksOf(src), false) : "";
}

/** VoiceOver label for a table's header row: its shape, then the headers. */
export function tableA11yHeader(block: TableBlock): string {
  const n = block.rows.length;
  const cols = block.header.length;
  return `Table, ${cols} ${cols === 1 ? "column" : "columns"}, ${n} ${
    n === 1 ? "row" : "rows"
  }. ${block.header.map(inlineToPlain).join(", ")}`;
}

/** VoiceOver label for body row `ri`: each cell paired with its header. */
export function tableA11yRow(block: TableBlock, ri: number): string {
  const row = block.rows[ri] ?? [];
  const cells = block.header.map((h, j) => {
    const head = inlineToPlain(h).trim();
    const val = inlineToPlain(row[j] ?? "").trim() || "empty";
    return head ? `${head}: ${val}` : val;
  });
  return `Row ${ri + 1}. ${cells.join(", ")}`;
}

// ---------------------------------------------------------------------------
// Links and spoilers (VoiceOver actions)
// ---------------------------------------------------------------------------

/** A link or image found in a markdown body (for VoiceOver custom actions). */
export interface MarkdownLink {
  kind: "link" | "image";
  /** The link text / image alt ("" when the image has none). */
  text: string;
  url: string;
}

/**
 * Every token of a body in reading order. What's inside a spoiler is left
 * out: `onSpoiler` gets the hidden text of each one instead.
 */
function walk(
  blocks: Block[],
  onToken: (tok: InlineToken) => void,
  onSpoiler: (hidden: string) => void,
): void {
  const inline = (tokens: InlineToken[]) => {
    for (const tok of tokens) {
      if (tok.type === "spoiler") {
        onSpoiler(tok.content);
        continue;
      }
      onToken(tok);
      if ("children" in tok && tok.children) inline(tok.children);
    }
  };
  for (const b of blocks) {
    switch (b.type) {
      case "heading":
      case "paragraph":
        inline(tokensOf(b.text));
        break;
      case "quote":
        walk(b.blocks, onToken, onSpoiler);
        break;
      case "list":
        for (const item of b.items) walk(item, onToken, onSpoiler);
        break;
      case "table":
        for (const cell of [...b.header, ...b.rows.flat()])
          inline(tokensOf(cell));
        break;
      case "spoiler": {
        const hidden = spokenBlocks(b.blocks, true);
        onSpoiler(b.title ? `${b.title}. ${hidden}` : hidden);
        break;
      }
    }
  }
}

/** A token's words. Unlike `content`, without those a spoiler in it hides. */
function nameOf(tok: InlineToken): string {
  if (tok.type === "spoiler") return "spoiler";
  if ("children" in tok && tok.children)
    return tok.children.map(nameOf).join("");
  return tok.content;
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
  walk(
    blocksOf(src),
    (tok) => {
      if (tok.type !== "link" && tok.type !== "image") return;
      if (seen.has(tok.url)) return;
      seen.add(tok.url);
      out.push({ kind: tok.type, text: nameOf(tok), url: tok.url });
    },
    () => {},
  );
  return out;
}

/** What a markdown body's spoilers hide, in reading order. */
export function markdownSpoilers(src: string): string[] {
  if (!src?.trim()) return [];
  const out: string[] = [];
  walk(
    blocksOf(src),
    () => {},
    (hidden) => out.push(hidden),
  );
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
// Copy
// ---------------------------------------------------------------------------

/** Whether a link's text already says where it goes (a URL, a mention). */
function namesItself(text: string, url: string): boolean {
  const bare = (s: string) =>
    s.replace(/^https?:\/\/(?:www\.)?/i, "").replace(/\/$/, "");
  return (
    bare(text) === bare(url) ||
    /^(?:\/?(?:r|u|user|c)\/|[!@][\w.-]+@)\S+$/i.test(text)
  );
}

function copyTokens(tokens: InlineToken[]): string {
  return tokens
    .map((tok) => {
      if (tok.type === "emoji") return `:${tok.content}:`;
      if (tok.type === "image") {
        const alt = tok.content === "gif" ? "" : tok.content;
        // A bare Reddit media id is no use to anyone.
        if (!/^https?:/i.test(tok.url)) return alt || "[image]";
        return alt ? `${alt} (${tok.url})` : tok.url;
      }
      const text =
        "children" in tok && tok.children
          ? copyTokens(tok.children)
          : tok.content;
      if (tok.type !== "link" || namesItself(text, tok.url)) return text;
      return `${text} (${tok.url})`;
    })
    .join("");
}

/** Lines of `text` with `first` before the first and `rest` before others. */
function prefixed(text: string, first: string, rest: string): string {
  return text
    .split("\n")
    .map((l, i) => `${i ? rest : first}${l}`.trimEnd())
    .join("\n");
}

function copyBlocks(blocks: Block[], tight = false): string {
  const inline = (text: string) => copyTokens(tokensOf(text)).trim();
  return blocks
    .map((b): string => {
      switch (b.type) {
        case "hr":
          return "---";
        case "code":
          return b.text;
        case "quote":
          return prefixed(copyBlocks(b.blocks), "> ", "> ");
        case "list":
          return b.items
            .map((item, i) => {
              const mark = b.ordered ? `${(b.start ?? 1) + i}. ` : "- ";
              const pad = " ".repeat(mark.length);
              return prefixed(copyBlocks(item, true), mark, pad);
            })
            .join("\n");
        case "table":
          return [b.header, ...b.rows]
            .map((row) => row.map(inline).join(" | "))
            .join("\n");
        case "spoiler":
          return [b.title, copyBlocks(b.blocks)].filter(Boolean).join("\n");
        default:
          return inline(b.text);
      }
    })
    .filter(Boolean)
    .join(tight ? "\n" : "\n\n");
}

/**
 * Markdown → text for the clipboard: what the comment says, laid out as it
 * was. Paragraphs, list items and lines of code keep their own lines, links
 * and pictures keep their addresses, and spoilers their words (you chose to
 * copy them).
 */
export function markdownToCopyText(src: string): string {
  return src?.trim() ? copyBlocks(blocksOf(src)) : "";
}

// ---------------------------------------------------------------------------
// Clamped preview
// ---------------------------------------------------------------------------

/** More than any clamped preview shows; the rest needn't be parsed. */
const PREVIEW_CHARS = 2000;

function flattenBlocks(blocks: Block[]): string {
  return blocks
    .map((b): string => {
      switch (b.type) {
        case "hr":
          return "";
        case "quote":
          return flattenBlocks(b.blocks);
        case "list":
          return b.items.map(flattenBlocks).join(" ");
        case "table":
          return [b.header, ...b.rows]
            .map((row) => row.filter(Boolean).join(", "))
            .join(" ");
        case "spoiler":
          return b.title ? `Spoiler: ${b.title}` : "Spoiler";
        default:
          return b.text;
      }
    })
    .join(" ");
}

/**
 * One-paragraph markdown for a clamped preview: block markers (quote `>`,
 * heading `#`, list bullets) are dropped and the blocks run together, while
 * inline markup stays for the renderer. A spoiler block gives only its title.
 */
export function flattenForPreview(source: string): string {
  let head = source.slice(0, PREVIEW_CHARS);
  // Never cut through a spoiler: without its end it would read as text.
  const open = head.lastIndexOf(">!");
  if (head.length < source.length && open > head.lastIndexOf("!<"))
    head = head.slice(0, open);
  return flattenBlocks(blocksOf(head)).replace(/\s+/g, " ").trim();
}
