import type { DraftImage, PostDraft } from "../../../app/drafts";
import { sanitizeAlt } from "../../markdownEditor";

/**
 * The pictures attached to a new post, as data: what one is, how a draft
 * keeps them, and how they go out. useComposeImages runs the uploads.
 */

/** One attached picture: the picked file first, then the uploaded copy too. */
export interface ComposeImage extends DraftImage {
  /** Stable for as long as it's attached. */
  key: string;
  /**
   * "waiting": nobody to upload it yet (no community, no account), or its
   * turn hasn't come.
   */
  status: "waiting" | "uploading" | "done" | "failed";
  error?: string;
  /** Trying again could work (a type Reddit doesn't take never will). */
  retryable?: boolean;
}

/** A Lemmy post's pictures: its own, then this many less one in the body. */
export const MAX_BODY_IMAGES = 10;

let seq = 0;
export const imageKey = () => `img${++seq}`;

/** What a draft keeps. An upload still running is just its file. */
export function draftImages(images: readonly ComposeImage[]): DraftImage[] {
  return images.map(({ file, upload, text }) => ({
    ...(file && { file }),
    ...(upload && { upload }),
    ...(text && { text }),
  }));
}

/** A draft's pictures, back in the composer. Reads old drafts' one too. */
export function imagesFromDraft(d: PostDraft): ComposeImage[] {
  const kept: DraftImage[] =
    d.images ??
    (d.kind === "image" && d.url
      ? [
          {
            upload: {
              url: d.url,
              deleteToken: d.imageDeleteToken,
              source: d.community?.source ?? "lemmy",
              instance: d.imageInstance ?? d.community?.instance ?? "",
            },
            text: d.imageAlt,
          },
        ]
      : []);
  return kept.map((i) => ({
    ...i,
    key: imageKey(),
    status: i.upload ? "done" : "waiting",
  }));
}

/** The list with one picture moved `by` places, clamped to its ends. */
export function moveImage<T extends { key: string }>(
  images: readonly T[],
  key: string,
  by: number,
): T[] {
  const from = images.findIndex((i) => i.key === key);
  if (from < 0) return [...images];
  const next = [...images];
  const [it] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(next.length, from + by)), 0, it);
  return next;
}

/**
 * A Lemmy body with the pictures after the first at its end: the post itself
 * holds one, and people read the rest inline.
 */
export function bodyWithImages(
  body: string,
  rest: readonly ComposeImage[],
): string {
  const lines = rest
    .filter((i) => i.upload)
    .map((i) => `![${sanitizeAlt(i.text ?? "")}](${i.upload!.url})`);
  return [body.trimEnd(), ...lines].filter(Boolean).join("\n\n");
}

/** What VoiceOver hears as uploads start, finish and fail. */
export function uploadStatusText(
  images: readonly ComposeImage[],
): string | null {
  const n = (s: ComposeImage["status"]) =>
    images.filter((i) => i.status === s).length;
  const some = (k: number) => (k === 1 ? "image" : `${k} images`);
  const uploading = n("uploading");
  if (uploading) return `Uploading ${some(uploading)}`;
  const failed = images.filter((i) => i.status === "failed");
  if (failed.length === 1)
    return `Upload failed${failed[0].error ? `. ${failed[0].error}` : ""}`;
  if (failed.length) return `${failed.length} images didn't upload`;
  const done = n("done");
  if (done && done === images.length)
    return done === 1 ? "Image uploaded" : `${done} images uploaded`;
  return null;
}
