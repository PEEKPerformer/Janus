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
 * `labels[i]`, when given, is its VoiceOver label (markdown alt text, a
 * caption); the viewer falls back to "Image i of n".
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
  labels?: string[];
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
  const labels = pick((m) => m.alt);
  const captions = pick((m) => m.caption);
  const links = pick((m) => (isHttpUrl(m.linkUrl) ? m.linkUrl : undefined));
  return labels || captions || links ? { labels, captions, links } : undefined;
}

let opener: ImageViewerOpener | null = null;

export function setImageViewerOpener(fn: ImageViewerOpener | null): void {
  opener = fn;
}

export function openImageViewer(
  images: string[],
  index = 0,
  placeholders?: string[],
  labels?: string[],
): void {
  if (images.length) opener?.(images, index, placeholders, labels);
}
