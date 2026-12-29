/**
 * The pictures inside a post's or comment's text, as ordinary markdown
 * images the renderer can draw.
 *
 * Reddit writes them its own way: `![img](<asset id>)`,
 * `![gif](giphy|<id>)`, `![img](emote|<pack>|<name>)`, with the URLs beside
 * the text in `media_metadata`. Self posts, and comments from before that,
 * hold the image's bare URL (or `[caption](url)`) on a line of its own,
 * which reddit.com draws as the picture. Left alone, the first is a chip
 * with nothing to open and the second three lines of blue URL.
 *
 * Each becomes `![alt](https://…)`: alt "gif" for something that moves,
 * "emote" for an emote (it sits in the line of text), else the caption, if
 * the author wrote one. Pure.
 */

import { decode } from "html-entities";

import type { RichText } from "../../../core/model";
import { richText } from "./shared";

/** Images on Reddit's own hosts, `cf.` being its Cloudflare copies. */
const REDDIT_IMAGE =
  /^https:\/\/(?:cf\.)?(?:i|preview|external-preview|media)\.redd\.it\/[^\s()]+$/i;
/** v.redd.it isn't matched above; these are clips an image view can't draw. */
const CLIP = /\.(?:gifv|mp4|mov|webm|m3u8)$/i;

