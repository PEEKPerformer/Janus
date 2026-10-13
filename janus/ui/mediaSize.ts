import { PixelRatio } from "react-native";
import type { MediaItem, MediaVariant, Post } from "../core/model";
import { isHttpUrl } from "./links";
import { peekImageAspect, rememberImageAspect } from "./imageAspectCache";

/**
 * Pick the right-sized rendition of a media item for the box it's drawn in.
 *
 * The mappers keep `thumbnailUrl` as the source's SMALLEST rendition (Reddit's
 * 108px preview, Lemmy pictrs' stored thumbnail) because Plane-mode packs cache
 * exactly `thumbnailUrl` + `url` (see app/packer.ts). Drawing that 108px file in
 * a 190pt grid column on a 3x screen is a ~5x upscale; drawing `url` instead
 * loads a multi-MB original into a scrolling list. This module picks the
 * smallest rendition that is still sharp at the target size, and hands back the
 * cached thumbnail as a progressive placeholder:
 *
 * - Reddit: the smallest `variants[]` entry with `width >= targetPx`.
 * - Lemmy pictrs (`/pictrs/image/…`): `?thumbnail=<px>&format=webp`.
 * - imgur direct images: the `l` (640) / `h` (1024) size suffix.
 * - Otherwise the original `url` (images) or the poster `thumbnailUrl` (video).
 *
 * The original `url` is itself a candidate when its width is known and it isn't
 * wildly bigger than the target (a 600px source in a 567px cell beats the
 * 320px variant). Small targets (compact thumbnails) prefer thumbnail-sized
 * renditions over the original.
 *
 * Offline, a post that's in the Plane-mode pack draws exactly what the packer
 * cached (`thumbnailUrl`, plus `url` for stills — see app/packer.ts
 * imageUrlsFor). Any other post keeps its online choice: that's the URL an
 * earlier online render put in the disk cache, so an already-sharp image isn't
 * swapped for an original that was never fetched.
 */

/** Never ask for more than this many pixels across for an in-feed rendition. */
export const MAX_SIZED_PX = 1080;

/** Targets this many device pixels across or fewer are thumbnail-sized. */
export const SMALL_TARGET_PX = 320;

/** Device pixels needed to draw `widthPt` points sharply, capped at {@link MAX_SIZED_PX}. */
export function targetPixels(
  widthPt: number,
  scale: number = PixelRatio.get(),
): number {
  if (!Number.isFinite(widthPt) || widthPt <= 0) return MAX_SIZED_PX;
  return Math.min(MAX_SIZED_PX, Math.ceil(widthPt * (scale || 1)));
}

export function isPictrsUrl(url?: string): boolean {
  return !!url && /\/pictrs\/image\//i.test(url);
}

/** True for media that animates as an image (Reddit gallery gifs, `.gif` links). */
export function isGifMedia(media: MediaItem): boolean {
  return !!media.isGif || /\.gif(\?|$)/i.test(media.url ?? "");
}

