import { PixelRatio } from "react-native";
import type { MediaItem, Post } from "../core/model";
import {
  imgurSized,
  isGifMedia,
  isPictrsUrl,
  pickVariant,
  pictrsSized,
} from "../core/mediaRenditions";
import { isHttpUrl } from "./links";
import { peekImageAspect, rememberImageAspect } from "./imageAspectCache";
import { spacing } from "./theme";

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
 * - Lemmy pictrs (`/pictrs/image/…`, or an instance's image proxy):
 *   `?thumbnail=<px>&format=webp`.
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
 * packImageTargets; a still is stored screen-sized and served for `url`). Any other post keeps its online choice: that's the URL an
 * earlier online render put in the disk cache, so an already-sharp image isn't
 * swapped for an original that was never fetched.
 */

export {
  imgurSized,
  isGifMedia,
  isPictrsUrl,
  pickVariant,
  pictrsSized,
} from "../core/mediaRenditions";

/** Never ask for more than this many pixels across for an in-feed rendition. */
export const MAX_SIZED_PX = 1080;

/** Targets this many device pixels across or fewer are thumbnail-sized. */
export const SMALL_TARGET_PX = 320;

/**
 * How much of the target a copy must cover to count as sharp. The last tenth
 * can't be seen, but it cost a lot: on a 440pt phone a gallery cell wants 642
 * pixels, two more than Reddit's 640 copy has, so every cell fetched the 960
 * one, over twice the picture.
 */
const NEAR_ENOUGH = 0.9;

/** Device pixels needed to draw `widthPt` points sharply, capped at {@link MAX_SIZED_PX}. */
export function targetPixels(
  widthPt: number,
  scale: number = PixelRatio.get(),
): number {
  if (!Number.isFinite(widthPt) || widthPt <= 0) return MAX_SIZED_PX;
  return Math.min(MAX_SIZED_PX, Math.ceil(widthPt * (scale || 1)));
}

/**
 * What the data saver asks for instead: half as many pixels across, so about
 * a quarter of the file. Soft on a phone's screen, but still a picture.
 */
export function saverPixels(targetPx: number): number {
  return Math.max(1, Math.ceil(Math.min(MAX_SIZED_PX, targetPx) / 2));
}

/**
 * How wide a feed card draws its picture, in points: the pane less the card's
 * margins, padding and border. Anything that wants the copy the feed loaded
 * must ask for this width. A Lemmy server is sent the exact number of pixels,
 * so one point off is another file.
 */
export function feedPictureWidth(paneWidth: number): number {
  return paneWidth - 2 * (spacing.md + spacing.lg) - 2;
}

export interface SizedSource {
  /** The rendition to load. */
  uri: string;
  /** The small cached thumbnail, shown until `uri` decodes (omitted when equal). */
  placeholder?: string;
  /**
   * Offline with the data saver in use: the other copy of this picture. Which
   * of the two is on the phone depends on the connection it was seen on.
   */
  other?: string;
}

/**
 * The widest copy of each picture asked for since launch, so the data saver
 * draws one the phone already has over fetching a smaller one. The oldest
 * goes first.
 */
const asked = new Map<string, { uri: string; px: number }>();
const ASKED_CAP = 1000;

const askedKey = (m: MediaItem) => `${m.url}|${m.thumbnailUrl ?? ""}`;

function noteAsked(media: MediaItem, px: number, uri: string): void {
  const key = askedKey(media);
  if ((asked.get(key)?.px ?? 0) >= px) return;
  asked.delete(key);
  asked.set(key, { uri, px });
  if (asked.size > ASKED_CAP) asked.delete(asked.keys().next().value as string);
}

/** Test-only: forget what was asked for. */
export function __resetAskedPictures(): void {
  asked.clear();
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
    /**
     * The data saver applies to this picture (ui/dataSaver.ts): a smaller
     * copy, unless one at least that wide was asked for already. A pack's
     * files are what they are, so it changes nothing there.
     */
    saving?: boolean;
  } = {},
): SizedSource | undefined {
  const usual = rendition(media, targetPx, opts);
  if (!usual || (opts.offline && opts.packed)) return usual;
  if (!opts.saving) {
    if (!opts.offline) noteAsked(media, targetPx, usual.uri);
    return usual;
  }
  const px = saverPixels(targetPx);
  let small = rendition(media, px, opts) ?? usual;
  // Hosted elsewhere, with no smaller copy to ask for: Lemmy kept one.
  if (small.uri === media.url && small.uri === usual.uri && !isGifMedia(media))
    if (isPictrsUrl(media.thumbnailUrl) && media.thumbnailUrl !== media.url)
      small = { uri: pictrsSized(media.thumbnailUrl!, px) };
  const had = asked.get(askedKey(media));
  const kept = had && had.px >= px ? had.uri : undefined;
  if (opts.offline) {
    const uri = kept ?? usual.uri;
    const other = uri === usual.uri ? small.uri : usual.uri;
    return { ...usual, uri, other: other === uri ? undefined : other };
  }
  if (kept) return { ...small, uri: kept };
  noteAsked(media, px, small.uri);
  return small;
}

/** The copy of `media` for a box `targetPx` wide (see {@link gridSource}). */
function rendition(
  media: MediaItem,
  targetPx: number,
  opts: { offline?: boolean; packed?: boolean; animate?: boolean },
): SizedSource | undefined {
  const thumb = isHttpUrl(media.thumbnailUrl) ? media.thumbnailUrl : undefined;
  const url = isHttpUrl(media.url) ? media.url : undefined;
  const px = Math.min(MAX_SIZED_PX, Math.max(1, Math.round(targetPx)));
  const small = px <= SMALL_TARGET_PX;
  const enough = Math.floor(px * NEAR_ENOUGH);
  // Lemmy sends an image post's own URL as its thumbnail: as a "placeholder"
  // that would download the original beside the sized copy.
  const lowRes = thumb !== url ? thumb : undefined;
  const withPlaceholder = (uri: string | undefined): SizedSource | undefined =>
    uri
      ? { uri, placeholder: lowRes && lowRes !== uri ? lowRes : undefined }
      : undefined;
  const fromPack = !!opts.offline && !!opts.packed;

  if (media.kind === "video") {
    // A poster still. Reddit gif-mp4s may carry the preview's variants.
    if (fromPack) return withPlaceholder(thumb);
    const v = pickVariant(media.variants, enough);
    if (v) return withPlaceholder(v.uri);
    if (thumb && isPictrsUrl(thumb)) return { uri: pictrsSized(thumb, px) };
    return withPlaceholder(thumb);
  }

  if (media.kind !== "image" && media.kind !== "gallery") {
    // A link's preview is stored full size too (often 1200-2500px wide).
    // No placeholder: that would be the full-size file again.
    if (thumb && !fromPack && isPictrsUrl(thumb))
      return { uri: pictrsSized(thumb, px) };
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
  // Not when a variant is about as wide: a 1000px original is often a PNG many
  // times the size of its 960px copy, and looks the same.
  const widest = Math.max(
    0,
    ...(media.variants ?? []).map((v) => v.width ?? 0),
  );
  const sourceCandidate =
    url &&
    !gif &&
    media.width &&
    media.width > 0 &&
    media.width <= px * 2 &&
    widest < Math.min(px, media.width) * NEAR_ENOUGH
      ? [{ uri: url, width: media.width, height: media.height }]
      : [];
  const v = pickVariant(
    media.variants?.length
      ? [...media.variants, ...sourceCandidate]
      : undefined,
    enough,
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
