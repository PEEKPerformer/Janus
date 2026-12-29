import type { MediaItem } from "../core/model";
import { isHttpUrl } from "./links";

/**
 * A tiny indirection so deeply-nested, navigation-free renderers (the markdown
 * renderer, used in posts/comments) can open the in-app image viewer without
 * threading a callback or `useNavigation` through every call site — mirroring
 * the {@link ./links} link-handler pattern. The app shell registers the opener
 * once (wired to navigation); callers just invoke {@link openImageViewer}.
 *
 * `placeholders[i]`, when given, is an already-cached low-res copy of
 * `images[i]` (a feed thumbnail) the viewer shows until the full image decodes.
 * `labels[i]`, when given, is what the text called it (markdown's alt text):
 * its VoiceOver label, and its caption when it {@link isWritten}. The viewer
 * falls back to "Image i of n".
 */
export type ImageViewerOpener = (
  images: string[],
  index: number,
  placeholders?: string[],
  labels?: string[],
) => void;

/**
 * What came with a post's images, index-aligned with the viewer's `images`
 * ("" = nothing for that one). Spread into the ImageViewer route.
 */
export interface ImageDetails {
  /** Alt text: VoiceOver's label, and behind the viewer's ALT chip. */
  alts?: string[];
  /** The poster's captions. */
  captions?: string[];
  /** Where the poster linked each image to. */
  links?: string[];
}

/** The details of `media`, or undefined when none of them has any. */
export function imageDetails(media: MediaItem[]): ImageDetails | undefined {
  const pick = (of: (m: MediaItem) => string | undefined) => {
    const all = media.map((m) => of(m)?.trim() ?? "");
    return all.some(Boolean) ? all : undefined;
  };
  const alts = pick((m) => m.alt);
  const captions = pick((m) => m.caption);
  const links = pick((m) => (isHttpUrl(m.linkUrl) ? m.linkUrl : undefined));
  return alts || captions || links ? { alts, captions, links } : undefined;
}

/** What apps and mappers put where nobody wrote anything: "gif", "IMG_2041". */
const STAND_IN =
  /^(?:alt(?: text)?|emoji|emote|gif|image|img|photo|pic|picture|screenshot)s?[\s_-]*\d*$/i;
const FILE_OR_URL = /^https?:\/\/\S+$|\.(?:avif|bmp|gif|heic|jpe?g|png|webp)$/i;

/**
 * Did somebody write this about the picture? Markdown has one slot for a
 * caption, a description and the uploader's file name alike.
 */
export function isWritten(label?: string): boolean {
  const text = label?.trim();
  return !!text && !STAND_IN.test(text) && !FILE_OR_URL.test(text);
}

let opener: ImageViewerOpener | null = null;

export function setImageViewerOpener(fn: ImageViewerOpener | null): void {
  opener = fn;
}

/** False when there was nothing to show, or no viewer to show it in. */
export function openImageViewer(
  images: string[],
  index = 0,
  placeholders?: string[],
  labels?: string[],
): boolean {
  if (!images.length || !opener) return false;
  opener(images, index, placeholders, labels);
  return true;
}
