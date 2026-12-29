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
