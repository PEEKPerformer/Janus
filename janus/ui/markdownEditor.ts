/**
 * Pure, selection-aware markdown transforms behind the comment editor toolbar.
 * Both Reddit and Lemmy comments are markdown, so the editor stays markdown
 * (round-trips cleanly for edits) rather than WYSIWYG. Each transform takes the
 * current text + selection and returns the new text + where the selection
 * should land, so the toolbar can keep the caret sensible.
 *
 * Kept free of React/RN so the fiddly string maths is unit-tested.
 */
import type { SourceKind } from "../core/ids";

export interface Selection {
  start: number;
  end: number;
}

export interface EditResult {
  text: string;
  selection: Selection;
}

export type FormatAction =
  | "bold"
  | "italic"
  | "strikethrough"
  | "code"
  | "link"
  | "quote"
  | "bullet"
  | "numbered"
  | "heading"
  | "codeblock"
  | "spoiler";

export interface FormatOptions {
  /** Spoiler syntax differs per source (Reddit >!…!< vs Lemmy ::: spoiler). */
  source?: SourceKind;
  /**
   * For "link": a URL to use instead of the literal `url` placeholder (W28 —
   * the host passes a valid http(s) URL found on the clipboard).
   */
  url?: string;
}

function clampSel(text: string, sel: Selection): Selection {
  const start = Math.max(0, Math.min(sel.start, text.length));
  const end = Math.max(start, Math.min(sel.end, text.length));
  return { start, end };
}

