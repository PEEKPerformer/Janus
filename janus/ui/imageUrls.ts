/**
 * Which links are pictures. Post and comment text is full of bare image URLs
 * (Reddit writes its own uploads that way), and a link that points straight at
 * a picture belongs in the image viewer, not the browser. Pure, so the
 * markdown parser and the link opener share one answer.
 */

const IMAGE_FILE = /\.(?:jpe?g|png|gif|webp|avif|heic|bmp)$/i;
/** Reddit's image hosts. Some of their paths carry no file extension. */
const REDDIT_IMAGES =
  /^(?:cf\.)?(?:i|preview|media|external-preview)\.redd\.it$/;
/** Pages about a picture, whose address ends in the picture's file name. */
const PAGE_PATH = /\/(?:wiki|blob)\//i;
const PAGE_HOST = /(?:^|\.)dropbox\.com$/;

function param(query: string, name: string): string | undefined {
  const m = new RegExp(`[?&]${name}=([^&]+)`, "i").exec(query);
  return m?.[1];
}

/**
 * The URL to load for a link that points at a picture, or null for any other
 * link. Usually the link itself; Reddit's `/media?url=` wrapper and Giphy's
 * pages give the picture they show. The query is kept (Reddit signs it) but
 * never counts as the file name.
 */
export function directImageUrl(raw: string): string | null {
  const url = raw.trim();
  const m = /^https?:\/\/([^/?#\s]+)([^?#\s]*)(\?[^#\s]*)?(?:#\S*)?$/i.exec(
    url,
  );
  if (!m) return null;
  const host = m[1].toLowerCase();
  const path = m[2];
  const query = m[3] ?? "";
  if (/(?:^|\.)reddit\.com$/.test(host)) {
    const inner = /^\/media\/?$/.test(path) ? param(query, "url") : undefined;
    if (!inner) return null;
    try {
      return directImageUrl(decodeURIComponent(inner));
    } catch {
      return null;
    }
  }
  if (host === "giphy.com" || host === "www.giphy.com") {
    // /gifs/some-words-<id>, /gifs/<id>, /embed/<id>: web pages.
    const id = /^\/(?:gifs|embed)\/(?:[^/]*-)?([A-Za-z0-9]+)\/?$/.exec(path);
    return id ? giphyImageUrl(id[1]) : null;
  }
  // Reddit serves some GIFs as MP4 from the same address.
  if (param(query, "format")?.toLowerCase() === "mp4") return null;
  if (REDDIT_IMAGES.test(host) && path.length > 1)
    return /\.(?:mp4|gifv)$/i.test(path) ? null : url;
  if (host === "pbs.twimg.com" && path.startsWith("/media/")) return url;
  // How a Lemmy instance passes on another's picture.
  if (/\/image_proxy$/.test(path) && param(query, "url")) return url;
  if (PAGE_HOST.test(host) || PAGE_PATH.test(path)) return null;
  return IMAGE_FILE.test(path) ? url : null;
}

/** The picture itself for a Giphy id (its page is not an image). */
export function giphyImageUrl(id: string): string {
  return `https://i.giphy.com/${id}.webp`;
}

/** Whether an image URL is one of Reddit's own uploads. */
export function isRedditImage(url: string): boolean {
  const host = /^https?:\/\/([^/?#]+)/i.exec(url)?.[1].toLowerCase() ?? "";
  return REDDIT_IMAGES.test(host);
}

/** Pictures that move, by their address. */
export function isAnimatedImage(url: string): boolean {
  return /\.gif(?:[?#]|$)/i.test(url) || /\bgiphy\.com\//i.test(url);
}

/** The picture's width in pixels, when the URL's own query states it. */
export function widthFromUrl(url: string): number | undefined {
  return Number(param(url, "width")) || undefined;
}

/** width / height, when the URL's own query states both (Reddit previews). */
export function aspectFromUrl(url: string): number | undefined {
  const w = Number(param(url, "width"));
  const h = Number(param(url, "height"));
  return w > 0 && h > 0 ? w / h : undefined;
}