/** Lemmy pictrs: ask the server for a `px`-wide webp rendition. */
export function pictrsSized(url: string, px: number): string {
  const base = url
    .replace(/([?&])(thumbnail|format)=[^&]*/gi, "$1")
    .replace(/[?&]+$/, "")
    .replace(/\?&+/, "?");
  return `${base}${base.includes("?") ? "&" : "?"}thumbnail=${px}&format=webp`;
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

export interface SizedSource {
  /** The rendition to load. */
  uri: string;
  /** The small cached thumbnail, shown until `uri` decodes (omitted when equal). */
  placeholder?: string;
}

/**
 * The source to draw `media` at `targetPx` device pixels wide (use
 * {@link targetPixels} to convert from points). Returns undefined when the item
 * has nothing drawable (a video with no poster, a non-http url).
 */
export function gridSource(
  media: MediaItem,
  targetPx: number,
  opts: {
    /** Device is offline. */
    offline?: boolean;
    /**
     * The post is in the Plane-mode pack, so the packer's URLs (`thumbnailUrl`,
     * plus `url` for stills) are on disk. Only consulted when `offline`.
     */
    packed?: boolean;
    /** Load an un-varianted GIF's animated original instead of its still. */
    animate?: boolean;
  } = {},
): SizedSource | undefined {
  const thumb = isHttpUrl(media.thumbnailUrl) ? media.thumbnailUrl : undefined;
  const url = isHttpUrl(media.url) ? media.url : undefined;
  const px = Math.min(MAX_SIZED_PX, Math.max(1, Math.round(targetPx)));
  const small = px <= SMALL_TARGET_PX;
  const withPlaceholder = (uri: string | undefined): SizedSource | undefined =>
    uri
      ? { uri, placeholder: thumb && thumb !== uri ? thumb : undefined }
      : undefined;
  const fromPack = !!opts.offline && !!opts.packed;

  if (media.kind === "video") {
    // A poster still. Reddit gif-mp4s may carry the preview's variants.
    if (fromPack) return withPlaceholder(thumb);
    const v = pickVariant(media.variants, px);
    if (v) return withPlaceholder(v.uri);
    if (thumb && isPictrsUrl(thumb))
      return withPlaceholder(pictrsSized(thumb, px));
    return withPlaceholder(thumb);
  }

  if (media.kind !== "image" && media.kind !== "gallery") {
    return withPlaceholder(thumb ?? url);
  }

  const gif = isGifMedia(media);
  if (fromPack) {
    // Exactly the packer's files: the small cached thumbnail for small boxes
    // (and GIF stills), the cached original otherwise.
    if (small || (gif && !opts.animate)) return withPlaceholder(thumb ?? url);
    return withPlaceholder(url ?? thumb);
  }

  // The original competes with the variants when its width is known and it's
  // not wildly oversized for the box (an animated GIF original never does).
  const sourceCandidate =
    url && !gif && media.width && media.width > 0 && media.width <= px * 2
      ? [{ uri: url, width: media.width, height: media.height }]
      : [];
  const v = pickVariant(
    media.variants?.length
      ? [...media.variants, ...sourceCandidate]
      : undefined,
    px,
  );
  if (v) return withPlaceholder(v.uri);
  if (!url) return withPlaceholder(thumb);
  // A GIF without stills: the original animates (heavy in a scrolling list),
  // and pictrs would flatten it — show the cached still unless asked to animate.
  if (gif) return withPlaceholder(opts.animate ? url : (thumb ?? url));
  if (isPictrsUrl(url)) return withPlaceholder(pictrsSized(url, px));
  const imgur = imgurSized(url, px);
  if (imgur) return withPlaceholder(imgur);
  // A thumbnail-sized box never decodes a full-size original it can't use.
  if (small && thumb) return withPlaceholder(thumb);
  return withPlaceholder(url);
}

/**
 * A post that belongs in gallery mode / the Reel: it carries an image, gallery
 * or video, and is NOT a link post. Reddit attaches a preview image to link and
 * article posts; those previews are decoration, not the content, so they'd
 * fill a news feed's grid with article thumbnails (Hydra's filterNonMediaItems).
 */
export function isMediaPost(post: Post): boolean {
  if (isHttpUrl(post.externalLink)) return false;
  return post.media.some(
    (m) => m.kind === "image" || m.kind === "gallery" || m.kind === "video",
  );
}

// --- Aspect ratio --------------------------------------------------------------

/** The URL a media item's measured shape is remembered under. */
function aspectUrl(media: MediaItem): string | undefined {
  if (isHttpUrl(media.url)) return media.url;
  return isHttpUrl(media.thumbnailUrl) ? media.thumbnailUrl : undefined;
}

/** Width / height from the post data alone (undefined when it has none). */
export function knownAspectRatio(media?: MediaItem): number | undefined {
  if (!media) return undefined;
  const r = media.aspectRatio;
  if (r && Number.isFinite(r) && r > 0) return r;
  if (media.width && media.height && media.width > 0 && media.height > 0)
    return media.width / media.height;
  return undefined;
}

/**
 * Best aspect ratio for laying out `media`: the post data's, else one
 * measured on an earlier load (see imageAspectCache). Undefined = unknown —
 * callers keep their own default. Callers that re-render in place should pin
 * the result per item (a measurement landing mid-session must not resize a
 * cell that's already on screen).
 */
export function mediaAspectRatio(media?: MediaItem): number | undefined {
  if (!media) return undefined;
  return knownAspectRatio(media) ?? peekImageAspect(aspectUrl(media));
}

/**
 * expo-image `onLoad` handler that remembers the decoded size for `media`,
 * or undefined when the post data already knows its shape (nothing to learn,
 * no write churn while scrolling). Sized renditions keep the original's
 * proportions, so measuring whichever one loaded is fine.
 */
export function measureAspectOnLoad(
  media?: MediaItem,
): ((e: { source?: { width?: number; height?: number } }) => void) | undefined {
  if (!media || knownAspectRatio(media) !== undefined) return undefined;
  if (media.kind !== "image" && media.kind !== "gallery") return undefined;
  const url = aspectUrl(media);
  if (!url) return undefined;
  return (e) => rememberImageAspect(url, e?.source?.width, e?.source?.height);
}
