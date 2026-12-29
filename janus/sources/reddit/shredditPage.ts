import { decode, encode } from "html-entities";

import type { JanusId } from "../../core/ids";
import type { Comment, LoadMoreRef, Post } from "../../core/model";
import { imageMarkdown } from "./mappers/bodyMedia";
import { flattenRedditComments } from "./mappers/comment";
import { mapPost } from "./mappers/post";
import { communityRef, rid } from "./mappers/shared";

/**
 * Last-resort Reddit reads from the HTML partials Reddit's own site is built
 * from ("shreddit", `/svc/shreddit/…`), for when the `.json` endpoints are
 * blocked. These pages are covered:
 *
 *  - A community feed page, `/svc/shreddit/community-more-posts/<sort>/
 *    ?name=<sub>`: one `<shreddit-post>` element per post plus a lazy
 *    `<faceplate-partial slot="load-after">` that carries the next page's
 *    `after` cursor.
 *  - A post's comment tree, `/svc/shreddit/comments/r/<sub>/<t3_id>`: nested
 *    `<shreddit-comment>` elements (replies sit inside their parent), "N more
 *    replies" stubs, and a top-level "more comments" partial. About a fifth
 *    of the comments are rendered inline; the rest arrive in the same
 *    response inside `<template id="deferred-comments">`, which is parsed the
 *    same way. Each stub is a form: POSTing its cursor to
 *    `/svc/shreddit/more-comments/…` answers with the missing comments in
 *    the same markup (`moreCommentsRequest`, `parseMoreCommentsPage`).
 *  - A profile page (`/user/<name>/…`) or its load-after partial
 *    (`/svc/shreddit/profiles/…`): `<shreddit-post>` and
 *    `<shreddit-profile-comment>` elements in page order.
 *
 * Unlike the search page (searchPage.ts) these carry nearly everything a
 * post needs: the `<shreddit-post>` attributes hold id, title, author,
 * subreddit, score, comment count, time, permalink, link and type; the body
 * is the full rendered HTML; images come with a width-tagged `srcset`;
 * galleries list every slide; videos carry an HLS playlist plus MP4
 * renditions. Rather than build Posts by hand, each post is turned back into
 * the raw Reddit API shape (`preview`, `media.reddit_video`, `gallery_data`
 * + `media_metadata`, `selftext_html`, …) and passed through the same
 * `mapPost` the JSON path uses. Comments go through `flattenRedditComments`
 * the same way. Only posts whose body or media couldn't be found are flagged
 * `ext.partial`.
 *
 * Parsing is a linear tag scan (`tokenize`) plus nesting counts, anchored on
 * Reddit's custom elements and data attributes, never on class names. Pure
 * and fixture-tested. When Reddit changes the markup the result is fewer or
 * no items, never a crash.
 */

const ORIGIN = "https://www.reddit.com";

// ---------------------------------------------------------------------------
// URLs
// ---------------------------------------------------------------------------

/** The feed sorts a community page offers. All six answer (checked Oct 2026). */
export type ShredditListingSort =
  | "hot"
  | "new"
  | "top"
  | "rising"
  | "controversial"
  | "best";

const LISTING_SORTS = new Set<string>([
  "hot",
  "new",
  "top",
  "rising",
  "controversial",
  "best",
]);

/**
 * One page of a community's feed. Reddit's own pages send the time window
 * upper-case (`t=WEEK`); it only matters for top and controversial. `after`
 * is the opaque cursor `parseListingPartial` returns (base64 of the last
 * post's fullname). "rising" is a single page: Reddit sends no load-after
 * partial for it. Single communities only: for r/all or a multireddit
 * (`pics+aww`) this endpoint answers 200 with an empty page shell.
 */
export function communityListingUrl(args: {
  subreddit: string;
  sort: ShredditListingSort;
  timeWindow?: string;
  after?: string;
}): string {
  const sort = LISTING_SORTS.has(args.sort) ? args.sort : "hot";
  const qs = new URLSearchParams();
  qs.set("name", args.subreddit);
  if (args.timeWindow) qs.set("t", args.timeWindow.toUpperCase());
  if (args.after) qs.set("after", args.after);
  return `${ORIGIN}/svc/shreddit/community-more-posts/${sort}/?${qs.toString()}`;
}

/** Our Reddit comment sort ids → the values Reddit's sort menu sends. */
const COMMENT_SORTS = new Map<string, string>([
  ["confidence", "CONFIDENCE"],
  ["best", "CONFIDENCE"],
  ["top", "TOP"],
  ["new", "NEW"],
  ["controversial", "CONTROVERSIAL"],
  ["old", "OLD"],
  ["qa", "QA"],
]);

/** A post's comment tree. An unknown sort falls back to Reddit's default (Best). */
export function postCommentsUrl(args: {
  subreddit: string;
  postFullname: string;
  sort?: string;
}): string {
  const id = args.postFullname.startsWith("t3_")
    ? args.postFullname
    : `t3_${args.postFullname}`;
  const sort = args.sort ? COMMENT_SORTS.get(args.sort.toLowerCase()) : "";
  const path = `/svc/shreddit/comments/r/${encodeURIComponent(args.subreddit)}/${id}`;
  return `${ORIGIN}${path}${sort ? `?sort=${sort}` : ""}`;
}

// ---------------------------------------------------------------------------
// Tag scanner
// ---------------------------------------------------------------------------

/** One start or end tag, in document order. */
interface Tag {
  /** Lower-cased element name. */
  name: string;
  /** `</name>` rather than `<name …>`. */
  close: boolean;
  /** The raw attribute source; parsed on first use by `attrs`. */
  raw: string;
  /** Offset of the `<`, and one past the `>`. */
  start: number;
  end: number;
  parsed?: Map<string, string>;
}

// A comment, or a tag whose attribute values may contain `>` inside quotes.
const TAG_RE =
  /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
const ATTR_RE = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;

/**
 * Every tag in the markup, in order. Text is skipped; script/style bodies are
 * jumped over so a `<` inside them can't open a phantom element. Templates
 * are NOT skipped: Reddit parks real content (deferred comments, comment
 * action rows) inside `<template>`.
 */
function tokenize(html: string): Tag[] {
  const out: Tag[] = [];
  const re = new RegExp(TAG_RE.source, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    if (!m[2]) continue; // <!-- … -->
    const name = m[2].toLowerCase();
    const close = m[1] === "/";
    out.push({
      name,
      close,
      raw: m[3],
      start: m.index,
      end: m.index + m[0].length,
    });
    if (!close && (name === "script" || name === "style")) {
      const stop = html.indexOf(`</${name}`, re.lastIndex);
      re.lastIndex = stop < 0 ? html.length : stop;
    }
  }
  return out;
}

/** A tag's attributes: names lower-cased (`thingId` → `thingid`), values decoded. */
function attrs(tag: Tag): Map<string, string> {
  if (!tag.parsed) {
    const out = new Map<string, string>();
    for (const m of tag.raw.matchAll(ATTR_RE)) {
      const key = m[1].toLowerCase();
      if (!out.has(key)) out.set(key, decode(m[2] ?? m[3] ?? m[4] ?? ""));
    }
    tag.parsed = out;
  }
  return tag.parsed;
}

