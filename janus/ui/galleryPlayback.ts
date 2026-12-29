import type { MediaItem } from "../core/model";
import { packImageFileUri } from "../app/packImages";
import { isHttpUrl } from "./links";
import { isGifMedia } from "./mediaSize";

/**
 * Which gallery-grid cells animate, and from what — the pure half of the
 * grid's live previews (components/GalleryGrid.tsx draws them).
 *
 * The grid stays a wall of posters (sized stills, mediaSize.ts). Of the cells
 * on screen, only the few nearest the viewport's centre animate: a GIF image
 * through expo-image, a video (Reddit gif-mp4, v.redd.it HLS, Lemmy mp4)
 * through a muted, looping expo-video player that fades in over its poster
 * once the first frame is up. Everything else is a still, and a cell that
 * leaves the set unmounts its player.
 */

export type PreviewKind = "gif" | "gifVideo" | "video";

export interface PreviewSource {
  kind: PreviewKind;
  /** The animated GIF, mp4 or HLS playlist (or a packed file offline). */
  uri: string;
}

/**
 * What a cell can animate. Undefined = it's a still (photo, link preview).
 *
 * Offline nothing downloads: videos are never in a Plane-mode pack (the
 * packer stores stills), so they stay posters; a GIF animates only from a
 * packed file.
 */
export function previewSource(
  media: MediaItem,
  opts: { offline?: boolean; packed?: boolean } = {},
): PreviewSource | undefined {
  if (media.kind === "video") {
    if (opts.offline) return undefined;
    // A GIF clip is a small progressive mp4; a real video prefers HLS, which
    // starts at a low rendition — right for a thumbnail-sized cell.
    const uri = media.isGif
      ? isHttpUrl(media.url)
        ? media.url
        : media.hlsUrl
      : isHttpUrl(media.hlsUrl)
        ? media.hlsUrl
        : media.url;
    if (!uri || !isHttpUrl(uri)) return undefined;
    return { kind: media.isGif ? "gifVideo" : "video", uri };
  }
  if (
    (media.kind === "image" || media.kind === "gallery") &&
    isGifMedia(media) &&
    isHttpUrl(media.url)
  ) {
    if (opts.offline) {
      const file = opts.packed ? packImageFileUri(media.url) : undefined;
      return file ? { kind: "gif", uri: file } : undefined;
    }
    return { kind: "gif", uri: media.url };
  }
  return undefined;
}

export interface PreviewGate {
  /** iOS Reduce Motion: posters only (WCAG 2.2.2), like feed autoplay. */
  reduceMotion: boolean;
  /** Low Power Mode: decoding loops is exactly the work it asks us to skip. */
  lowPower: boolean;
  /** The data saver applies: nothing downloads a clip you didn't ask for. */
  dataSaver: boolean;
  /** The Reel covers the grid. */
  reelOpen: boolean;
  /** Settings → Autoplay videos (GIFs loop regardless, as in the feed). */
  autoplayVideo: boolean;
}

/** May a cell of this kind start on its own (no tap)? */
export function autoPreviewAllowed(
  kind: PreviewKind,
  gate: PreviewGate,
): boolean {
  if (gate.reduceMotion || gate.lowPower || gate.dataSaver || gate.reelOpen)
    return false;
  return kind === "video" ? gate.autoplayVideo : true;
}

/** Concurrent previews: 2 on a phone's 2-column grid, 3 on iPad. */
export function maxPlayingFor(columns: number): number {
  return columns >= 3 ? 3 : 2;
}

export interface PlaybackCandidate {
  key: string;
  /** Top of the cell, in the same coordinates as the viewport. */
  top: number;
  height: number;
}

/**
 * The `max` candidates whose centres are nearest the viewport's centre
 * (ties: the higher cell first). Pure.
 */
export function pickPlaying(
  candidates: readonly PlaybackCandidate[],
  viewportTop: number,
  viewportHeight: number,
  max: number,
): string[] {
  if (max <= 0) return [];
  const centre = viewportTop + viewportHeight / 2;
  const dist = (c: PlaybackCandidate) =>
    Math.abs(c.top + c.height / 2 - centre);
  return [...candidates]
    .sort((a, b) => dist(a) - dist(b) || a.top - b.top)
    .slice(0, max)
    .map((c) => c.key);
}
