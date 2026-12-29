import { decode } from "html-entities";
import { HN_ORIGIN } from "./ids";

/**
 * Hacker News HTML → markdown, which is what the app draws bodies from. The
 * site writes four things: `<p>` between paragraphs, `<i>`, `<a>`, and
 * `<pre><code>`. Everything else is what someone typed, and on the site it
 * means nothing: `snake_case`, `2^8`, `**kwargs` and `#1` have to come out as
 * they went in, so markdown's own marks are escaped. (Reddit's pages go the
 * other way: their HTML was markdown once. See shredditPage's htmlToMarkdown.)
 *
 * Three habits are kept, because readers there take them the same way: `>`
 * starts a quote, `-`, `*` or `1.` a list, and backticks are code.
 */
export function hnHtmlToMarkdown(html: string): string {
  const blocks: string[] = [];
  const text = html.replace(
    /<pre\b[^>]*>([\s\S]*?)<\/pre>/gi,
    (_m, code: string) => {
      blocks.push(fence(decode(code.replace(/<[^>]+>/g, ""))));
      return `<p>\u0000${blocks.length - 1}\u0000<p>`;
    },
  );
  let out = "";
  let quoted = false;
  for (const part of text.split(/<\/?p\b[^>]*>/i)) {
    const block = /^\s*\u0000(\d+)\u0000\s*$/.exec(part);
    const para = block ? blocks[Number(block[1])] : paragraph(part);
    if (!para) continue;
    // A quote that runs over several paragraphs is one quote.
    const quote = !block && para.startsWith(">");
    if (out) out += quote && quoted ? "\n>\n" : "\n\n";
    out += para;
    quoted = quote;
  }
  return out;
}

/** Code as typed, less the two spaces that make it code on the site. */
function fence(code: string): string {
  const lines = code.replace(/^\n+|\s+$/g, "").split("\n");
  const indents = lines
    .filter((l) => l.trim())
    .map((l) => l.length - l.trimStart().length);
  const cut = Math.min(2, ...indents);
  const ticks = "`".repeat(
    Math.max(3, ...(code.match(/`+/g) ?? []).map((run) => run.length + 1)),
  );
  return `${ticks}\n${lines.map((l) => l.slice(cut)).join("\n")}\n${ticks}`;
}

function paragraph(html: string): string {
  const text = inline(html.replace(/\s+/g, " ")).trim();
  return (
    text
      // `*> like this*`: a quote someone also set in italics.
      .replace(/^\*> ?(?=\S)/, "> *")
      // A bullet, not a stray asterisk.
      .replace(/^\\\* /, "* ")
      .replace(/^#/, "\\#")
      // Three backticks on their own would swallow the rest of the comment.
      .replace(/^`{3,}(?=[^`]*$)/, (run) => run.replace(/`/g, "\\`"))
  );
}

/** Links, italics, and the text between them. */
function inline(html: string): string {
  const parts = /<a\b([^>]*)>([\s\S]*?)<\/a>|<i>([\s\S]*?)<\/i>|<[^>]+>/gi;
  let out = "";
  let from = 0;
  for (const m of html.matchAll(parts)) {
    out += typed(decode(html.slice(from, m.index)));
    from = m.index + m[0].length;
    if (m[1] !== undefined) out += link(m[1], m[2]);
    else if (m[3] !== undefined) {
      // Emphasis can't start or end on a space, so those go outside it.
      const [, lead, body, tail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(inline(m[3]))!;
      out += body ? `${lead}*${body}*${tail}` : lead + tail;
    }
  }
  return out + typed(decode(html.slice(from)));
}

function link(attrs: string, inner: string): string {
  const href = decode(/\bhref="([^"]*)"/i.exec(attrs)?.[1] ?? "").trim();
  const label = decode(inner.replace(/<[^>]+>/g, "")).trim();
  if (!href) return typed(label);
  const url = /^[a-z][a-z0-9+.-]*:/i.test(href)
    ? href
    : `${HN_ORIGIN}/${href.replace(/^\//, "")}`;
  // Bare unless the parser would trim its end off as punctuation.
  if (label === url && /^https?:\/\/[^\s<>"`]*[\w/]$/i.test(url)) return url;
  // The site cuts a long address short ("https://example.com/a-long-…"):
  // the label stays short here too.
  return `[${escapeMarks(label || url)}](<${url.replace(/>/g, "%3E")}>)`;
}

/** Text as typed, with code spans and addresses left for the parser. */
function typed(text: string): string {
  const verbatim =
    /(`+)(?!`)(?:[^`]|[^`][\s\S]*?[^`])\1(?!`)|https?:\/\/[^\s<>"`]+/gi;
  let out = "";
  let from = 0;
  for (const m of text.matchAll(verbatim)) {
    out += escapeMarks(text.slice(from, m.index)) + m[0];
    from = m.index + m[0].length;
  }
  return out + escapeMarks(text.slice(from));
}

function escapeMarks(text: string): string {
  return (
    text
      .replace(/[\\*_^[\]]/g, "\\$&")
      .replace(/~{2,}/g, (run) => run.replace(/~/g, "\\~"))
      // `&amp;` that someone typed, and a quoted "!" that isn't a spoiler.
      .replace(/&(?=#?\w+;)/g, "\\&")
      .replace(/>!/g, ">\\!")
  );
}
