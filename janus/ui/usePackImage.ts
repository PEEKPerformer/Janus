import { useCallback, useEffect, useState } from "react";

import { isOffline } from "../app/offline";
import { packImageFileUri } from "../app/packImages";
import { pictrsOriginal } from "../core/mediaRenditions";
import { useOffline } from "./hooks";

/**
 * What an image slot should draw, pack-aware.
 *
 * Online it's the URL (and placeholder) the caller asked for. When a resized
 * Lemmy copy won't load (pictrs can refuse a resize it later serves whole),
 * the original is tried; when nothing loads, `failed` is true and a slot with
 * room for it can say so and offer `retry`. Offline:
 *
 *  1. A URL the Plane-mode pack downloaded is served from its durable file
 *     (packImages.ts), so a week-old pack still has its pictures.
 *  2. Otherwise the URL is still tried — expo-image's disk cache may hold it
 *     from earlier browsing (and packs made before durable files live there).
 *  3. If that load errors, `other` (gridSource's: the copy the data saver
 *     would have fetched, or the one it wouldn't) is tried, then the
 *     placeholder (a smaller rendition that was likelier cached); with none,
 *     the original of a resized Lemmy copy (cached if you opened it full
 *     screen).
 *  4. If nothing loads, `missing` is true and the caller draws
 *     {@link NotInPack} instead of a blank or broken box.
 *
 * `missing` is never true online (nor `failed` offline), and reconnecting
 * resets the slot so the real image loads.
 *
 *   const img = usePackImage(src?.uri, src?.placeholder);
 *   img.missing ? <NotInPack style={box} /> :
 *     <Image source={{ uri: img.uri }} placeholder={…img.placeholder} onError={img.onError} />
 */
export function usePackImage(
  uri: string | undefined,
  placeholder?: string,
  other?: string,
): {
  uri: string | undefined;
  placeholder: string | undefined;
  /** Offline, and neither the image nor its placeholder could be loaded. */
  missing: boolean;
  /** Online, and the image wouldn't load. */
  failed: boolean;
  /** Pass as the `<Image onError>`. */
  onError: () => void;
  /** Try again from the start. */
  retry: () => void;
  /** Counts retries: key the `<Image>` by it, or the same URL won't reload. */
  attempt: number;
} {
  const offline = useOffline();
  // Online: 0 = the source, 1 = the original, 2 = nothing loads. Offline: how
  // many of `chain` have failed.
  const [stage, setStage] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const key = `${uri ?? ""}|${placeholder ?? ""}`;
  // The image and connectivity `stage` belongs to.
  const slot = `${offline ? "off" : "on"}|${key}`;
  const [stageSlot, setStageSlot] = useState(slot);
  // A new image in this slot (list recycling) or a reconnect starts over.
  useEffect(() => {
    setStage(0);
    setStageSlot(slot);
  }, [slot]);
  const effectiveStage = stageSlot === slot ? stage : 0;

  const original = pictrsOriginal(uri);
  const lowRes = placeholder && placeholder !== uri ? placeholder : undefined;
  const fallback = lowRes ?? original;
  const onError = useCallback(() => {
    setStageSlot(slot);
    setStage((s) => (isOffline() ? s + 1 : s === 0 && original ? 1 : 2));
  }, [slot, original]);
  const retry = useCallback(() => {
    setStage(0);
    setAttempt((n) => n + 1);
  }, []);

  if (!offline)
    return {
      uri: effectiveStage === 0 ? uri : (original ?? uri),
      placeholder,
      missing: false,
      failed: effectiveStage === 2,
      onError,
      retry,
      attempt,
    };
  const file = (u?: string) => packImageFileUri(u) ?? u;
  const shared = { failed: false, onError, retry, attempt };
  if (effectiveStage === 0)
    return {
      uri: file(uri),
      placeholder: file(lowRes),
      missing: false,
      ...shared,
    };
  const chain = [uri, other, fallback].filter(
    (u, i, all) => !!u && all.indexOf(u) === i,
  );
  if (effectiveStage < chain.length)
    return {
      uri: file(chain[effectiveStage]),
      placeholder: undefined,
      missing: false,
      ...shared,
    };
  return { uri: undefined, placeholder: undefined, missing: true, ...shared };
}