/** What a line may open with before its words: indent, quote, bullet, `#`. */
const LINE_MARKERS =
  /^(\s*(?:(?:[-*+]|\d+[.)])\s+|>(?!!)\s?|#{1,6}\s+)*)(.*?)(\s*)$/;

/**
 * Wrap the selection with `before`/`after`; selects a placeholder if empty.
 * The marks go right against the words (`**bold **` isn't bold anywhere) and
 * around each line on its own: they don't reach across paragraphs or list
 * items, and a Reddit spoiler that tried to would show what it hides.
 */
function wrap(
  text: string,
  sel: Selection,
  before: string,
  after: string,
  placeholder: string,
): EditResult {
  const selected = text.slice(sel.start, sel.end);
  if (!selected.trim()) {
    const next =
      text.slice(0, sel.end) +
      before +
      placeholder +
      after +
      text.slice(sel.end);
    const start = sel.end + before.length;
    return {
      text: next,
      selection: { start, end: start + placeholder.length },
    };
  }
  const splice = (inner: string) =>
    text.slice(0, sel.start) + inner + text.slice(sel.end);
  if (selected.includes("\n")) {
    const inner = selected
      .split("\n")
      .map((line) =>
        line.replace(LINE_MARKERS, (whole, lead, words, trail) =>
          words ? `${lead}${before}${words}${after}${trail}` : whole,
        ),
      )
      .join("\n");
    return {
      text: splice(inner),
      selection: { start: sel.start, end: sel.start + inner.length },
    };
  }
  const words = selected.trim();
  const lead = selected.slice(0, selected.indexOf(words));
  const trail = selected.slice(lead.length + words.length);
  const start = sel.start + lead.length + before.length;
  return {
    text: splice(`${lead}${before}${words}${after}${trail}`),
    selection: { start, end: start + words.length },
  };
}

/**
 * `_` doesn't work inside a word, so there italics take `*`, as they do on
 * Hacker News, which knows no other mark.
 */
function italic(
  text: string,
  sel: Selection,
  source: SourceKind | undefined,
): EditResult {
  const inWord =
    /\w/.test(text[sel.start - 1] ?? "") || /\w/.test(text[sel.end] ?? "");
  const mark = inWord || source === "hn" ? "*" : "_";
  return wrap(text, sel, mark, mark, "italic");
}

/** A URL that can't end the `(…)` around it early. */
const inLinkUrl = (url: string): string =>
  url.replace(/\(/g, "%28").replace(/\)/g, "%29");

/**
 * Insert `[label](url)`. Without a known URL, select the `url` placeholder for
 * quick typing. With one (clipboard), select the label if it's the placeholder
 * (so you type the link text), else put the caret after the link.
 */
function link(text: string, sel: Selection, knownUrl?: string): EditResult {
  const selected = text.slice(sel.start, sel.end);
  const label = selected || "text";
  const url = knownUrl ? inLinkUrl(knownUrl) : "url";
  const composed = `[${label}](${url})`;
  const next = text.slice(0, sel.start) + composed + text.slice(sel.end);
  if (knownUrl) {
    if (!selected)
      return {
        text: next,
        selection: { start: sel.start + 1, end: sel.start + 1 + label.length },
      };
    const end = sel.start + composed.length;
    return { text: next, selection: { start: end, end } };
  }
  const urlStart = sel.start + 1 + label.length + 2; // after "[label]("
  return {
    text: next,
    selection: { start: urlStart, end: urlStart + url.length },
  };
}

function lineBounds(
  text: string,
  sel: Selection,
): { start: number; end: number } {
  const start = text.lastIndexOf("\n", sel.start - 1) + 1;
  let end = text.indexOf("\n", sel.end);
  if (end === -1) end = text.length;
  // A zero-length selection sitting on a line boundary still selects that line.
  if (sel.end > sel.start && text[sel.end - 1] === "\n") end = sel.end - 1;
  return { start, end };
}

/**
 * Prefix each line in the selection (toggle off if every line already has it).
 * `makePrefix(i)` supports numbered lists; `isPrefixed`/`strip` enable toggling.
 */
function prefixLines(
  text: string,
  sel: Selection,
  makePrefix: (i: number) => string,
  isPrefixed: (line: string) => boolean,
  strip: (line: string) => string,
): EditResult {
  const { start, end } = lineBounds(text, sel);
  const lines = text.slice(start, end).split("\n");
  const allPrefixed = lines.every((l) => isPrefixed(l));
  const next = (
    allPrefixed ? lines.map(strip) : lines.map((l, i) => makePrefix(i) + l)
  ).join("\n");
  const composed = text.slice(0, start) + next + text.slice(end);
  return { text: composed, selection: { start, end: start + next.length } };
}

/**
 * Replace the selection with `open`, `inner` and `close` on lines of their
 * own (these only count at the start of a line); `inner` ends up selected.
 */
function block(
  text: string,
  sel: Selection,
  open: string,
  inner: string,
  close: string,
): EditResult {
  const before = text.slice(0, sel.start);
  const after = text.slice(sel.end);
  const lead = before && !before.endsWith("\n") ? "\n" : "";
  const trail = after && !after.startsWith("\n") ? "\n" : "";
  const start = before.length + lead.length + open.length + 1;
  return {
    text: `${before}${lead}${open}\n${inner}\n${close}${trail}${after}`,
    selection: { start, end: start + inner.length },
  };
}

function fence(text: string, sel: Selection): EditResult {
  const selected = text.slice(sel.start, sel.end) || "code";
  return block(text, sel, "```", selected, "```");
}

function spoiler(
  text: string,
  sel: Selection,
  source?: SourceKind,
): EditResult {
  if (source === "lemmy") {
    const inner = text.slice(sel.start, sel.end) || "hidden";
    return block(text, sel, "::: spoiler Spoiler", inner, ":::");
  }
  return wrap(text, sel, ">!", "!<", "spoiler");
}

/** Apply a toolbar format to the text/selection. Never throws. */
export function applyFormat(
  action: FormatAction,
  text: string,
  rawSel: Selection,
  opts: FormatOptions = {},
): EditResult {
  const sel = clampSel(text, rawSel);
  switch (action) {
    case "bold":
      return wrap(text, sel, "**", "**", "bold");
    case "italic":
      return italic(text, sel, opts.source);
    case "strikethrough":
      return wrap(text, sel, "~~", "~~", "strikethrough");
    case "code":
      return wrap(text, sel, "`", "`", "code");
    case "link":
      return link(text, sel, opts.url);
    case "codeblock":
      return fence(text, sel);
    case "spoiler":
      return spoiler(text, sel, opts.source);
    case "quote":
      return prefixLines(
        text,
        sel,
        () => "> ",
        (l) => l.startsWith("> "),
        (l) => l.replace(/^> /, ""),
      );
    case "bullet":
      return prefixLines(
        text,
        sel,
        () => "- ",
        (l) => l.startsWith("- "),
        (l) => l.replace(/^- /, ""),
      );
    case "numbered":
      return prefixLines(
        text,
        sel,
        (i) => `${i + 1}. `,
        (l) => /^\d+\.\s/.test(l),
        (l) => l.replace(/^\d+\.\s/, ""),
      );
    case "heading":
      return prefixLines(
        text,
        sel,
        () => "# ",
        (l) => l.startsWith("# "),
        (l) => l.replace(/^# /, ""),
      );
  }
}

/**
 * Turn markdown (or plain text) into a blockquote: every line gets `> `, blank
 * lines become a bare `>` so the quote stays one block.
 */
export function quoteBlock(source: string): string {
  return source
    .replace(/\s+$/, "")
    .split("\n")
    .map((l) => (l.trim() ? `> ${l}` : ">"))
    .join("\n");
}

/**
 * Insert `quoted` as a blockquote at the selection (replacing it), on its own
 * paragraph: a blank line before it (unless at the very start) and after it.
 * The caret lands on the empty line after the quote, ready to reply (W7).
 */
export function insertQuote(
  text: string,
  rawSel: Selection,
  quoted: string,
): EditResult {
  const sel = clampSel(text, rawSel);
  const block = quoteBlock(quoted);
  if (!block) return { text, selection: sel };
  const before = text.slice(0, sel.start);
  const after = text.slice(sel.end);
  const lead =
    before.length === 0
      ? ""
      : before.endsWith("\n\n")
        ? ""
        : before.endsWith("\n")
          ? "\n"
          : "\n\n";
  const trail = after.startsWith("\n\n")
    ? ""
    : after.startsWith("\n")
      ? "\n"
      : "\n\n";
  const next = before + lead + block + trail + after;
  const caret = before.length + lead.length + block.length + trail.length;
  return { text: next, selection: { start: caret, end: caret } };
}

/**
 * W28: when a bare http(s) URL is pasted over selected text, wrap it as a
 * link — `[selected text](url)`. Pass the text before the change, the text
 * after, and the selection that was active before the change. Returns null when
 * the change isn't such a paste.
 */
export function linkifyPaste(
  prev: string,
  next: string,
  sel: Selection,
): EditResult | null {
  if (sel.end <= sel.start) return null;
  const head = prev.slice(0, sel.start);
  const tail = prev.slice(sel.end);
  if (!next.startsWith(head) || !next.endsWith(tail)) return null;
  const pasted = next.slice(head.length, next.length - tail.length);
  if (!/^https?:\/\/\S+$/i.test(pasted.trim())) return null;
  const label = prev.slice(sel.start, sel.end);
  if (/^https?:\/\//i.test(label.trim()) || label.includes("\n")) return null;
  const composed = `[${label}](${inLinkUrl(pasted.trim())})`;
  const caret = head.length + composed.length;
  return {
    text: head + composed + tail,
    selection: { start: caret, end: caret },
  };
}

// --- Image alt text (W14) ----------------------------------------------------

/** A markdown image `![alt](url "title")` and where it sits in the text. */
export interface ImageRef {
  start: number;
  end: number;
  alt: string;
  url: string;
}

const IMAGE_RE = /!\[([^\]\n]*)\]\((\S+?)(?:\s+"([^"\n]*)")?\)/g;

/**
 * Every real markdown image in `text`, in order. Custom emoji (`![sc](url
 * "emoji sc")`) and in-flight upload placeholders (empty url) are skipped —
 * they aren't pictures you'd describe.
 */
export function imagesIn(text: string): ImageRef[] {
  const out: ImageRef[] = [];
  for (const m of text.matchAll(IMAGE_RE)) {
    if (m[3] && /^emoji\b/i.test(m[3])) continue;
    const start = m.index ?? 0;
    out.push({ start, end: start + m[0].length, alt: m[1], url: m[2] });
  }
  return out;
}

/** The image the caret is in or touching (collapsed selections only). */
export function imageAt(text: string, sel: Selection): ImageRef | null {
  if (sel.start !== sel.end) return null;
  return (
    imagesIn(text).find((i) => sel.start >= i.start && sel.start <= i.end) ??
    null
  );
}

/**
 * Alt text that can't break the `![…]` syntax in any renderer: one line, and
 * square brackets become parentheses (escaped brackets aren't understood
 * everywhere, ours included).
 */
export function sanitizeAlt(alt: string): string {
  return alt
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\[/g, "(")
    .replace(/\]/g, ")");
}

/**
 * Set the alt text of the image at `ref` (located by position, falling back
 * to its URL if the text moved). Returns null when the image is gone. The
 * caret lands just after the image.
 */
export function setImageAlt(
  text: string,
  ref: Pick<ImageRef, "start" | "url">,
  alt: string,
): EditResult | null {
  const all = imagesIn(text);
  const img =
    all.find((i) => i.start === ref.start && i.url === ref.url) ??
    all.find((i) => i.url === ref.url);
  if (!img) return null;
  const src = text.slice(img.start, img.end);
  const close = src.indexOf("](");
  const replaced = `![${sanitizeAlt(alt)}${src.slice(close)}`;
  const next = text.slice(0, img.start) + replaced + text.slice(img.end);
  const caret = img.start + replaced.length;
  return { text: next, selection: { start: caret, end: caret } };
}
