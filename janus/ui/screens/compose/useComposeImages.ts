import { useEffect, useRef, useState } from "react";

import type { SourceAdapter, UploadedImage } from "../../../core/adapter";
import type { SourceKind } from "../../../core/ids";
import type { DraftImage } from "../../../app/drafts";
import { useAnnounce } from "../../a11y";
import type { LibraryImage } from "../../imagePicker";
import { imageTypeProblem } from "../../imageTypes";
import { writeErrorInfo } from "../../writeErrors";
import {
  imageKey,
  moveImage,
  uploadStatusText,
  type ComposeImage,
} from "./imageList";

/** Uploads at once: a gallery shouldn't take a minute, nor swamp the link. */
const PARALLEL = 3;

type Upload = NonNullable<DraftImage["upload"]>;

/**
 * The pictures of a new post and their uploads. Pictures can be picked before
 * anyone knows where the post goes: they wait, and upload as soon as there is
 * an account to post with. If the post then moves to the other source they
 * go up again there, since Reddit won't show a Lemmy server's copy and
 * nobody can see Reddit's until it's posted.
 *
 *   const pics = useComposeImages({ host, hostFor });
 *   pics.images; pics.add(files); pics.retry(key); pics.remove(key); …
 */
export function useComposeImages({
  host,
  hostFor,
}: {
  /** The signed-in account the post goes out through, once there is one. */
  host: SourceAdapter | null;
  /** Whoever can delete a copy on `instance`. Null: nobody can any more. */
  hostFor: (source: SourceKind, instance: string) => SourceAdapter | null;
}) {
  const [images, setImages] = useState<ComposeImage[]>([]);
  const latest = useRef(images);
  const update = (fn: (now: ComposeImage[]) => ComposeImage[]) => {
    latest.current = fn(latest.current);
    setImages(latest.current);
  };
  const patch = (key: string, over: Partial<ComposeImage>) =>
    update((now) => now.map((i) => (i.key === key ? { ...i, ...over } : i)));

  /** The upload each picture is on now. Any other that finishes is stray. */
  const running = useRef(new Map<string, symbol>());
  // Gone without posting: whatever is still going up isn't wanted.
  useEffect(() => () => running.current.clear(), []);

  const deleteFrom = (at: SourceAdapter | null, u: UploadedImage) => {
    if (u.deleteToken && at?.deleteImage)
      void at
        .deleteImage({ url: u.url, deleteToken: u.deleteToken })
        .catch(() => {});
  };
  const discard = (u: Upload | undefined) => {
    if (u) deleteFrom(u.instance ? hostFor(u.source, u.instance) : host, u);
  };

  const start = async (img: ComposeImage, to: SourceAdapter) => {
    const { key, file } = img;
    if (!file) {
      patch(key, {
        status: "failed",
        error: "Choose it again.",
        retryable: false,
      });
      return;
    }
    const wrongType = imageTypeProblem(
      file,
      to.capabilities.imageTypes,
      to.source === "reddit" ? "Reddit" : to.instance,
    );
    if (wrongType) {
      patch(key, { status: "failed", error: wrongType, retryable: false });
      return;
    }
    const mine = Symbol(key);
    running.current.set(key, mine);
    patch(key, { status: "uploading", error: undefined });
    try {
      const res = await to.uploadImage(file);
      if (running.current.get(key) !== mine) {
        deleteFrom(to, res);
        return;
      }
      running.current.delete(key);
      patch(key, {
        status: "done",
        upload: { ...res, source: to.source, instance: to.instance },
      });
    } catch (e) {
      if (running.current.get(key) !== mine) return;
      running.current.delete(key);
      const info = writeErrorInfo(e, {
        source: to.source,
        instance: to.instance,
        action: "upload",
      });
      patch(key, { status: "failed", error: info.message, retryable: true });
    }
  };

  // Another account: what failed gets another go with it, and copies the
  // other source holds go up again. Before the uploads below, which then
  // find them waiting.
  const lastHost = useRef(host);
  useEffect(() => {
    if (!host || host === lastHost.current) return;
    const from = lastHost.current;
    lastHost.current = host;
    const moved = latest.current.filter((i) =>
      i.upload
        ? i.upload.source !== host.source
        : i.status === "failed" ||
          (i.status === "uploading" && from?.source !== host.source),
    );
    if (!moved.length) return;
    for (const i of moved) {
      running.current.delete(i.key);
      discard(i.upload);
    }
    const keys = new Set(moved.map((i) => i.key));
    update((now) =>
      now.map((i) =>
        keys.has(i.key)
          ? { ...i, status: "waiting", upload: undefined, error: undefined }
          : i,
      ),
    );
  }, [host]);

  useEffect(() => {
    if (!host || !host.capabilities.supportsImageUpload) return;
    const busy = images.filter((i) => i.status === "uploading").length;
    for (const i of images
      .filter((x) => x.status === "waiting")
      .slice(0, Math.max(0, PARALLEL - busy)))
      void start(i, host);
  }, [images, host]);

  // Only what happened here is news, not a restored draft's finished uploads.
  const seen = useRef(false);
  if (images.some((i) => i.status === "uploading")) seen.current = true;
  useAnnounce(seen.current ? uploadStatusText(images) : null);

  return {
    images,
    add: (files: readonly LibraryImage[]) =>
      update((now) => [
        ...now,
        ...files.map(
          (file): ComposeImage => ({
            key: imageKey(),
            file,
            status: "waiting",
          }),
        ),
      ]),
    /**
     * Put a draft's pictures in place of whatever is here. What's uploaded
     * stays up, as the draft made of it says where; what's still going up
     * isn't in that draft, so its copy is deleted once it's there.
     */
    restore: (restored: ComposeImage[]) => {
      running.current.clear();
      update(() => restored);
    },
    retry: (key: string) => patch(key, { status: "waiting", error: undefined }),
    remove: (key: string) => {
      running.current.delete(key);
      const gone = latest.current.find((i) => i.key === key);
      update((now) => now.filter((i) => i.key !== key));
      discard(gone?.upload);
    },
    removeAll: () => {
      running.current.clear();
      const gone = latest.current;
      update(() => []);
      for (const i of gone) discard(i.upload);
    },
    move: (key: string, by: number) => update((now) => moveImage(now, key, by)),
    describe: (key: string, text: string) =>
      patch(key, { text: text || undefined }),
  };
}

export type ComposeImages = ReturnType<typeof useComposeImages>;
