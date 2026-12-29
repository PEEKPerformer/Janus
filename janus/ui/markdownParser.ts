/**
 * Markdown → blocks and inline tokens, for components/Markdown.tsx and the
 * plain-text helpers in markdownText.ts. Both sources write markdown (Reddit
 * selftext and comments, Lemmy content), so one parser reads both dialects:
 * paragraphs with hard breaks, headings, nested quotes and lists, fenced and
 * indented code, pipe tables, `**`/`*`/`_`/`~~` emphasis, links, images,
 * custom emoji, Reddit `>!spoilers!<` and `^superscript`, Lemmy
 * `::: spoiler` blocks, and bare r/, u/, !community@host mentions.
 *
 * Pure: no React, so the fiddly part is table-tested. It never throws, and
 * markup it can't read comes out as the text that was typed. The one thing
 * it won't do that for is a spoiler: a block spoiler with no end hides what
 * follows rather than showing it.
 */
import { decode } from "html-entities";
import { absoluteLinkUrl } from "../app/deepLinks";
import { directImageUrl, giphyImageUrl, isRedditImage } from "./imageUrls";

/**
 * `content` is always the plain text of what's inside. `children` is there
 * only when that isn't the whole story (a link in bold, a code span in a
 * spoiler…); draw it instead of `content` when present.
 */
export type InlineToken =
  | { type: "text"; content: string }
  | {
      type: "bold" | "italic" | "strike" | "superscript" | "spoiler";
      content: string;
      children?: InlineToken[];
    }
  | { type: "code"; content: string }
  | { type: "link"; content: string; url: string; children?: InlineToken[] }
  // Custom emoji (`![shortcode](url "emoji shortcode")` on Lemmy) and
  // Reddit's emotes (`![emote](url)`): drawn at text size, in the line.
  | { type: "emoji"; content: string; url: string }
  // Any other markdown image `![alt](url)`.
  | { type: "image"; content: string; url: string };

export type TableAlign = "left" | "center" | "right";

export type Block =
  | { type: "heading"; level: number; text: string }
  | { type: "quote"; blocks: Block[] }
  | { type: "code"; text: string }
  /** `start`: an ordered list's first number, when it isn't 1. */
  | { type: "list"; items: Block[][]; ordered: boolean; start?: number }
  | { type: "table"; header: string[]; align: TableAlign[]; rows: string[][] }
  | { type: "hr" }
  /** Lemmy's `::: spoiler Title`, or a `>!` passage of several lines. */
  | { type: "spoiler"; title: string; blocks: Block[] }
  | { type: "paragraph"; text: string };

// ---------------------------------------------------------------------------
// Inline
// ---------------------------------------------------------------------------

/** Constructs nested deeper than this are left as text. */
const MAX_INLINE_DEPTH = 6;

