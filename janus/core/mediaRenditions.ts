import type { MediaItem, MediaVariant } from "./model";

/**
 * Sized renditions of a media item, pure (no React Native): the source-side
 * tricks for asking a server for a smaller copy — Reddit's preview variants,
 * Lemmy pictrs' `?thumbnail=`, imgur's size suffix. The UI picks one per box
 * (ui/mediaSize.ts); Plane-mode packs pick a screen-sized one to store
 * ({@link packRenditionUrl}).
 */

const isHttpUrl = (url?: string | null): boolean =>
  !!url && /^https?:\/\/\S+/i.test(url.trim());

/**
 * A Lemmy instance's image proxy: `/api/v3/image_proxy?url=<encoded>`, or
 * `/api/v4/image/proxy?url=…` from Lemmy 1.0.
 */
const IMAGE_PROXY = /\/api\/v\d+\/image(?:_proxy|\/proxy)\?(?:[^#]*&)?url=/i;
/**
 * Lemmy 1.0 serves its own images here rather than at `/pictrs/image/`, and
 * takes `max_size` and `file_type`; it sends the original if asked the old way.
 */
const V4_IMAGE = /\/api\/v4\/image\//i;

/**
 * True when pictrs can be asked for a smaller copy of `url`: an image it
 * hosts, or one it serves through the instance's image proxy (how lemmy.ml
 * sends every federated image). A proxied URL whose inner URL carries its own
 * query string (`%3F`) is left alone: pictrs answers 500 to any resize of it
 * while the plain URL loads.
 */
export function isPictrsUrl(url?: string): boolean {
  if (!url) return false;
  if (IMAGE_PROXY.test(url)) return !/%3F/i.test(url);
  return /\/pictrs\/image\//i.test(url) || V4_IMAGE.test(url);
}

/** True for media that animates as an image (Reddit gallery gifs, `.gif` links). */
export function isGifMedia(media: MediaItem): boolean {
  return !!media.isGif || /\.gif(\?|$)/i.test(media.url ?? "");
}

/** Lemmy pictrs: ask the server for a `px`-wide webp rendition. */
export function pictrsSized(url: string, px: number): string {
  const [size, type] = V4_IMAGE.test(url)
    ? ["max_size", "file_type"]
    : ["thumbnail", "format"];
  const base = url
    .replace(/([?&])(thumbnail|format|max_size|file_type)=[^&]*/gi, "$1")
    .replace(/[?&]+$/, "")
    .replace(/\?&+/, "?");
  return `${base}${base.includes("?") ? "&" : "?"}${size}=${px}&${type}=webp`;
}

/**
 * The full-size URL behind a {@link pictrsSized} one (undefined for anything
 * else) — what to load when the server can't make the smaller copy.
 */
export function pictrsOriginal(url?: string): string | undefined {
  if (!isPictrsUrl(url)) return undefined;
  return /^(.*)[?&](?:thumbnail=\d+&format|max_size=\d+&file_type)=webp$/i.exec(
    url!,
  )?.[1];
}

/**
 * imgur direct images accept a size suffix on the id: `l` = 640px, `h` = 1024px.
 * Only applied to bare 5/7-char ids so an already-suffixed URL is left alone.
 */
export function imgurSized(url: string, px: number): string | undefined {
  const m =
    /^(https?:\/\/i\.imgur\.com\/)([A-Za-z0-9]{5}|[A-Za-z0-9]{7})\.(jpe?g|png)(\?.*)?$/i.exec(
      url,
    );
  if (!m) return undefined;
  const suffix = px <= 320 ? "m" : px <= 640 ? "l" : "h";
  return `${m[1]}${m[2]}${suffix}.${m[3]}`;
}

/**
 * Smallest variant at least `px` wide. When none is wide enough, the largest
 * one (a slight upscale beats a multi-MB original). Variants without a width
 * are ignored unless they're all that exists.
 */
export function pickVariant(
  variants: MediaVariant[] | undefined,
  px: number,
): MediaVariant | undefined {
  const usable = (variants ?? []).filter((v) => isHttpUrl(v.uri));
  if (!usable.length) return undefined;
  const sized = usable
    .filter((v) => typeof v.width === "number" && v.width > 0)
    .sort((a, b) => (a.width ?? 0) - (b.width ?? 0));
  if (!sized.length) return usable[usable.length - 1];
  return sized.find((v) => (v.width ?? 0) >= px) ?? sized[sized.length - 1];
}

/**
 * How wide a packed still is stored: a phone screen's worth (Reddit's
 * largest preview). Full-resolution originals ran 0.5-2 MB apiece; a
 * 1080px copy is a fraction of that and looks the same on a phone.
 */
export const PACK_IMAGE_PX = 1080;
/** The narrowest variant a pack settles for when none reaches {@link PACK_IMAGE_PX}. */
const PACK_IMAGE_MIN_PX = 640;

/**
 * The URL a Plane-mode pack downloads for a still image or gallery entry in
 * place of its original: the original itself when it's no wider than
 * {@link PACK_IMAGE_PX}, else the smallest preview at least that wide (or the
 * widest one, down to 640px), a pictrs/imgur resize, or — when the source
 * offers no smaller copy, and for animated GIFs (a still would lose the
 * animation) — the original.
 */
export function packRenditionUrl(
  media: MediaItem,
  px: number = PACK_IMAGE_PX,
): string {
  const url = media.url;
  // A GIF keeps its animation; an original no wider than the target is
  // already screen-sized.
  if (isGifMedia(media) || (media.width && media.width <= px)) return url;
  const v = pickVariant(media.variants, px);
  // A variant too small to read full-screen (a lone 108px preview) loses to
  // the original.
  if (v && (v.width ?? 0) >= Math.min(px, PACK_IMAGE_MIN_PX)) return v.uri;
  if (isPictrsUrl(url)) return pictrsSized(url, px);
  return imgurSized(url, px) ?? url;
}