const pathOf = (url: string) => url.split(/[?#]/)[0];

function isRedditImage(url: string): boolean {
  return REDDIT_IMAGE.test(url) && !CLIP.test(pathOf(url));
}

/** Emotes come from two asset hosts, whichever route named them. */
export function isEmoteUrl(url: string): boolean {
  return /\/emotes\/|\/asset-manager\/t5_/i.test(url);
}

/** `![alt](url)`. A bracket or space would end the markdown early. */
export function imageMarkdown(url: string, alt = ""): string {
  const safe = url
    .replace(/\(/g, "%28")
    .replace(/\)/g, "%29")
    .replace(/\s/g, "%20");
  const word = isEmoteUrl(url)
    ? "emote"
    : /\.gif$/i.test(pathOf(url))
      ? "gif"
      : alt.replace(/[[\]\n]/g, " ").trim();
  return `![${word}](${safe})`;
}

/** An asset's URL, and whether it moves. */
function assetOf(m: any): { url: string; moves: boolean } | undefined {
  const url = m?.s?.gif ?? m?.s?.u ?? m?.p?.[m.p.length - 1]?.u;
  if (typeof url !== "string" || !/^https?:\/\//.test(url)) return undefined;
  return { url: decode(url), moves: !!m.s?.gif || m.e === "AnimatedImage" };
}

/** `![img](<ref> "caption")`, where the ref isn't a URL already. */
const TOKEN = /!\[(img|gif|video)\]\((?!https?:)([^()\s]+)(?:\s+"([^"]*)")?\)/g;

function resolveToken(
  kind: string,
  ref: string,
  caption: string,
  metadata: Record<string, any>,
): string {
  const [family, name, last] = ref.split("|");
  // `giphy|<id>|downsized` is listed under `giphy|<id>`.
  const asset =
    assetOf(metadata[ref]) ??
    (family === "giphy" ? assetOf(metadata[`giphy|${name}`]) : undefined);
  if (family === "emote") {
    if (asset) return imageMarkdown(asset.url).replace(/^!\[\w*\]/, "![emote]");
    // Reddit names its own pack's ("sob"); a community's are only numbers.
    return last && !/^\d+$/.test(last) ? `:${last}:` : ":emote:";
  }
  if (family === "giphy")
    return imageMarkdown(
      asset?.url ?? `https://i.giphy.com/${name}.webp`,
      "gif",
    );
  if (kind === "video") {
    const page = metadata[ref]?.page;
    return typeof page === "string" ? `[Video](${page})` : "*[video]*";
  }
  if (!asset) return "*[image]*";
  return imageMarkdown(
    asset.url,
    asset.moves || kind === "gif" ? "gif" : caption,
  );
}

/** A line that is only an image's URL, or only a link to one. */
const BARE = /^ {0,3}(https:\/\/\S+)\s*$/;
/** How JSON writes a video inside a self post: its player page. */
const PLAYER =
  /^https:\/\/(?:www\.)?reddit\.com\/link\/\w+\/video\/\w+\/player$/;
const LINKED = /^ {0,3}\[([^\]]*)\]\((https:\/\/[^\s()]+)\)\s*$/;

function resolveLine(line: string): string {
  const bare = BARE.exec(line);
  if (bare && PLAYER.test(bare[1])) return `[Video](${bare[1]})`;
  if (bare) return isRedditImage(bare[1]) ? imageMarkdown(bare[1]) : line;
  const linked = LINKED.exec(line);
  if (linked && isRedditImage(linked[2]))
    // The link's text is the caption, unless it's the URL over again.
    return imageMarkdown(
      linked[2],
      /^https?:/.test(linked[1]) ? "" : linked[1],
    );
  return line;
}

/**
 * `markdown` with Reddit's media written as markdown images. `metadata` is
 * the thing's `media_metadata`. An asset it doesn't list (removed, still
 * processing, or a listing that leaves them out) reads "[image]".
 */
export function resolveBodyMedia(
  markdown: string,
  metadata?: Record<string, any> | null,
): string {
  let fenced = false;
  return markdown
    .split("\n")
    .map((line) => {
      if (/^\s{0,3}```/.test(line)) fenced = !fenced;
      if (fenced || /^(?: {4}|\t)/.test(line)) return line;
      return resolveLine(
        line.replace(TOKEN, (_m, kind: string, ref: string, caption = "") =>
          resolveToken(kind, ref, caption, metadata ?? {}),
        ),
      );
    })
    .join("\n");
}

/** What a token was drawn as: an image, a video's link, or just a word. */
const DRAWN = /^(?:!?\[([^\]]*)\]\(([^)]*)\)|\*\[\w+\]\*|:[^:\s]+:)/;

/**
 * The assets a body already shows, by the ref its markdown names them with,
 * in the shape of `media_metadata`. The two hold the same lines, and the
 * same text around each token, so they are read side by side.
 */
function drawnAssets(body: RichText): Record<string, any> {
  const out: Record<string, any> = {};
  const shown = body.text?.split("\n") ?? [];
  body.markdown?.split("\n").forEach((line, i) => {
    let rest = shown[i] ?? "";
    let from = 0;
    for (const m of line.matchAll(TOKEN)) {
      rest = rest.slice(m.index - from);
      const [drawn, alt, url] = DRAWN.exec(rest) ?? [];
      if (!drawn) return;
      if (url && /^https?:/.test(url))
        out[m[2]] = {
          page: url,
          // Escaped, as Reddit lists them.
          s: { [alt === "gif" ? "gif" : "u"]: url.replace(/&/g, "&amp;") },
        };
      rest = rest.slice(drawn.length);
      from = m.index + m[0].length;
    }
  });
  return out;
}

/**
 * `markdown` as it will show, when Reddit hasn't sent its assets along: the
 * ones `known` copies of the body already draw are kept, the first copy's
 * where two have one. For an edit, whose answer may leave them out or be a
 * copy from before it.
 */
export function redrawBody(
  markdown: string,
  known: readonly RichText[],
): string {
  return resolveBodyMedia(
    markdown,
    Object.assign({}, ...known.map(drawnAssets).reverse()),
  );
}

/**
 * A body with its media drawn: `text` is what's shown, `markdown` stays as
 * the author wrote it, which is what an edit has to send back.
 */
export function bodyText(
  markdown?: string | null,
  html?: string | null,
  metadata?: Record<string, any> | null,
): RichText {
  const out = richText(markdown, html);
  if (markdown) out.text = resolveBodyMedia(markdown, metadata);
  return out;
}