const attr = (tag: Tag, name: string) => attrs(tag).get(name);
const has = (tag: Tag, name: string) => attrs(tag).has(name);

/** First start tag in `tags[from, to)` matching `pred`, or -1. */
function find(
  tags: Tag[],
  from: number,
  to: number,
  pred: (t: Tag) => boolean,
): number {
  for (let i = Math.max(0, from); i < Math.min(to, tags.length); i++)
    if (!tags[i].close && pred(tags[i])) return i;
  return -1;
}

const named = (name: string) => (t: Tag) => t.name === name;

/**
 * The index of the tag closing `tags[open]` (same-name nesting counted),
 * searching no further than `to`, or -1 when it doesn't close in range.
 * `stop` ends the search early (a comment body must not run into the next
 * comment even if Reddit leaves a div open).
 */
function closeOf(
  tags: Tag[],
  open: number,
  to = tags.length,
  stop?: (t: Tag) => boolean,
): number {
  const name = tags[open].name;
  let depth = 0;
  for (let i = open; i < Math.min(to, tags.length); i++) {
    const t = tags[i];
    if (i > open && stop?.(t)) return -1;
    if (t.name !== name) continue;
    depth += t.close ? -1 : 1;
    if (depth === 0) return i;
  }
  return -1;
}

/** The markup between an element's start and end tags. */
function inner(html: string, tags: Tag[], open: number, close: number) {
  return html.slice(tags[open].end, tags[close].start);
}

/** Visible text of a fragment, whitespace collapsed. */
function textOf(fragment: string): string {
  return decode(fragment.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

const int = (s?: string): number | undefined => {
  const n = s ? parseInt(s, 10) : NaN;
  return Number.isFinite(n) ? n : undefined;
};

/**
 * Reddit's timestamps (`2026-10-27T14:56:55.775000+0000`) as epoch ms.
 * Microseconds and a colon-less offset aren't ISO, so normalise first rather
 * than trust each JS engine's lenient parsing. NaN when unrecognised.
 */
function parseTime(ts?: string): number {
  const m =
    /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d+))?(Z|[+-]\d\d:?\d\d)?$/.exec(
      ts?.trim() ?? "",
    );
  if (!m) return NaN;
  const ms = (m[2] ?? "").padEnd(3, "0").slice(0, 3);
  let zone = m[3] ?? "Z";
  if (zone !== "Z" && !zone.includes(":"))
    zone = `${zone.slice(0, 3)}:${zone.slice(3)}`;
  return Date.parse(`${m[1]}.${ms}${zone}`);
}

function json(s?: string): any {
  if (!s) return undefined;
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// HTML → Markdown
// ---------------------------------------------------------------------------

/**
 * Reddit's rendered body HTML back into Markdown-flavoured text. The app
 * renders `RichText.text` as Markdown, and the JSON path fills it with the
 * author's Markdown source, so links, emphasis, lists, quotes, headings,
 * code, spoilers, tables and images are rebuilt rather than flattened.
 */
export function htmlToMarkdown(html: string): string {
  const fences: string[] = [];
  let s = html.replace(
    /<pre\b[^>]*>([\s\S]*?)<\/pre>/gi,
    (_m, code: string) => {
      const body = decode(code.replace(/<[^>]+>/g, "")).replace(
        /^\n+|\s+$/g,
        "",
      );
      fences.push("```\n" + body + "\n```");
      return `\u0000${fences.length - 1}\u0000`;
    },
  );
  // Source indentation and line breaks are not content (outside <pre>).
  s = convert(s.replace(/\s+/g, " "));
  s = decode(s.replace(/<[^>]+>/g, ""));
  s = s
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .replace(/\u0000(\d+)\u0000/g, (_m, i) => `\n\n${fences[Number(i)]}\n\n`);
  return s.replace(/\n{3,}/g, "\n\n").trim();
}

/** Tag-level rewrites for `htmlToMarkdown` (no whitespace collapse, no decode). */
function convert(html: string): string {
  let s = html;
  // Innermost quote first, so nested quotes stack their `> `.
  const quote =
    /<blockquote\b[^>]*>((?:(?!<blockquote\b)[\s\S])*?)<\/blockquote>/i;
  for (let n = 0; n < 50 && quote.test(s); n++)
    s = s.replace(quote, (_m, body: string) => {
      const lines = convert(body)
        .replace(/<[^>]+>/g, "")
        .split("\n")
        .map((l) => l.trim())
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim()
        .split("\n")
        .map((l) => (l ? `> ${l}` : ">"));
      return `\n\n${lines.join("\n")}\n\n`;
    });
  s = s.replace(/<table\b[^>]*>([\s\S]*?)<\/table>/gi, (_m, body: string) =>
    tableMarkdown(body),
  );
  // A list item's single paragraph is just the item (tight list).
  s = s
    .replace(/(<li\b[^>]*>)\s*<p\b[^>]*>/gi, "$1")
    .replace(/<\/p>\s*(<\/li>)/gi, "$1");
  s = s
    .replace(
      /<shreddit-spoiler\b[^>]*>([\s\S]*?)<\/shreddit-spoiler>/gi,
      ">!$1!<",
    )
    .replace(
      /<span\b[^>]*class="[^"]*md-spoiler-text[^"]*"[^>]*>([\s\S]*?)<\/span>/gi,
      ">!$1!<",
    )
    .replace(/\s*<img\b[^>]*>\s*/gi, (tag) => {
      const src = (/\ssrc="([^"]*)"/i.exec(tag) ??
        /\sdata-lazy-src="([^"]*)"/i.exec(tag))?.[1];
      return src ? ` ${imageMarkdown(src)} ` : " ";
    })
    .replace(
      /<a\b([^>]*)>([\s\S]*?)<\/a>/gi,
      (_m, at: string, body: string) => {
        const href = /\shref="([^"]*)"/i.exec(` ${at}`)?.[1];
        const label = body.replace(/<[^>]+>/g, "").trim();
        if (!href) return label;
        // `[](#mug1)` is a comment-face hook, not a bare link: keep the syntax.
        if (!label) return /^https?:\/\//.test(href) ? href : `[](${href})`;
        // A picture that opens itself.
        if (/^!\[[^\]]*\]\(\S+\)$/.test(label)) return label;
        if (label === href) return href;
        return `[${label.replace(/[[\]]/g, "\\$&")}](${href})`;
      },
    )
    .replace(/<\/?(?:strong|b)\b[^>]*>/gi, "**")
    .replace(/<\/?(?:em|i)\b[^>]*>/gi, "*")
    .replace(/<\/?(?:del|s|strike)\b[^>]*>/gi, "~~")
    .replace(/<\/?code\b[^>]*>/gi, "`")
    .replace(/<sup\b[^>]*>/gi, "^(")
    .replace(/<\/sup>/gi, ")")
    .replace(/<h([1-6])\b[^>]*>/gi, (_m, n: string) => {
      return `\n\n${"#".repeat(Number(n))} `;
    })
    .replace(/<hr\b[^>]*>/gi, "\n\n---\n\n")
    .replace(/<br\b[^>]*>/gi, "\n")
    .replace(/<ol\b[^>]*>([\s\S]*?)<\/ol>/gi, (_m, items: string) =>
      items.replace(/<li\b[^>]*>/gi, "\n1. "),
    )
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/?(?:p|div|ul|ol|figure|figcaption|h[1-6])\b[^>]*>/gi, "\n\n");
  return s;
}

