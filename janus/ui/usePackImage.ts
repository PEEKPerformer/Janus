import { useCallback, useEffect, useState } from "react";

import { isOffline } from "../app/offline";
import { packImageFileUri } from "../app/packImages";
import { useOffline } from "./hooks";

/**
 * What an image slot should draw, pack-aware. Online it's exactly the URL
 * (and placeholder) the caller asked for — this hook is inert. Offline:
 *
 *  1. A URL the Plane-mode pack downloaded is served from its durable file
 *     (packImages.ts), so a week-old pack still has its pictures.
 *  2. Otherwise the URL is still tried — expo-image's disk cache may hold it
 *     from earlier browsing (and packs made before durable files live there).
 *  3. If that load errors, the placeholder (a smaller rendition that was
 *     likelier cached) is promoted to the source and tried.
 *  4. If nothing loads, `missing` is true and the caller draws
 *     {@link NotInPack} instead of a blank or broken box.
 *
 * `missing` is never true online, and reconnecting resets the slot so the
 * real image loads.
 *
 *   const img = usePackImage(src?.uri, src?.placeholder);
 *   img.missing ? <NotInPack style={box} /> :
 *     <Image source={{ uri: img.uri }} placeholder={…img.placeholder} onError={img.onError} />
 */
export function usePackImage(
  uri: string | undefined,
  placeholder?: string,
): {
  uri: string | undefined;
  placeholder: string | undefined;
  /** Offline, and neither the image nor its placeholder could be loaded. */
  missing: boolean;
  /** Pass as the `<Image onError>`. */
  onError: () => void;
} {
  const offline = useOffline();
  // 0 = the source, 1 = the placeholder promoted to source, 2 = nothing loads.
  const [stage, setStage] = useState(0);
  const key = `${uri ?? ""}|${placeholder ?? ""}`;
  const [stageKey, setStageKey] = useState(key);
  // A new image in this slot (list recycling) or a reconnect starts over.
  useEffect(() => {
    setStage(0);
    setStageKey(key);
  }, [key, offline]);
  const effectiveStage = stageKey === key && offline ? stage : 0;

  const fallback = placeholder && placeholder !== uri ? placeholder : undefined;
  const onError = useCallback(() => {
    // Online, a failed load stays the normal blank/skeleton (could be a 404).
    if (!isOffline()) return;
    setStageKey(key);
    setStage((s) => (s === 0 && fallback ? 1 : 2));
  }, [key, fallback]);

  if (!offline) return { uri, placeholder, missing: false, onError };
  const file = (u?: string) => packImageFileUri(u) ?? u;
  if (effectiveStage === 0)
    return {
      uri: file(uri),
      placeholder: file(fallback),
      missing: false,
      onError,
    };
  if (effectiveStage === 1)
    return {
      uri: file(fallback),
      placeholder: undefined,
      missing: false,
      onError,
    };
  return { uri: undefined, placeholder: undefined, missing: true, onError };
}