/** Where something other than plain text could begin. */
const STOP =
  /[\\`*~_^![<>&@]|https?:\/\/|\bwww\.|(?:\/?\b[ruc]|\/user)\/(?=[A-Za-z0-9_])/gi;

const ESCAPABLE = /[!-/:-@[-`{-~]/;
const SPACE = /[\s\u200b]/;
const PUNCTUATION = /[!-/:-@[-`{-~¡¿«»‘’“”–—…、。，！？：；（）「」『』【】]/;
/** Emphasis never starts right before the first of these, or ends after the second. */
const ENDS_PHRASE = /[,.;:!?)\]}>»”’…%、。，！？：；）」』】]/;
const STARTS_PHRASE = /[([{<«“‘¿¡（「『【]/;
/** Characters a mention can't directly follow (a path, an address, a word). */
const MENTION_GLUE = /[A-Za-z0-9_/.@#=&?%+-]/;

const HOST = "([A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)*\\.[A-Za-z]{2,})";
const LEMMY_PATH_MENTION = new RegExp(`/?([cu])/([A-Za-z0-9_]+)@${HOST}`, "iy");
const LEMMY_COMMUNITY_MENTION = new RegExp(`!([A-Za-z0-9_]+)@${HOST}`, "y");
const LEMMY_USER_MENTION = new RegExp(`@([A-Za-z0-9_.-]+)@${HOST}`, "y");
// Reddit links a bare path too: r/pics/wiki/rules.
const SUBREDDIT_MENTION = /\/?r\/([A-Za-z0-9_]{2,24})((?:\/[A-Za-z0-9_-]+)*)/iy;
// `user/name` needs its slash: "clone user/repo" isn't about anyone.
const REDDITOR_MENTION = /(?:\/?u|\/user)\/([A-Za-z0-9_-]{2,}[A-Za-z0-9_])/iy;

const ENTITY = /&(?:#\d{1,7}|#x[0-9a-f]{1,6}|[a-z][a-z0-9]{1,31});/iy;
const AUTOLINK =
  /<(https?:\/\/[^\s<>]+|mailto:[^\s<>]+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+)>/iy;
const BARE_URL = /(?:https?:\/\/|www\.)[^\s<>"`]+/iy;
const FOOTNOTE = /\[\^([^\]\s]+)\]/y;
/** Reddit's older spoiler links: `[label](/s "hidden")`, `[hidden](#s)`. */
const SPOILER_LINK = /^[/#](?:s|sp|spoilers?)$/i;

/** A run of `*`, `_` or `~~` waiting for its match. */
interface Delimiter {
  ch: string;
  count: number;
  /** The run's length as typed (CommonMark's rule of three uses it). */
  length: number;
  open: boolean;
  close: boolean;
  /** Could start or end emphasis, though CommonMark says no: {@link pairLoose}. */
  early: boolean;
  late: boolean;
}
type Item = InlineToken | Delimiter;
const isDelimiter = (x: Item): x is Delimiter => "ch" in x;

function matchAt(re: RegExp, src: string, at: number): RegExpExecArray | null {
  re.lastIndex = at;
  return re.exec(src);
}

export const unescapeMarks = (s: string) =>
  s.replace(/\\([!-/:-@[-`{-~])/g, "$1");

/** Plain text of tokens: what `content` holds. */
function plain(tokens: InlineToken[]): string {
  let out = "";
  for (const t of tokens) out += t.content;
  return out;
}

/** A token over `children`, which are kept only when they aren't plain text. */
function wrap(
  type: "bold" | "italic" | "strike" | "superscript" | "spoiler",
  children: InlineToken[],
): InlineToken {
  const simple = children.every((c) => c.type === "text");
  return {
    type,
    content: plain(children),
    ...(simple ? null : { children }),
  };
}

/**
 * Where each `open` in `src` closes, by index. One pass up front, so a wall
 * of unclosed brackets doesn't search the rest of the text from every one.
 */
function pairUp(
  src: string,
  open: string,
  close: string,
): (at: number) => number {
  let pairs: Map<number, number> | null = null;
  return (at) => {
    if (!pairs) {
      pairs = new Map();
      const waiting: number[] = [];
      for (let i = 0; i < src.length; i++) {
        const c = src[i];
        if (c === "\\") i++;
        else if (c === "`" && open === "[") {
          const past = codeSpanEnd(src, i);
          if (past) i = past - 1;
        } else if (c === open) waiting.push(i);
        else if (c === close && waiting.length) pairs.set(waiting.pop()!, i);
      }
    }
    return pairs.get(at) ?? -1;
  };
}

/** Just past the code span opening at `at`, or 0 when it never closes. */
function codeSpanEnd(src: string, at: number): number {
  let n = 0;
  while (src[at + n] === "`") n++;
  let i = at + n;
  while ((i = src.indexOf("`", i)) >= 0) {
    let k = 0;
    while (src[i + k] === "`") k++;
    if (k === n) return i + k;
    i += k;
  }
  return 0;
}

interface Destination {
  url: string;
  title?: string;
  /** Just past the closing `)`. */
  end: number;
}

/**
 * `(url "title")` at `at`: the URL may hold balanced parentheses
 * (`…/Foo_(bar)`) or be wrapped in `<…>`. Falls back to everything up to the
 * closing `)`, since both sites accept a URL typed with a space in it.
 */
function parseDestination(
  src: string,
  at: number,
  closingParen: (at: number) => number,
): Destination | null {
  if (src[at] !== "(") return null;
  const skipSpace = (i: number) => {
    while (i < src.length && SPACE.test(src[i])) i++;
    return i;
  };
  let i = skipSpace(at + 1);
  let raw: string | null = null;
  if (src[i] === "<") {
    const end = src.indexOf(">", i);
    if (end > 0) {
      raw = src.slice(i + 1, end);
      i = end + 1;
    }
  } else {
    const from = i;
    for (let depth = 0; i < src.length; i++) {
      const c = src[i];
      if (SPACE.test(c) || (c === ")" && depth === 0)) break;
      if (c === "\\") i++;
      else if (c === "(") depth++;
      else if (c === ")") depth--;
    }
    raw = src.slice(from, i);
  }
  if (raw !== null) {
    i = skipSpace(i);
    let title: string | undefined;
    const quote = src[i];
    if (quote === '"' || quote === "'" || quote === "(") {
      const closer = quote === "(" ? ")" : quote;
      let j = i + 1;
      while (j < src.length && src[j] !== closer) j += src[j] === "\\" ? 2 : 1;
      if (j < src.length) {
        title = unescapeMarks(src.slice(i + 1, j));
        i = skipSpace(j + 1);
      }
    }
    if (src[i] === ")") return { url: cleanUrl(raw), title, end: i + 1 };
  }
  let close = closingParen(at);
  if (close < 0) close = src.indexOf(")", at);
  if (close < 0) return null;
  const inner = src.slice(at + 1, close).trim();
  if (inner.includes("\n")) return null;
  const m = /^(.*?)\s+(["'])(.*)\2$/.exec(inner);
  return {
    url: cleanUrl(m ? m[1] : inner),
    title: m?.[3],
    end: close + 1,
  };
}

/** Reddit's editor escapes the underscores in URLs too. */
function cleanUrl(raw: string): string {
  return unescapeMarks(raw.trim()).replace(/&amp;/g, "&").replace(/\s/g, "%20");
}

/** Drop what belongs to the sentence, not the URL: `.`, `)`, `**`… */
function trimBareUrl(raw: string): string {
  const count = (s: string, c: string) => s.split(c).length - 1;
  let url = raw;
  for (;;) {
    let next = url.replace(/[.,;:!?'*~_\\]+$/, "");
    if (next.endsWith(")") && count(next, "(") < count(next, ")"))
      next = next.slice(0, -1);
    if (next.endsWith("]") && count(next, "[") < count(next, "]"))
      next = next.slice(0, -1);
    if (next === url) return url;
    url = next;
  }
}

function imageToken(alt: string, dest: Destination): InlineToken {
  const { url, title } = dest;
  // Lemmy marks custom emoji with a `"emoji <shortcode>"` title.
  if (title && /^emoji(\s|$)/i.test(title))
    return {
      type: "emoji",
      content: alt || title.replace(/^emoji\s*/i, ""),
      url,
    };
  if (/^emote$/i.test(alt) && /^https?:/i.test(url))
    return { type: "emoji", content: title || fileName(url) || "emote", url };
  // Reddit's bare media ids, for text nothing has resolved.
  const giphy = /^giphy\|([^|]+)/.exec(url);
  if (giphy)
    return { type: "image", content: alt, url: giphyImageUrl(giphy[1]) };
  const emote = /^emote\|(?:.*\|)?([^|]+)$/.exec(url);
  if (emote)
    return {
      type: "text",
      content: `:${/^\d+$/.test(emote[1]) ? "emote" : emote[1]}:`,
    };
  // `![img](id "caption")`: the caption is what describes the picture.
  const label = /^(?:img|image)$/i.test(alt) ? (title ?? "") : alt;
  return { type: "image", content: label, url: directImageUrl(url) ?? url };
}

/** "sob" from `…/free_emotes_pack/sob.gif?s=1`. */
function fileName(url: string): string {
  const m = /\/([^/?#]+?)(?:\.[a-z0-9]+)?(?:[?#].*)?$/i.exec(url);
  return m && /^https?:\/\/[^/]+\//i.test(url) ? m[1] : "";
}

/**
 * One pass over `src`: leaf tokens and still-unpaired emphasis runs, which
 * {@link pairEmphasis} then nests. Links and spoilers recurse on their text.
 */
function scan(src: string, depth: number, inLink: boolean): Item[] {
  const items: Item[] = [];
  let text = "";
  const push = (...added: Item[]) => {
    if (text) items.push({ type: "text", content: text });
    text = "";
    items.push(...added);
  };
  const nested = (s: string, link = inLink) => inlineTokens(s, depth + 1, link);
  const closingBracket = pairUp(src, "[", "]");
  const closingParen = pairUp(src, "(", ")");
  /** The `(url "title")` after the label whose `]` is at `close`. */
  const destination = (close: number) =>
    close < 0 ? null : parseDestination(src, close + 1, closingParen);

  /** Read the construct at `i`. Returns where it ends, or 0 for "just text". */
  const take = (i: number, stop: string): number => {
    switch (src[i]) {
      case "\\": {
        const next = src[i + 1];
        if (!next || !ESCAPABLE.test(next)) return 0;
        text += next;
        return i + 2;
      }
      case "&": {
        const m = matchAt(ENTITY, src, i);
        const char = m ? decode(m[0]) : "";
        if (!m || char === m[0]) return 0;
        text += char;
        return i + m[0].length;
      }
      case "`": {
        const end = codeSpanEnd(src, i);
        let fence = 1;
        while (src[i + fence] === "`") fence++;
        if (!end) {
          text += src.slice(i, i + fence);
          return i + fence;
        }
        let code = src.slice(i + fence, end - fence).replace(/\n/g, " ");
        // `` ` `` : one space each side lets a span hold a backtick.
        if (/^ .*\S.* $/.test(code)) code = code.slice(1, -1);
        push({ type: "code", content: code });
        return end;
      }
      case "*":
      case "_":
      case "~": {
        const ch = src[i];
        let n = 1;
        while (src[i + n] === ch) n++;
        if (ch === "~" && n !== 2) {
          text += src.slice(i, i + n);
          return i + n;
        }
        const before = src[i - 1] ?? " ";
        const after = src[i + n] ?? " ";
        const left =
          !SPACE.test(after) &&
          (!PUNCTUATION.test(after) ||
            SPACE.test(before) ||
            PUNCTUATION.test(before));
        const right =
          !SPACE.test(before) &&
          (!PUNCTUATION.test(before) ||
            SPACE.test(after) ||
            PUNCTUATION.test(after));
        // `_` works only at the edges of a word, so snake_case stays whole.
        const word = ch === "_";
        const blank = SPACE.test(before) || SPACE.test(after);
        push({
          ch,
          count: n,
          length: n,
          open: left && (!word || !right || PUNCTUATION.test(before)),
          close: right && (!word || !left || PUNCTUATION.test(after)),
          early: !word && !blank && !left && !ENDS_PHRASE.test(after),
          late: !word && !blank && !right && !STARTS_PHRASE.test(before),
        });
        return i + n;
      }
      case ">": {
        if (src[i + 1] !== "!") return 0;
        const end = src.indexOf("!<", i + 2);
        const hidden = end < 0 ? "" : src.slice(i + 2, end).trim();
        if (!hidden) return 0;
        push(wrap("spoiler", nested(hidden)));
        return end + 2;
      }
      case "^":
        return takeSuperscript(i);
      case "!": {
        if (src[i + 1] !== "[")
          return takeMention(i, LEMMY_COMMUNITY_MENTION, "c");
        const close = closingBracket(i + 1);
        const dest = destination(close);
        if (!dest) return 0;
        push(imageToken(unescapeMarks(src.slice(i + 2, close)), dest));
        return dest.end;
      }
      case "@":
        return takeMention(i, LEMMY_USER_MENTION, "u");
      case "[":
        return takeLink(i);
      case "<": {
        const m = inLink ? null : matchAt(AUTOLINK, src, i);
        if (!m) return 0;
        const url = cleanUrl(m[1]);
        push({
          type: "link",
          content: m[1].replace(/^mailto:/i, ""),
          url: /^(?:https?|mailto):/i.test(url) ? url : `mailto:${url}`,
        });
        return i + m[0].length;
      }
      default:
        return /^(?:http|www)/i.test(stop) ? takeUrl(i) : takePathMention(i);
    }
  };

  const takeUrl = (i: number): number => {
    const m = inLink ? null : matchAt(BARE_URL, src, i);
    const raw = m ? trimBareUrl(m[0]) : "";
    if (!/^(?:https?:\/\/|www\.)[^/.]/i.test(raw)) return 0;
    const url = cleanUrl(raw);
    push({ type: "link", content: url, url: absoluteLinkUrl(url) });
    return i + raw.length;
  };

  const boundary = (i: number) =>
    !inLink && (i === 0 || !MENTION_GLUE.test(src[i - 1]));

  /** `!name@host` / `@name@host`. */
  const takeMention = (i: number, re: RegExp, path: "c" | "u"): number => {
    const m = boundary(i) ? matchAt(re, src, i) : null;
    if (!m) return 0;
    push({
      type: "link",
      content: m[0],
      url: `https://${m[2].toLowerCase()}/${path}/${m[1]}`,
    });
    return i + m[0].length;
  };

  /** `r/name`, `/u/name`, `/c/name@host`. */
  const takePathMention = (i: number): number => {
    if (!boundary(i)) return 0;
    const m =
      matchAt(LEMMY_PATH_MENTION, src, i) ??
      matchAt(SUBREDDIT_MENTION, src, i) ??
      matchAt(REDDITOR_MENTION, src, i);
    if (!m) return 0;
    push({ type: "link", content: m[0], url: absoluteLinkUrl(m[0]) });
    return i + m[0].length;
  };

  const takeLink = (i: number): number => {
    const note = matchAt(FOOTNOTE, src, i);
    if (note) {
      push({ type: "superscript", content: note[1] });
      return i + note[0].length;
    }
    if (inLink) return 0;
    const close = closingBracket(i);
    const dest = destination(close);
    if (!dest) return 0;
    const label = src.slice(i + 1, close);
    if (SPOILER_LINK.test(dest.url)) {
      if (dest.title) push(...nested(label ? `${label} ` : ""));
      push(wrap("spoiler", nested(dest.title ?? label)));
      return dest.end;
    }
    // `[text](#here)`: nowhere to go in an app, so just the text. An empty
    // one is a hook for a subreddit's stylesheet (comment faces).
    if (!dest.url || dest.url.startsWith("#")) {
      push(...nested(label));
      return dest.end;
    }
    const url = absoluteLinkUrl(dest.url);
    if (!label.trim()) {
      if (/^https?:/i.test(dest.url)) push({ type: "link", content: url, url });
      return dest.end;
    }
    const children = nested(label, true);
    const simple = children.every((c) => c.type === "text");
    push({
      type: "link",
      content: plain(children),
      url,
      ...(simple ? null : { children }),
    });
    return dest.end;
  };

  /** Reddit's `^word`, `^(several words)`, `^[link](url)`; Lemmy's `^word^`. */
  const takeSuperscript = (i: number): number => {
    let j = i + 1;
    while (src[j] === "^") j++;
    if (src[j] === "(") {
      const close = closingParen(j);
      if (close < 0 || !src.slice(j + 1, close).trim()) return 0;
      push(wrap("superscript", nested(src.slice(j + 1, close))));
      return close + 1;
    }
    if (src[j] === "[") {
      const dest = destination(closingBracket(j));
      if (!dest) return 0;
      push(wrap("superscript", nested(src.slice(j, dest.end))));
      return dest.end;
    }
    let word = /^[^\s^)]+/.exec(src.slice(j, j + 200))?.[0] ?? "";
    // `*see ^this*`: the closing star belongs to the emphasis around it.
    const tail = /([*_~])\1*$/.exec(word);
    if (tail && !word.slice(0, tail.index).includes(tail[1]))
      word = word.slice(0, tail.index);
    // "^_^" is a face.
    if (!/[^\s!-/:-@[-`{-~]/.test(word)) return 0;
    push(wrap("superscript", nested(word)));
    const end = j + word.length;
    return src[end] === "^" && !/[A-Za-z0-9([]/.test(src[end + 1] ?? "")
      ? end + 1
      : end;
  };

  let pos = 0;
  while (pos < src.length) {
    const m = matchAt(STOP, src, pos);
    if (!m) {
      text += src.slice(pos);
      break;
    }
    text += src.slice(pos, m.index);
    const end = take(m.index, m[0]);
    if (end > m.index) pos = end;
    else {
      text += src[m.index];
      pos = m.index + 1;
    }
  }
  push();
  return items;
}

/** Tokens at last: a run with no match is the characters that were typed. */
const settle = (items: Item[]): InlineToken[] =>
  mergeText(
    items.map((x) =>
      isDelimiter(x) ? { type: "text", content: x.ch.repeat(x.count) } : x,
    ),
  );

/** CommonMark's emphasis pairing: each closer takes the nearest opener. */
function pairEmphasis(items: Item[]): InlineToken[] {
  const out: Item[] = [];
  /** Openers in `out` per character, so a stray closer costs no search. */
  const openers: Record<string, number> = { "*": 0, _: 0, "~": 0 };
  for (const item of items) {
    if (!isDelimiter(item)) {
      out.push(item);
      continue;
    }
    while (item.close && item.count > 0 && openers[item.ch] > 0) {
      let k = out.length - 1;
      for (; k >= 0; k--) {
        const x = out[k];
        if (!isDelimiter(x) || x.ch !== item.ch || !x.open) continue;
        const ambiguous =
          (x.close || item.open) &&
          (x.length + item.length) % 3 === 0 &&
          (x.length % 3 !== 0 || item.length % 3 !== 0);
        if (!ambiguous) break;
      }
      if (k < 0) break;
      const opener = out[k] as Delimiter;
      const inside = out.splice(k + 1);
      for (const x of inside) if (isDelimiter(x) && x.open) openers[x.ch] -= 1;
      const use = opener.count >= 2 && item.count >= 2 ? 2 : 1;
      opener.count -= use;
      item.count -= use;
      if (opener.count === 0) {
        out.pop();
        openers[item.ch] -= 1;
      }
      const type =
        item.ch === "~" ? "strike" : use === 2 ? "bold" : ("italic" as const);
      out.push(wrap(type, settle(pairLoose(inside))));
    }
    if (item.count === 0) continue;
    out.push(item);
    if (item.open) openers[item.ch] += 1;
  }
  return settle(pairLoose(out));
}

/**
 * A second look at the runs CommonMark leaves over. It won't end emphasis
 * between a full stop and a letter (`**Edit:**thanks`) or start it between a
 * letter and a bracket (`word**(a)**`), but people write both all the time
 * and Reddit draws them. The two runs must be the same length as typed, and
 * one of them unmistakable, so `4*(1+2)*3` stays a sum.
 */
function pairLoose(items: Item[]): Item[] {
  if (!items.some((x) => isDelimiter(x) && (x.early || x.late))) return items;
  /** What a run can open or close, as a name the two have in common. */
  const name = (d: Delimiter, strict: boolean, loose: boolean) =>
    d.count === d.length && (strict || loose)
      ? `${strict ? "strict" : "early"} ${d.ch.repeat(d.count)}`
      : "";
  const opens = (x: Item) => (isDelimiter(x) ? name(x, x.open, x.early) : "");
  const closes = (d: Delimiter) => name(d, d.late, d.close && !d.early);
  const out: Item[] = [];
  /** Openers in `out` by name, so a run with no match costs no search. */
  const waiting = new Map<string, number>();
  const track = (x: Item, by: number) => {
    const key = opens(x);
    if (key) waiting.set(key, (waiting.get(key) ?? 0) + by);
  };
  for (const item of items) {
    const key = isDelimiter(item) ? closes(item) : "";
    if (!isDelimiter(item) || !waiting.get(key)) {
      out.push(item);
      track(item, 1);
      continue;
    }
    let k = out.length - 1;
    while (opens(out[k]) !== key) k--;
    const removed = out.splice(k);
    for (const x of removed) track(x, -1);
    let inside = settle(removed.slice(1));
    for (let n = item.count; n > 0; n -= 2) {
      const type = item.ch === "~" ? "strike" : n > 1 ? "bold" : "italic";
      inside = [wrap(type, inside)];
    }
    out.push(...inside);
  }
  return out;
}

/** Join neighbouring text and drop zero-width characters (`&#x200B;`). */
function mergeText(tokens: InlineToken[]): InlineToken[] {
  const out: InlineToken[] = [];
  for (const t of tokens) {
    const last = out[out.length - 1];
    if (t.type !== "text") {
      out.push(t);
      continue;
    }
    const content = t.content.replace(/[\u200b\u2060\ufeff]/g, "");
    if (!content) continue;
    if (last?.type === "text")
      out[out.length - 1] = { type: "text", content: last.content + content };
    else out.push({ type: "text", content });
  }
  return out;
}

function inlineTokens(
  src: string,
  depth: number,
  inLink: boolean,
): InlineToken[] {
  if (!src) return [];
  if (depth > MAX_INLINE_DEPTH) return [{ type: "text", content: src }];
  return pairEmphasis(scan(src, depth, inLink));
}

export function tokenizeInline(text: string): InlineToken[] {
  return inlineTokens(text, 0, false);
}

// ---------------------------------------------------------------------------
// Blocks
// ---------------------------------------------------------------------------

/** Quotes, lists and spoilers nested deeper than this flatten into text. */
const MAX_BLOCK_DEPTH = 8;

/** Empty, or only the invisible characters Reddit's editor pads with. */
const BLANK = /^(?:\s|\u200b|&#x200b;|&#8203;|&nbsp;|&#160;)*$/i;
const FENCE = /^ {0,3}(`{3,}|~{3,})[^`~]*$/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
/**
 * Reddit doesn't need the space, and sidebars lean on that (`###1. Be kind`).
 * One `#` could be a hashtag, so there it takes a capitalised word with more
 * after it (`#Subreddit Rules`) and no other tag on the line.
 */
const TIGHT_HEADING =
  /^ {0,3}(#{2,6}(?=[^#\s])|#(?=(?:[A-Z][a-z']*|[A-Z]+)[\s:]+\S)(?!.*\s#\w))(.*?)(?:\s*#+)?\s*$/;
const RULE = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^ {0,3}>(?!!)/;
/** On Lemmy, `>!memes@lemmy.ml` quotes a community mention. */
const QUOTED_MENTION = /^ {0,3}>![A-Za-z0-9_]+@[\w-]+\.[\w.-]+/;
const HIDDEN = /^ {0,3}>!/;
const SPOILER_OPEN = /^\s*:{3,}\s*spoiler\b\s*(.*?)[\s:]*$/i;
const SPOILER_CLOSE = /^\s*:{3,}\s*$/;
const MARKER = /^( *)([-*+]|\d{1,9}[.)])(?:([ \t]+)|$)/;
// The target has to look like one: "[Edit]: /s" is not a definition.
const REFERENCE =
  /^ {0,3}\[([^\]^][^\]]*)\]:\s*<?((?:https?:\/\/|www\.|\/[a-z]+\/)\S*?|#\S*?)>?(?:\s+["'(].*["')])?\s*$/i;

const isBlank = (line: string) => BLANK.test(line);
const indentOf = (line: string) => line.length - line.trimStart().length;
const headingOf = (line: string) =>
  HEADING.exec(line) ?? TIGHT_HEADING.exec(line);
const isQuote = (line: string) =>
  QUOTE.test(line) || (QUOTED_MENTION.test(line) && !line.includes("!<"));

/** Whether a line starts something of its own, ending the paragraph above. */
function startsBlock(line: string): boolean {
  const marker = MARKER.exec(line);
  return (
    FENCE.test(line) ||
    !!headingOf(line) ||
    RULE.test(line) ||
    isQuote(line) ||
    HIDDEN.test(line) ||
    SPOILER_OPEN.test(line) ||
    SPOILER_CLOSE.test(line) ||
    (!!marker && marker[0].length < line.trimEnd().length)
  );
}

/** Split a table row into trimmed cells, dropping the outer pipes. */
function splitRow(line: string): string[] {
  const row = line.trim().replace(/^\|/, "");
  const cells: string[] = [];
  let cell = "";
  for (let i = 0; i < row.length; i++) {
    if (row[i] === "\\" && row[i + 1] === "|") {
      cell += "|";
      i++;
    } else if (row[i] === "|") {
      cells.push(cell.trim());
      cell = "";
    } else cell += row[i];
  }
  // A closing pipe leaves an empty last cell that isn't one.
  if (cell.trim() || !row.endsWith("|")) cells.push(cell.trim());
  return cells;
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

/**
 * A line that is nothing but a picture's address becomes a picture. Reddit
 * writes its own uploads that way, with a caption as the link's text. In the
 * middle of a sentence the same URL stays a link.
 */
function pictureLine(line: string): string {
  if (!/^(?:<?https?:|\[)/i.test(line)) return line;
  const captioned = /^\[([^\][]*)\]\((https?:\/\/[^\s()<>]+)\)$/i.exec(line);
  if (captioned) {
    const url = directImageUrl(captioned[2]);
    if (!url || !isRedditImage(url)) return line;
    const alt = captioned[1] === captioned[2] ? "" : captioned[1];
    return `![${alt}](<${url}>)`;
  }
  const urls = line
    .split(/\s+/)
    .map((w) => directImageUrl(w.replace(/^<|>$/g, "")));
  return urls.every(Boolean) ? urls.map((u) => `![](<${u}>)`).join(" ") : line;
}

interface BlockContext {
  depth: number;
  inList: boolean;
  /** `[id]: url` definitions, by lower-cased id. */
  refs: Map<string, string>;
}

/** Turn `[text][id]` and `[id]` into plain links when `id` is defined. */
function resolveReferences(text: string, refs: Map<string, string>): string {
  if (!refs.size || !text.includes("[")) return text;
  return text.replace(
    /(!?\[([^\][\n]+)\])(?:\[([^\][\n]*)\]|(?![[(:]))/g,
    (whole, label: string, name: string, id?: string) => {
      const url = refs.get((id || name).toLowerCase());
      return url ? `${label}(<${url}>)` : whole;
    },
  );
}

/** Join a paragraph's lines; two trailing spaces or a `\` keep the break. */
function joinLines(lines: string[], ctx: BlockContext): string {
  let out = "";
  lines.forEach((line, i) => {
    const hard = /(?: {2,}|\\)$/.test(line) && i < lines.length - 1;
    const text = hard ? line.replace(/\\$/, "").trim() : line.trim();
    out += pictureLine(text);
    if (i < lines.length - 1) out += hard ? "\n" : " ";
  });
  return resolveReferences(out.trim(), ctx.refs);
}

/**
 * A list from `lines[i]`. An item owns the lines indented past its marker,
 * across blank ones, so sub-lists, code and second paragraphs stay inside
 * it; the list goes on for as long as markers of its kind do, spaced out or
 * not. Returns null when `lines[i]` doesn't start one.
 */
function takeList(
  lines: string[],
  from: number,
  ctx: BlockContext,
): { block: Block; next: number } | null {
  const first = MARKER.exec(lines[from]);
  if (!first || first[0].length >= lines[from].trimEnd().length) return null;
  const isOrdered = (marker: string) => /\d/.test(marker);
  const base = first[1].length;
  const ordered = isOrdered(first[2]);
  const start = ordered ? parseInt(first[2], 10) : 1;
  const items: string[][] = [];
  let content = 0;
  let i = from;
  while (i < lines.length) {
    const line = lines[i];
    const item = items[items.length - 1];
    if (isBlank(line)) {
      let j = i + 1;
      while (j < lines.length && isBlank(lines[j])) j++;
      const next = lines[j] ?? "";
      const marker = MARKER.exec(next);
      const inside = next !== "" && indentOf(next) >= base + 2;
      if (inside) item.push("");
      else if (
        !marker ||
        RULE.test(next) ||
        isOrdered(marker[2]) !== ordered ||
        marker[0].length >= next.trimEnd().length
      )
        break;
      i = j;
      continue;
    }
    const indent = indentOf(line);
    const marker = MARKER.exec(line);
    if (item && indent >= base + 2) {
      item.push(line.slice(Math.min(indent, content)));
    } else if (marker && !RULE.test(line)) {
      if (isOrdered(marker[2]) !== ordered) break;
      // "1.     code": a wide gap is the item's own indentation.
      const gap = (marker[3]?.length ?? 0) > 4 ? 1 : (marker[3]?.length ?? 1);
      content = marker[1].length + marker[2].length + gap;
      items.push([line.slice(content)]);
    } else if (item && !startsBlock(line)) {
      item.push(line.trimStart());
    } else break;
    i++;
  }
  const inner = { ...ctx, depth: ctx.depth + 1, inList: true };
  return {
    block: {
      type: "list",
      items: items.map((ls) => parseLines(ls, inner)),
      ordered,
      ...(start !== 1 ? { start } : null),
    },
    next: i,
  };
}

/**
 * A `>!` passage too long for one line: several `>!` lines (old Reddit's
 * block spoiler), or one `>!` closed by a `!<` further down. Reddit itself
 * shows some of these, but the author meant to hide them. Null when the
 * spoiler closes where the inline parser will find it.
 */
function takeHiddenLines(
  lines: string[],
  from: number,
): { inner: string[]; next: number } | null {
  const open = lines[from].replace(HIDDEN, "");
  if (open.includes("!<")) return null;
  let paragraphEnd = from + 1;
  while (paragraphEnd < lines.length && !isBlank(lines[paragraphEnd]))
    paragraphEnd++;
  let closed = -1;
  for (let j = from + 1; j < lines.length && closed < 0; j++) {
    const close = lines[j].indexOf("!<");
    const reopen = lines[j].replace(HIDDEN, "").indexOf(">!");
    // A new paragraph that hides something of its own.
    if (HIDDEN.test(lines[j]) && isBlank(lines[j - 1])) break;
    if (close >= 0 && (reopen < 0 || close < reopen)) closed = j;
    else if (reopen >= 0) break;
  }
  const end = closed < 0 ? paragraphEnd : closed + 1;
  const own = lines.slice(from + 1, end);
  if (closed >= 0 && closed < paragraphEnd && !own.some(startsBlock))
    return null;
  const inner = [open, ...own.map((l) => l.replace(HIDDEN, ""))];
  if (closed < 0) return { inner, next: end };
  const last = inner.pop()!;
  const cut = last.indexOf("!<");
  inner.push(last.slice(0, cut));
  const rest = last.slice(cut + 2);
  if (!rest.trim()) return { inner, next: end };
  // What follows the `!<` is ordinary text again.
  lines[closed] = rest;
  return { inner, next: closed };
}

function parseLines(lines: string[], ctx: BlockContext): Block[] {
  const blocks: Block[] = [];
  let para: string[] = [];
  const text = (s: string) => resolveReferences(s.trim(), ctx.refs);
  const flush = () => {
    const joined = para.length ? joinLines(para, ctx) : "";
    if (joined) blocks.push({ type: "paragraph", text: joined });
    para = [];
  };
  const nested = (inner: string[], inList = false) =>
    parseLines(inner, { ...ctx, depth: ctx.depth + 1, inList });
  const flat = ctx.depth >= MAX_BLOCK_DEPTH;

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (isBlank(line)) {
      flush();
      i++;
      continue;
    }
    if (flat) {
      para.push(line.replace(/^(?:\s*>(?!!))+/, ""));
      i++;
      continue;
    }
    // Four spaces in is code, but only where a paragraph could start: an
    // indented line of prose shouldn't end up in a code box.
    if (!para.length && !ctx.inList && indentOf(line) >= 4) {
      const code: string[] = [];
      let end = i;
      for (let j = i; j < lines.length; j++) {
        if (isBlank(lines[j])) continue;
        if (indentOf(lines[j]) < 4) break;
        end = j + 1;
      }
      while (i < end) code.push(lines[i++].slice(4));
      blocks.push({ type: "code", text: code.join("\n") });
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      flush();
      const closing = new RegExp(
        `^\\s*\\${fence[1][0]}{${fence[1].length},}\\s*$`,
      );
      const indent = indentOf(line);
      const code: string[] = [];
      i++;
      while (i < lines.length && !closing.test(lines[i])) {
        const at = Math.min(indent, indentOf(lines[i]));
        code.push(lines[i++].slice(at));
      }
      i++; // closing fence
      blocks.push({ type: "code", text: code.join("\n") });
      continue;
    }
    // A title underlined with === or ---. Only under a single short line: a
    // rule typed straight below a paragraph is a rule.
    const underline =
      para.length === 1 && para[0].length <= 120
        ? /^ {0,3}(=|-)\1{2,}\s*$/.exec(line)
        : null;
    if (underline) {
      const title = text(para[0]);
      para = [];
      blocks.push({
        type: "heading",
        level: underline[1] === "=" ? 1 : 2,
        text: title,
      });
      i++;
      continue;
    }
    const heading = headingOf(line);
    if (heading) {
      flush();
      if (heading[2])
        blocks.push({
          type: "heading",
          level: heading[1].length,
          text: text(heading[2]),
        });
      i++;
      continue;
    }
    if (RULE.test(line)) {
      flush();
      blocks.push({ type: "hr" });
      i++;
      continue;
    }
    if (isQuote(line)) {
      flush();
      const inner: string[] = [];
      while (i < lines.length && isQuote(lines[i]))
        inner.push(lines[i++].replace(/^ {0,3}> ?/, ""));
      const quoted = nested(inner);
      if (quoted.length) blocks.push({ type: "quote", blocks: quoted });
      continue;
    }
    if (HIDDEN.test(line)) {
      const hidden = takeHiddenLines(lines, i);
      if (hidden) {
        flush();
        blocks.push({
          type: "spoiler",
          title: "",
          blocks: nested(hidden.inner),
        });
        i = hidden.next;
        continue;
      }
    }
    const spoiler = SPOILER_OPEN.exec(line);
    if (spoiler) {
      flush();
      const inner: string[] = [];
      // Unclosed, it runs to the end of the text: hidden beats shown.
      for (let open = 1; ++i < lines.length; ) {
        if (SPOILER_OPEN.test(lines[i])) open++;
        else if (SPOILER_CLOSE.test(lines[i]) && --open === 0) break;
        inner.push(lines[i]);
      }
      i++;
      blocks.push({
        type: "spoiler",
        title: spoiler[1],
        blocks: nested(inner),
      });
      continue;
    }
    // Table: a header row, then a |---|---| separator, then body rows.
    if (
      line.includes("|") &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1])
    ) {
      flush();
      const cells = (row: string) => splitRow(row).map(text);
      const header = cells(line);
      const align = splitRow(lines[i + 1]).map(cellAlign);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes("|") && !isBlank(lines[i]))
        rows.push(cells(lines[i++]));
      blocks.push({ type: "table", header, align, rows });
      continue;
    }
    // "…that was in\n1984. It was": a year doesn't start a list mid-sentence.
    const list =
      para.length && /^\s*\d{4,}[.)]/.test(line)
        ? null
        : takeList(lines, i, ctx);
    if (list) {
      flush();
      blocks.push(list.block);
      i = list.next;
      continue;
    }
    para.push(line);
    i++;
  }
  flush();
  return blocks;
}

/** Collect `[id]: url` lines and blank them out. Code is left alone. */
function takeReferences(lines: string[]): Map<string, string> {
  const refs = new Map<string, string>();
  let fence = "";
  lines.forEach((line, i) => {
    const mark = FENCE.exec(line)?.[1];
    if (mark && (!fence || mark.startsWith(fence))) fence = fence ? "" : mark;
    const m = fence ? null : REFERENCE.exec(line);
    if (!m) return;
    refs.set(m[1].toLowerCase(), m[2]);
    lines[i] = "";
  });
  return refs;
}

export function parseBlocks(src: string): Block[] {
  const lines = src
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) =>
      l.includes("\t")
        ? l.replace(/^[ \t]+/, (ws) => ws.replace(/\t/g, "    "))
        : l,
    );
  const refs = src.includes("]:") ? takeReferences(lines) : new Map();
  return parseLines(lines, { depth: 0, inList: false, refs });
}

// ---------------------------------------------------------------------------
// Memory
// ---------------------------------------------------------------------------

/** Remember the last `cap` results of a pure function of a string. */
function remember<T>(cap: number, fn: (src: string) => T): (src: string) => T {
  const seen = new Map<string, T>();
  return (src) => {
    const hit = seen.get(src);
    if (hit !== undefined) {
      // Back to the young end: the oldest entry goes first.
      seen.delete(src);
      seen.set(src, hit);
      return hit;
    }
    const value = fn(src);
    seen.set(src, value);
    if (seen.size > cap) seen.delete(seen.keys().next().value as string);
    return value;
  };
}

/**
 * {@link parseBlocks} and {@link tokenizeInline} with a memory. A comment
 * row reads its body up to four times (drawing, the VoiceOver label, its
 * link and spoiler actions) and again each time it scrolls back in. The
 * results are shared: never modify them.
 */
export const blocksOf = remember(300, parseBlocks);
export const tokensOf = remember(1500, tokenizeInline);