/** A table's rows as Markdown: Reddit's always have a header row. */
function tableMarkdown(html: string): string {
  const rows = [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((row) =>
    [...row[1].matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((cell) =>
      convert(cell[1])
        .replace(/<[^>]+>/g, "")
        .replace(/\s+/g, " ")
        .replace(/\|/g, "\\|")
        .trim(),
    ),
  );
  const [head, ...rest] = rows.filter((r) => r.length);
  if (!head) return "";
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  return `\n\n${[line(head), line(head.map(() => "---")), ...rest.map(line)].join("\n")}\n\n`;
}

/**
 * Body HTML as handed to the app: the rtjson content minus the `<object
 * role="none">` wrappers Reddit puts around links.
 */
function cleanBody(html: string): string {
  return html.replace(/<\/?object\b[^>]*>/gi, "").trim();
}

// ---------------------------------------------------------------------------
// Community feed
// ---------------------------------------------------------------------------

interface Rendition {
  url: string;
  width: number;
}

/** `url 320w, url 640w, …` → renditions, smallest first. */
function parseSrcset(srcset?: string): Rendition[] {
  if (!srcset) return [];
  const out: Rendition[] = [];
  for (const part of srcset.split(/,\s+/)) {
    const m = /^(\S+)\s+(\d+)w$/.exec(part.trim());
    if (m && /^https:\/\//.test(m[1]))
      out.push({ url: m[1], width: Number(m[2]) });
  }
  return out.sort((a, b) => a.width - b.width);
}

/** The width/height a preview URL asks for (`?width=140&height=78`). */
function urlSize(url: string): { width?: number; height?: number } {
  return {
    width: int(/[?&]width=(\d+)/.exec(url)?.[1]),
    height: int(/[?&]height=(\d+)/.exec(url)?.[1]),
  };
}

/** An absolute https URL (Reddit's `content-href` is relative for crossposts). */
function absolute(href?: string): string | undefined {
  if (!href) return undefined;
  if (href.startsWith("/")) return `${ORIGIN}${href}`;
  return /^https?:\/\//.test(href) ? href : undefined;
}

/** The `after` value of a load-after partial's src, URL-decoded. */
function afterParam(src?: string): string | undefined {
  const raw = /[?&]after=([^&#]*)/.exec(src ?? "")?.[1];
  if (!raw) return undefined;
  try {
    return decodeURIComponent(raw);
  } catch {
    return undefined;
  }
}

/**
 * A raw API `preview.images[0]` from renditions. Reddit's feed doesn't say an
 * image post's true pixel size, so a missing source size is nominal: the
 * largest rendition's width, height from the aspect ratio. Enough for layout,
 * which only needs the ratio.
 */
function previewImage(
  renditions: Rendition[],
  aspect: number | undefined,
  full?: { url: string; width?: number; height?: number },
): any {
  const h = (w: number) => (aspect ? Math.round(w / aspect) : undefined);
  const largest = renditions[renditions.length - 1];
  const width = full?.width ?? largest?.width;
  const height = full?.height ?? (width ? h(width) : undefined);
  const url = full?.url ?? largest?.url;
  if (!url) return undefined;
  return {
    source: { url: encode(url), width, height },
    resolutions: renditions.map((r) => ({
      url: encode(r.url),
      width: r.width,
      height: h(r.width),
    })),
  };
}

/** `aspect-ratio: 1.33` from the post's media box, else undefined. */
function aspectOf(tags: Tag[], lo: number, hi: number): number | undefined {
  const box = find(tags, lo, hi, (t) => has(t, "data-aspect-ratio-container"));
  const r =
    box >= 0
      ? /aspect-ratio:\s*([\d.]+)/.exec(attr(tags[box], "style") ?? "")
      : null;
  const n = r ? Number(r[1]) : NaN;
  return n > 0 ? n : undefined;
}

/** The first `<img>` after `tags[from]`, before `to`. */
function imgAfter(tags: Tag[], from: number, to: number): Tag | undefined {
  const i = find(tags, from + 1, to, named("img"));
  return i >= 0 ? tags[i] : undefined;
}

/** A `<shreddit-player>`'s playlist, biggest MP4 rendition and poster. */
function readVideo(tags: Tag[], at: number, hi: number) {
  const p = tags[at];
  let hls = attr(p, "src");
  if (!hls || !/\.m3u8/.test(hls)) {
    const s = find(
      tags,
      at + 1,
      hi,
      (t) => t.name === "source" && /\.m3u8/.test(attr(t, "src") ?? ""),
    );
    hls = s >= 0 ? attr(tags[s], "src") : undefined;
  }
  let best: { url: string; width?: number; height?: number } | undefined;
  const perms = json(attr(p, "packaged-media-json"))?.playbackMp4s
    ?.permutations;
  if (Array.isArray(perms))
    for (const perm of perms) {
      const src = perm?.source;
      const height = src?.dimensions?.height;
      if (typeof src?.url !== "string") continue;
      if (!best || (height ?? 0) > (best.height ?? 0))
        best = { url: src.url, width: src.dimensions?.width, height };
    }
  let poster = attr(p, "poster");
  if (!poster) {
    const img = find(
      tags,
      at + 1,
      hi,
      (t) => t.name === "img" && attr(t, "slot") === "poster",
    );
    poster = img >= 0 ? attr(tags[img], "src") : undefined;
  }
  return { hls, best, poster };
}

/** A gallery's slides: renditions, true size and the full-size original. */
function readGallery(tags: Tag[], at: number, hi: number) {
  const end = closeOf(tags, at, hi);
  const to = end < 0 ? hi : end;
  const slides: {
    id: string;
    full?: string;
    width?: number;
    height?: number;
    renditions: Rendition[];
  }[] = [];
  for (let i = at + 1; i < to; i++) {
    const li = tags[i];
    if (
      li.close ||
      li.name !== "li" ||
      !/^page-\d+$/.test(attr(li, "slot") ?? "")
    )
      continue;
    const liEnd = closeOf(tags, i, to);
    const stop = liEnd < 0 ? to : liEnd;
    // The first <img> in a slide is a blurred backdrop; the slide itself is
    // the one inside <figure>.
    const fig = find(tags, i + 1, stop, named("figure"));
    const img = imgAfter(tags, fig >= 0 ? fig : i, stop);
    if (!img) continue;
    const zoom = find(tags, i + 1, stop, named("zoomable-img"));
    const full =
      zoom >= 0 ? attr(imgAfter(tags, zoom, stop) ?? img, "src") : undefined;
    const renditions = parseSrcset(
      attr(img, "srcset") ?? attr(img, "data-lazy-srcset"),
    );
    const small = attr(img, "src") ?? attr(img, "data-lazy-src");
    if (!renditions.length && small)
      renditions.push({ url: small, width: urlSize(small).width ?? 0 });
    const ref = full ?? renditions[renditions.length - 1]?.url ?? "";
    const id =
      /\/([a-z0-9]+)\.\w+(?:\?|$)/i.exec(full ?? "")?.[1] ??
      /-v0-([a-z0-9]+)\.\w+/i.exec(ref)?.[1] ??
      `slide${slides.length + 1}`;
    slides.push({
      id,
      full: full && /^https:\/\//.test(full) ? full : undefined,
      width: int(attr(img, "width")),
      height: int(attr(img, "height")),
      renditions,
    });
    if (liEnd > 0) i = liEnd;
  }
  return slides;
}

/**
 * One `<shreddit-post>` (tags `lo`..`hi`) → a Post via the raw API shape, or
 * undefined if it lacks an id, permalink or subreddit.
 */
function readPost(
  html: string,
  tags: Tag[],
  lo: number,
  hi: number,
): Post | undefined {
  const open = tags[lo];
  const a = (n: string) => attr(open, n);
  const fullname = (a("id") ?? "").toLowerCase();
  if (!/^t3_[a-z0-9]+$/.test(fullname) || has(open, "promoted"))
    return undefined;
  const permalink = a("permalink");
  const subreddit =
    a("subreddit-name") ??
    /^r\/(.+)$/.exec(a("subreddit-prefixed-name") ?? "")?.[1] ??
    /^\/r\/([^/]+)\//.exec(permalink ?? "")?.[1];
  if (!permalink || !subreddit) return undefined;

  const type = a("post-type") ?? "";
  const domain = a("domain") ?? "";
  const within = (pred: (t: Tag) => boolean) => find(tags, lo + 1, hi, pred);
  const lightbox = within(named("shreddit-media-lightbox-listener"));
  const telemetry =
    lightbox >= 0 ? json(attr(tags[lightbox], "telemetry"))?.post : undefined;
  if (telemetry?.promoted === true) return undefined;
  const created = parseTime(a("created-timestamp"));
  const ups = int(a("score")) ?? 0;
  const href = absolute(a("content-href"));

  const data: any = {
    name: fullname,
    id: fullname.slice(3),
    // mapPost decodes title, flair text and preview URLs (the API sends them
    // entity-encoded), so they go in encoded.
    title: encode(a("post-title") ?? ""),
    subreddit,
    subreddit_id: a("subreddit-id"),
    author: a("author") || "[deleted]",
    created: Number.isFinite(created) ? created / 1000 : 0,
    ups,
    score: ups,
    upvote_ratio: Number(a("upvote-ratio")) || undefined,
    num_comments: int(a("comment-count")) ?? 0,
    permalink,
    url: href ?? `${ORIGIN}${permalink}`,
    domain,
    over_18: has(open, "nsfw") || telemetry?.nsfw === true,
    spoiler: has(open, "spoiler"),
    stickied: has(open, "stickied"),
    locked: has(open, "locked"),
    archived: has(open, "archived"),
    is_self:
      type === "text" || type === "multi_media" || domain.startsWith("self."),
  };

  // Flair: `<shreddit-post-flair>` › span[style=background-color] › div[aria-label="Flair: …"].
  const flair = within(named("shreddit-post-flair"));
  const flairEnd = flair >= 0 ? closeOf(tags, flair, hi) : -1;
  if (flairEnd > 0) {
    const label = find(tags, flair, flairEnd, (t) =>
      /^Flair:/.test(attr(t, "aria-label") ?? ""),
    );
    const text =
      label >= 0
        ? (attr(tags[label], "aria-label") ?? "").replace(/^Flair:\s*/, "")
        : textOf(inner(html, tags, flair, flairEnd));
    if (text) {
      data.link_flair_text = encode(text);
      const span = find(tags, flair, flairEnd, (t) =>
        /background-color/.test(attr(t, "style") ?? ""),
      );
      if (span >= 0) {
        const s = tags[span];
        data.link_flair_background_color = /background-color:\s*([^;]+)/
          .exec(attr(s, "style") ?? "")?.[1]
          ?.trim();
        const cls = attr(s, "class") ?? "";
        if (/\btext-global-white\b/.test(cls))
          data.link_flair_text_color = "light";
        else if (/\btext-global-black\b/.test(cls))
          data.link_flair_text_color = "dark";
      }
    }
  }

  // Self text: the rtjson div inside <shreddit-post-text-body> (spoiler
  // posts wrap it in a blurred container; same div inside).
  const textBody = within(named("shreddit-post-text-body"));
  let bodyHtml: string | undefined;
  if (textBody >= 0) {
    const rt = find(
      tags,
      textBody + 1,
      hi,
      (t) =>
        t.name === "div" && /-post-rtjson-content$/.test(attr(t, "id") ?? ""),
    );
    const rtEnd = rt >= 0 ? closeOf(tags, rt, hi) : -1;
    if (rtEnd > 0)
      bodyHtml = cleanBody(inner(html, tags, rt, rtEnd)) || undefined;
  }
  if (bodyHtml) {
    data.selftext = htmlToMarkdown(bodyHtml);
    data.selftext_html = encode(bodyHtml);
  }

  const aspect = aspectOf(tags, lo + 1, hi);
  let hasMedia = false;
  const player = within(
    (t) => t.name === "shreddit-player" || t.name === "shreddit-player-2",
  );
  const carousel = within(named("gallery-carousel"));
  if (player >= 0) {
    const v = readVideo(tags, player, hi);
    if (v.hls) {
      hasMedia = true;
      data.is_video = true;
      data.post_hint = "hosted:video";
      data.media = {
        reddit_video: {
          hls_url: v.hls,
          fallback_url: v.best?.url,
          width: v.best?.width,
          height: v.best?.height,
          is_gif: false,
        },
      };
      if (v.poster) {
        const size = v.best?.width
          ? { width: v.best.width, height: v.best.height }
          : {};
        data.preview = {
          images: [previewImage([], aspect, { url: v.poster, ...size })],
        };
      }
    }
  } else if (carousel >= 0) {
    const slides = readGallery(tags, carousel, hi);
    if (slides.length) {
      hasMedia = true;
      data.is_gallery = true;
      data.gallery_data = {
        items: slides.map((s, i) => ({ media_id: s.id, id: i + 1 })),
      };
      data.media_metadata = Object.fromEntries(
        slides.map((s) => {
          const ratio = s.width && s.height ? s.width / s.height : aspect;
          const largest = s.renditions[s.renditions.length - 1];
          const p = s.renditions.map((r) => ({
            u: encode(r.url),
            x: r.width,
            y: ratio ? Math.round(r.width / ratio) : undefined,
          }));
          const src = s.full ?? largest?.url;
          return [
            s.id,
            {
              id: s.id,
              status: "valid",
              e: "Image",
              s: src
                ? {
                    u: encode(src),
                    x: s.full ? s.width : largest?.width,
                    y: s.full ? s.height : p[p.length - 1]?.y,
                  }
                : undefined,
              p,
            },
          ];
        }),
      );
    }
  } else {
    // Single image: the primary <img>'s srcset, the lightbox original.
    const primary = within(
      (t) => t.name === "img" && has(t, "data-post-media-primary"),
    );
    const zoom = within(named("zoomable-img"));
    const fullTag = zoom >= 0 ? imgAfter(tags, zoom, hi) : undefined;
    const full = fullTag ? attr(fullTag, "src") : undefined;
    if (primary >= 0 || full) {
      const img = primary >= 0 ? tags[primary] : undefined;
      const renditions = parseSrcset(img && attr(img, "srcset"));
      const small = img && attr(img, "src");
      if (!renditions.length && small)
        renditions.push({ url: small, width: urlSize(small).width ?? 0 });
      // The <img> width/height are its display box: right ratio, wrong size.
      const boxW = img ? int(attr(img, "width")) : undefined;
      const boxH = img ? int(attr(img, "height")) : undefined;
      const ratio = aspect ?? (boxW && boxH ? boxW / boxH : undefined);
      const preview = previewImage(
        renditions,
        ratio,
        full && /^https:\/\//.test(full) ? { url: full } : undefined,
      );
      if (preview) {
        hasMedia = true;
        data.post_hint = "image";
        data.preview = { images: [preview], enabled: true };
        if (full && !data.is_self) data.url = full;
      }
    } else {
      // Link posts: a small thumbnail beside the title.
      const box = within((t) => attr(t, "data-testid") === "post-thumbnail");
      const thumb = box >= 0 ? imgAfter(tags, box, hi) : undefined;
      const src = thumb && attr(thumb, "src");
      if (src && /^https:\/\//.test(src)) {
        const size = urlSize(src);
        data.preview = {
          images: [
            {
              source: { url: encode(src), ...size },
              resolutions: [{ url: encode(src), ...size }],
            },
          ],
        };
      }
    }
  }
  if (type === "link" && !data.post_hint) data.post_hint = "link";
  if (data.is_self) data.url = `${ORIGIN}${permalink}`;

  // A crosspost renders its parent's media; content-href is the parent's
  // permalink. The parent's author isn't in the markup.
  const parentPath = a("content-href") ?? "";
  const parentId = /^\/r\/([^/]+)\/comments\/([a-z0-9]+)\//i.exec(parentPath);
  if ((type === "crosspost" || has(open, "is-crosspost")) && parentId) {
    const seg = html.slice(open.end, tags[hi]?.start ?? html.length);
    const count = (label: string) =>
      int(
        new RegExp(
          `<faceplate-number[^>]*number="(\\d+)"[^>]*>\\s*</faceplate-number>\\s*${label}`,
        ).exec(seg)?.[1],
      );
    const times = [...seg.matchAll(/<faceplate-timeago[^>]*\sts="([^"]+)"/g)];
    const parentCreated = parseTime(times[1]?.[1]);
    const titleLink = find(
      tags,
      lo + 1,
      hi,
      (t) => t.name === "a" && attr(t, "href") === parentPath,
    );
    const titleEnd = titleLink >= 0 ? closeOf(tags, titleLink, hi) : -1;
    const parentTitle =
      titleEnd > 0 ? textOf(inner(html, tags, titleLink, titleEnd)) : "";
    data.crosspost_parent_list = [
      {
        name: `t3_${parentId[2].toLowerCase()}`,
        id: parentId[2].toLowerCase(),
        title: parentTitle ? encode(parentTitle) : data.title,
        subreddit: parentId[1],
        author: "[unknown]",
        permalink: parentPath,
        url: data.url,
        created: Number.isFinite(parentCreated)
          ? parentCreated / 1000
          : data.created,
        ups: count("upvotes?") ?? 0,
        num_comments: count("comments?") ?? 0,
        over_18: data.over_18,
        post_hint: data.post_hint,
        is_video: data.is_video,
        is_gallery: data.is_gallery,
        preview: data.preview,
        media: data.media,
        gallery_data: data.gallery_data,
        media_metadata: data.media_metadata,
      },
    ];
  }

  const post = mapPost({ kind: "t3", data });
  // Nothing in the markup says how you voted or whether you saved it.
  post.ext = { ...post.ext, source: "reddit", viewerUnknown: true };
  // Complete when we found a body or the media we were looking for; a link
  // post is its link. (Title-only text posts land here too: the feed can't
  // tell "no body" from "body not sent".)
  const complete = !!bodyHtml || hasMedia || (!data.is_self && type === "link");
  if (!complete) post.ext = { ...post.ext, source: "reddit", partial: true };
  if (post.ext.source === "reddit" && post.ext.crossPost)
    post.ext.crossPost.ext = {
      ...post.ext.crossPost.ext,
      source: "reddit",
      partial: true,
    };
  return post;
}

/**
 * One community feed page: its posts in order (promoted posts skipped) and
 * the cursor for the next page. The cursor comes from the load-after
 * partial; failing that, from the last post's `more-posts-cursor` (same
 * value, minus base64 padding).
 */
export function parseListingPartial(html: string): {
  items: Post[];
  after?: string;
  /**
   * The load-after partial's path (`/svc/shreddit/…?after=…`): the next page
   * of whatever listing this was. A full web page (home, a multi, a profile)
   * pages through these too.
   */
  next?: string;
} {
  const items: Post[] = [];
  let after: string | undefined;
  let next: string | undefined;
  try {
    const tags = tokenize(html);
    const seen = new Set<string>();
    let lastCursor: string | undefined;
    for (let i = 0; i < tags.length; i++) {
      const t = tags[i];
      if (t.close) continue;
      if (t.name === "faceplate-partial" && attr(t, "slot") === "load-after") {
        const src = attr(t, "src");
        after = afterParam(src) ?? after;
        if (src?.startsWith("/svc/shreddit/")) next = src;
      }
      if (t.name !== "shreddit-post") continue;
      let end = closeOf(tags, i);
      if (end < 0) {
        const next = find(tags, i + 1, tags.length, named("shreddit-post"));
        end = next < 0 ? tags.length - 1 : next - 1;
      }
      lastCursor = attr(t, "more-posts-cursor") || lastCursor;
      try {
        const post = readPost(html, tags, i, end);
        if (post && !seen.has(post.id)) {
          seen.add(post.id);
          items.push(post);
        }
      } catch {
        /* one odd post shouldn't sink the page */
      }
      i = end;
    }
    if (!after && lastCursor)
      after = lastCursor + "=".repeat((4 - (lastCursor.length % 4)) % 4);
  } catch {
    /* return what we have */
  }
  return { items, after, next };
}

// ---------------------------------------------------------------------------
// Comments
// ---------------------------------------------------------------------------

/**
 * One "N more replies" / "more comments" stub: a `<faceplate-partial
 * method="post">` whose hidden `cursor` input the site POSTs to its `src`.
 */
interface Stub {
  /** The partial's src, a `/svc/shreddit/more-comments/…` path. */
  src?: string;
  cursor?: string;
  /** The count the stub shows ("21 more replies"); 0 when it shows none. */
  count: number;
  /** `startingDepth` from the src: where the loaded comments start. */
  depth?: number;
  /** The "more comments" stub after the last root comment. */
  topLevel: boolean;
}

/** One `<shreddit-comment>` as scanned, before mapping. */
interface Scanned {
  open: Tag;
  /** Unique fullname (deleted comments all say `t1_deleted`; see below). */
  fullname: string;
  depth?: number;
  /** The `parentId` attribute: set on replies, absent on top-level comments. */
  parentAttr?: string;
  children: Scanned[];
  bodyHtml?: string;
  scoreHidden?: boolean;
  vote?: string;
  op?: boolean;
  stickied?: boolean;
  distinguished?: "moderator" | "admin";
  deleted?: boolean;
  /** The "N more replies" stubs directly under this comment. */
  stubs: Stub[];
  /** Sum of their counts. */
  more: number;
}

/** A comment tree page or more-comments response, as scanned. */
interface Scan {
  roots: Scanned[];
  all: Scanned[];
  /** Every nested stub's count, summed. */
  more: number;
  /** The "more comments" stub, when Reddit offered one. */
  topLevel?: Stub;
  /**
   * Nested stubs outside any comment. A more-comments response puts the
   * rest of the expanded comment's replies here when it didn't send them all.
   */
  loose: Stub[];
}

/** A query parameter of a partial's src, URL-decoded. */
function param(src: string | undefined, name: string): string | undefined {
  const raw = new RegExp(`[?&]${name}=([^&#]*)`).exec(src ?? "")?.[1];
  if (raw === undefined) return undefined;
  try {
    return decodeURIComponent(raw);
  } catch {
    return undefined;
  }
}

/** The stub opened by `tags[at]`, its markup ending before `tags[to]`. */
function readStub(tags: Tag[], at: number, to: number): Stub {
  const t = tags[at];
  const src = attr(t, "src");
  const topLevel =
    attr(t, "id") === "top-level-more-comments-partial" ||
    param(src, "top-level") === "1";
  const input = find(
    tags,
    at + 1,
    to,
    (x) => x.name === "input" && attr(x, "name") === "cursor",
  );
  const num = find(tags, at + 1, to, named("faceplate-number"));
  // The top-level stub shows no number; its src says how many are left
  // (only on the first one: later pages send `rootCommentOffset` instead).
  const count =
    (num >= 0 ? int(attr(tags[num], "number")) : undefined) ??
    (topLevel ? int(param(src, "comments-remaining")) : undefined) ??
    0;
  const post = (attr(t, "method") ?? "post").toLowerCase() === "post";
  return {
    // A path on www.reddit.com, never another host.
    src: post && src && /^\/(?!\/)/.test(src) ? src : undefined,
    cursor: (input >= 0 && attr(tags[input], "value")) || undefined,
    count,
    depth: topLevel ? 0 : int(param(src, "startingDepth")),
    topLevel,
  };
}

/**
 * A stub as a LoadMoreRef: `reddit-page` when it has the src and cursor to
 * POST, else `count-only`. `depth` is used when the src doesn't say.
 */
function stubRef(stub: Stub, depth: number, count = stub.count): LoadMoreRef {
  const at = stub.depth ?? depth;
  if (stub.src && stub.cursor)
    return {
      kind: "reddit-page",
      src: stub.src,
      cursor: stub.cursor,
      missingCount: stub.count,
      depth: at,
      ...(stub.topLevel && { topLevel: true }),
    };
  return { kind: "count-only", missingCount: count, depth: at };
}

/**
 * Every `<shreddit-comment>` and more-comments stub in the markup, nested
 * the way the page nests them. Never throws: a scan cut short keeps what it
 * had.
 */
function scanComments(html: string): Scan {
  const scan: Scan = { roots: [], all: [], more: 0, loose: [] };
  try {
    const tags = tokenize(html);
    const stack: Scanned[] = [];
    const byName = new Map<string, Scanned>();
    const used = new Set<string>();
    const isComment = named("shreddit-comment");
    // Badges and the action row name their comment; fall back to nesting.
    const owner = (id?: string) => {
      const cur = stack[stack.length - 1];
      if (cur && (!id || attr(cur.open, "thingid") === id)) return cur;
      return (id && byName.get(id)) || cur;
    };

    for (let i = 0; i < tags.length; i++) {
      const t = tags[i];
      if (t.name === "shreddit-comment") {
        if (t.close) {
          stack.pop();
          continue;
        }
        let fullname = (attr(t, "thingid") ?? "").toLowerCase();
        if (!/^t1_[a-z0-9]+$/.test(fullname)) fullname = "t1_unknown";
        // Deleted comments are all `t1_deleted`; their tree position
        // (`comment-parent-positions` + `comment-position`) tells them apart.
        if (
          fullname === "t1_deleted" ||
          fullname === "t1_unknown" ||
          used.has(fullname)
        ) {
          const above = json(attr(t, "comment-parent-positions"));
          const path = [
            ...(Array.isArray(above) ? above : []),
            attr(t, "comment-position") ?? scan.all.length,
          ];
          fullname = `${fullname}_${path.join("-")}`;
          while (used.has(fullname)) fullname += "_";
        }
        used.add(fullname);
        const parentAttr = attr(t, "parentid");
        const rec: Scanned = {
          open: t,
          fullname,
          depth: int(attr(t, "depth")),
          parentAttr:
            parentAttr && /^t1_/.test(parentAttr) ? parentAttr : undefined,
          children: [],
          deleted: has(t, "is-comment-deleted") || has(t, "is-comment-removed"),
          op: has(t, "is-op"),
          distinguished: has(t, "is-admin-distinguished")
            ? "admin"
            : has(t, "is-mod-distinguished")
              ? "moderator"
              : undefined,
          stubs: [],
          more: 0,
        };
        const parent = stack[stack.length - 1];
        (parent ? parent.children : scan.roots).push(rec);
        scan.all.push(rec);
        byName.set(attr(t, "thingid") ?? fullname, rec);
        stack.push(rec);
        continue;
      }
      if (t.close) continue;
      const cur = stack[stack.length - 1];

      if (
        t.name === "div" &&
        cur &&
        cur.bodyHtml === undefined &&
        attr(t, "slot") === "comment"
      ) {
        const end = closeOf(tags, i, tags.length, isComment);
        if (end > 0) {
          const rt = find(
            tags,
            i + 1,
            end,
            (d) =>
              d.name === "div" && /-rtjson-content$/.test(attr(d, "id") ?? ""),
          );
          const rtEnd = rt >= 0 ? closeOf(tags, rt, end + 1) : -1;
          cur.bodyHtml = cleanBody(
            rtEnd > 0
              ? inner(html, tags, rt, rtEnd)
              : inner(html, tags, i, end),
          );
          i = end;
        }
      } else if (t.name === "shreddit-comment-action-row") {
        const rec = owner(attr(t, "comment-id"));
        if (rec) {
          rec.scoreHidden = has(t, "is-score-hidden");
          rec.vote = attr(t, "vote-state");
        }
      } else if (t.name === "shreddit-comment-badges") {
        const rec = owner(attr(t, "thing-id"));
        if (rec) {
          rec.op = rec.op || has(t, "op");
          rec.stickied = has(t, "stickied");
          rec.deleted = rec.deleted || has(t, "deleted");
          const as = (attr(t, "distinguished-as") ?? "").toLowerCase();
          if (as === "moderator" || as === "admin") rec.distinguished = as;
        }
      } else if (
        t.name === "faceplate-partial" &&
        /\/more-comments\//.test(attr(t, "src") ?? "")
      ) {
        // An unclosed stub ends at the next comment or partial, so it can't
        // borrow another stub's cursor.
        const end = closeOf(tags, i, tags.length, isComment);
        const next = find(
          tags,
          i + 1,
          tags.length,
          (x) => isComment(x) || x.name === "faceplate-partial",
        );
        const stub = readStub(
          tags,
          i,
          end > 0 ? end : next < 0 ? tags.length : next,
        );
        if (stub.topLevel) {
          scan.topLevel = scan.topLevel ?? stub;
        } else {
          scan.more += stub.count;
          if (cur) {
            cur.stubs.push(stub);
            cur.more += stub.count;
          } else scan.loose.push(stub);
        }
        if (end > 0) i = end;
      }
    }
  } catch {
    /* map what was scanned */
  }
  return scan;
}

/**
 * A post's comment tree page → flat Comments in display order,
 * `parentId`/`depth` set the way `flattenRedditComments` sets them for the
 * JSON path, plus `more`: the total of every "N more replies" stub, i.e.
 * replies Reddit didn't send. A comment with a stub gets a `reddit-page`
 * loadMore (POST it with `moreCommentsRequest`, read the answer with
 * `parseMoreCommentsPage`), or `count-only` if the stub lacks its src or
 * cursor. `topLevel` is the "more comments" stub (further root comments),
 * as a ref; `topLevelMore` says whether there was one.
 */
export function parseCommentsPartial(
  html: string,
  postId: JanusId,
): {
  items: Comment[];
  more: number;
  topLevelMore: boolean;
  topLevel?: LoadMoreRef;
} {
  const scan = scanComments(html);
  let items: Comment[] = [];
  try {
    items = toComments(scan, postId, 0);
  } catch {
    /* no comments rather than a crash */
  }
  return {
    items,
    more: scan.more,
    topLevelMore: !!scan.topLevel,
    topLevel: scan.topLevel && stubRef(scan.topLevel, 0),
  };
}

/**
 * The POST that expands a `reddit-page` stub, the way Reddit's own page
 * sends it: the form's `cursor` plus the `csrf_token` cookie's value,
 * urlencoded, with Origin and Referer set. Logged out (Oct 2026) Reddit
 * answers without the token, the Origin/Referer or any cookie at all; the
 * redlib forks report POSTs without Origin or Referer being refused since
 * late Oct 2026, so all of it is sent. The Referer is the post's page when
 * the src names the post.
 */
export function moreCommentsRequest(
  ref: Extract<LoadMoreRef, { kind: "reddit-page" }>,
  csrfToken?: string,
): { url: string; body: string; headers: Record<string, string> } {
  const url = ref.src.startsWith(`${ORIGIN}/`)
    ? ref.src
    : `${ORIGIN}/${ref.src.replace(/^\/+/, "")}`;
  const post = /\/more-comments\/([^/?#]+)\/t3_([a-z0-9]+)/i.exec(ref.src);
  const fields: [string, string][] = [["cursor", ref.cursor]];
  if (csrfToken) fields.push(["csrf_token", csrfToken]);
  return {
    url,
    body: fields.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&"),
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Origin: ORIGIN,
      Referer: post
        ? `${ORIGIN}/r/${post[1]}/comments/${post[2].toLowerCase()}/`
        : `${ORIGIN}/`,
    },
  };
}

/**
 * The answer to a more-comments POST (`ref` is the stub that was POSTed):
 * its comments, flat, plus `rest`, whatever is still missing at the stub's
 * level: for a top-level stub the next "more comments" stub, for a nested
 * one a stub for the rest of the same comment's replies. The response's
 * roots name their parent (`parentId`, else `parent-permalink`), which is
 * on the page already, and carry their absolute depth; a comment without a
 * depth continues from `ref.depth`. Nested stubs inside the response are
 * `reddit-page` refs again.
 */
export function parseMoreCommentsPage(
  html: string,
  postId: JanusId,
  ref: LoadMoreRef,
): { items: Comment[]; rest?: LoadMoreRef } {
  const scan = scanComments(html);
  let items: Comment[] = [];
  try {
    items = toComments(scan, postId, ref.depth);
  } catch {
    /* no comments rather than a crash */
  }
  const rest =
    ref.kind === "reddit-page" && ref.topLevel ? scan.topLevel : scan.loose[0];
  return { items, rest: rest && stubRef(rest, ref.depth) };
}

/** `parseMoreCommentsPage`'s comments alone. */
export function parseMoreCommentsResponse(
  html: string,
  postId: JanusId,
  ref: LoadMoreRef,
): Comment[] {
  return parseMoreCommentsPage(html, postId, ref).items;
}

/** `/r/x/comments/y/comment/<id>/` → `t1_<id>`. */
function commentOfPermalink(permalink?: string): string | undefined {
  const m = /\/comment\/([a-z0-9]+)\/?(?:[?#]|$)/i.exec(permalink ?? "");
  return m ? `t1_${m[1].toLowerCase()}` : undefined;
}

/**
 * Scanned comments → the raw API listing shape → `flattenRedditComments`,
 * then the fields the JSON shape can't express: absolute depth and parent
 * for replies whose parent isn't on the page (more-comments pages; a
 * comment without a depth attribute continues from `baseDepth`), and the
 * stubs' loadMore refs.
 */
function toComments(scan: Scan, postId: JanusId, baseDepth: number): Comment[] {
  const raw = (r: Scanned): any => {
    const a = (n: string) => attr(r.open, n);
    const author = a("author") || "[deleted]";
    let body: string | undefined;
    let bodyHtml: string | undefined;
    if (r.deleted) {
      // Reddit's API marks these "[deleted]" (by the author) / "[removed]".
      body =
        has(r.open, "is-author-deleted") || author === "[deleted]"
          ? "[deleted]"
          : "[removed]";
    } else if (r.bodyHtml) {
      body = htmlToMarkdown(r.bodyHtml);
      bodyHtml = r.bodyHtml;
    }
    const created = parseTime(a("created"));
    const children = r.children.map(raw);
    if (r.more)
      children.push({ kind: "more", data: { count: r.more, children: [] } });
    return {
      kind: "t1",
      data: {
        name: r.fullname,
        author,
        body,
        // flattenRedditComments decodes body_html (the API sends it escaped).
        body_html: bodyHtml ? encode(bodyHtml) : undefined,
        created: Number.isFinite(created) ? created / 1000 : 0,
        ups: int(a("score")) ?? 0,
        score_hidden: !!r.scoreHidden,
        likes: r.vote === "UP" ? true : r.vote === "DOWN" ? false : null,
        is_submitter: !!r.op,
        stickied: !!r.stickied,
        distinguished: r.distinguished ?? null,
        permalink: a("permalink"),
        replies: children.length ? { data: { children } } : "",
      },
    };
  };

  const { comments } = flattenRedditComments(scan.roots.map(raw), postId);
  const byId = new Map(scan.all.map((r) => [rid("comment", r.fullname), r]));
  for (const c of comments) {
    c.ext = { ...c.ext, source: "reddit", savedUnknown: true };
    const r = byId.get(c.id);
    if (!r) continue;
    c.depth = r.depth ?? c.depth + baseDepth;
    if (!c.parentId) {
      const parent =
        r.parentAttr ?? commentOfPermalink(attr(r.open, "parent-permalink"));
      if (parent) c.parentId = rid("comment", parent);
    }
    // One stub per comment in practice. Were there two, only the first
    // could be expanded; a count-only ref still counts them all.
    const stub = r.stubs.find((s) => s.src && s.cursor) ?? r.stubs[0];
    if (stub && (r.more || (stub.src && stub.cursor)))
      c.loadMore = stubRef(stub, c.depth + 1, r.more);
  }
  return comments;
}

// ---------------------------------------------------------------------------
// Profile listings
// ---------------------------------------------------------------------------

/**
 * The subreddit a permalink is in: `/r/<sub>/…` → sub, and a profile post's
 * `/user/<name>/…` → `u_<name>`, the name the API gives it.
 */
function subredditOfPath(path?: string): string | undefined {
  const m = /^\/(r|u|user)\/([^/?#]+)\//i.exec(path ?? "");
  if (!m) return undefined;
  return m[1].toLowerCase() === "r" ? m[2] : `u_${m[2]}`;
}

/**
 * One `<shreddit-profile-comment>` (tags `lo`..`hi`) → a Comment with the
 * post and community it's on, the way getUserContent builds one from the
 * JSON listing, or undefined if it lacks an id or a post.
 */
function readProfileComment(
  html: string,
  tags: Tag[],
  lo: number,
  hi: number,
): Comment | undefined {
  const open = tags[lo];
  const fullname = (
    attr(open, "comment-id") ??
    attr(open, "data-feed-element-id") ??
    ""
  ).toLowerCase();
  if (!/^t1_[a-z0-9]+$/.test(fullname)) return undefined;
  const within = (pred: (t: Tag) => boolean) => find(tags, lo + 1, hi, pred);
  const at = (i: number, n: string) => (i >= 0 ? attr(tags[i], n) : undefined);
  // `op="true"`, or a bare attribute.
  const flag = (i: number, n: string) =>
    i >= 0 && has(tags[i], n) && at(i, n) !== "false";
  const row = within(named("shreddit-comment-action-row"));
  const menu = within(named("shreddit-overflow-menu"));
  const badges = within(named("shreddit-comment-badges"));

  const permalink = (attr(open, "href") ?? at(row, "permalink") ?? "").replace(
    /[?#].*$/,
    "",
  );
  const menuPost = (at(menu, "post-id") ?? "").toLowerCase();
  const fromPath = /\/comments\/([a-z0-9]+)\//i.exec(permalink)?.[1];
  const postFullname = /^t3_[a-z0-9]+$/.test(menuPost)
    ? menuPost
    : fromPath && `t3_${fromPath.toLowerCase()}`;
  const subreddit = subredditOfPath(permalink);
  if (!postFullname || !subreddit) return undefined;

  // Author: the menu and action row name them; else the credit line's link.
  let author = at(menu, "author-name") || at(row, "author-name");
  if (!author) {
    const info = within((t) => attr(t, "id") === `poster-info-${fullname}`);
    const link = info >= 0 ? find(tags, info + 1, hi, named("a")) : -1;
    author = /^\/user\/([^/]+)\//.exec(at(link, "href") ?? "")?.[1];
  }

  const rt = within(
    (t) => t.name === "div" && /-rtjson-content$/.test(attr(t, "id") ?? ""),
  );
  const rtEnd = rt >= 0 ? closeOf(tags, rt, hi) : -1;
  const bodyHtml =
    rtEnd > 0
      ? cleanBody(inner(html, tags, rt, rtEnd)) || undefined
      : undefined;

  // The post title: the heading's link, else the thread link's label.
  const h2 = within(named("h2"));
  const h2End = h2 >= 0 ? closeOf(tags, h2, hi) : -1;
  let title = h2End > 0 ? textOf(inner(html, tags, h2, h2End)) : "";
  if (!title) {
    const thread = within((t) => t.name === "a" && has(t, "data-ks-id"));
    title = /comment on (.+)$/.exec(at(thread, "aria-label") ?? "")?.[1] ?? "";
  }

  // The community's icon sits in the location link (absent on profile posts).
  const place = within((t) => attr(t, "data-testid") === "location-anchor");
  const placeEnd = place >= 0 ? closeOf(tags, place, hi) : -1;
  const icon =
    placeEnd > 0
      ? attr(imgAfter(tags, place, placeEnd) ?? open, "src")?.split("?")[0]
      : undefined;

  const timeago = within(named("faceplate-timeago"));
  const created = parseTime(
    at(menu, "comment-created-timestamp") ?? at(timeago, "ts"),
  );
  const as = (at(badges, "distinguished-as") ?? "").toLowerCase();
  const vote = at(row, "vote-state");
  const data = {
    name: fullname,
    author: author || "[deleted]",
    body: bodyHtml ? htmlToMarkdown(bodyHtml) : undefined,
    // flattenRedditComments decodes body_html (the API sends it escaped).
    body_html: bodyHtml ? encode(bodyHtml) : undefined,
    created: Number.isFinite(created) ? created / 1000 : 0,
    ups: int(at(row, "score")) ?? 0,
    score_hidden: flag(row, "is-score-hidden"),
    likes: vote === "UP" ? true : vote === "DOWN" ? false : null,
    is_submitter: flag(badges, "op"),
    stickied: flag(badges, "stickied"),
    distinguished: as === "admin" || as === "moderator" ? as : null,
    permalink,
    replies: "",
  };
  const [comment] = flattenRedditComments(
    [{ kind: "t1", data }],
    rid("post", postFullname),
  ).comments;
  if (!comment) return undefined;
  comment.context = {
    community: communityRef(subreddit, icon),
    postTitle: title || undefined,
  };
  return comment;
}

/**
 * A profile page (`/user/<name>/`, `/user/<name>/comments/`, …) or its
 * load-after partial (`/svc/shreddit/profiles/profile_<tab>-more-posts/…`):
 * its posts and comments in page order, and `next`, the load-after
 * partial's path, as `parseListingPartial` returns it.
 */
export function parseProfileListing(html: string): {
  items: (Post | Comment)[];
  next?: string;
} {
  const items: (Post | Comment)[] = [];
  let next: string | undefined;
  try {
    const tags = tokenize(html);
    const seen = new Set<string>();
    const isItem = (t: Tag) =>
      t.name === "shreddit-post" || t.name === "shreddit-profile-comment";
    for (let i = 0; i < tags.length; i++) {
      const t = tags[i];
      if (t.close) continue;
      if (t.name === "faceplate-partial" && attr(t, "slot") === "load-after") {
        const src = attr(t, "src");
        if (src?.startsWith("/svc/shreddit/")) next = src;
      }
      if (!isItem(t)) continue;
      let end = closeOf(tags, i);
      if (end < 0) {
        const after = find(tags, i + 1, tags.length, isItem);
        end = after < 0 ? tags.length - 1 : after - 1;
      }
      try {
        const item =
          t.name === "shreddit-post"
            ? readPost(html, tags, i, end)
            : readProfileComment(html, tags, i, end);
        if (item && !seen.has(item.id)) {
          seen.add(item.id);
          items.push(item);
        }
      } catch {
        /* one odd item shouldn't sink the page */
      }
      i = end;
    }
  } catch {
    /* return what we have */
  }
  return { items, next };
}
