import { useCallback, useRef } from "react";
import { Image } from "expo-image";
import type { ViewToken } from "@shopify/flash-list";

import { useDataSaver } from "../../dataSaver";
import { useOffline } from "../../hooks";
import { usePaneWidth } from "../../layout";
import { isHttpUrl } from "../../links";
import { feedPictureWidth, gridSource, targetPixels } from "../../mediaSize";
import { useSettings } from "../../SettingsContext";
import { useLowPowerMode } from "../../useLowPowerMode";
import type { FeedEntry } from "../../../app/crosspostCollapse";
import type { Post } from "../../../core/model";

/** Posts past the last one on screen whose picture is fetched early. */
export const LOOKAHEAD_POSTS = 6;
/** Early fetches in flight at once: never in the way of what's on screen. */
export const LOOKAHEAD_IN_FLIGHT = 3;

/** PostCard's compact thumbnail, in points. */
const COMPACT_THUMB = 60;

/**
 * The picture URL a feed card loads for `post` at `px` device pixels wide —
 * the same rendition PostCard asks for, or the early fetch would be a second
 * download. Undefined when the card draws none.
 */
export function feedImageUri(post: Post, px: number): string | undefined {
  const still = post.media.find(
    (m) => m.kind === "image" || m.kind === "gallery",
  );
  const media = still ?? post.media.find((m) => m.kind === "video");
  return media ? gridSource(media, px)?.uri : undefined;
}

/**
 * What kind of card a row is. FlashList reuses a row only for the same kind,
 * so scrolling swaps pictures for pictures instead of tearing the media half
 * of a card down and building it again.
 */
export function feedRowType(
  post: Post,
  compact: boolean,
): "thumb" | "link" | "video" | "image" | "text" {
  if (compact) return post.media.length > 0 ? "thumb" : "text";
  if (isHttpUrl(post.externalLink)) return "link";
  if (post.media.some((m) => m.kind === "video")) return "video";
  return post.media.length > 0 ? "image" : "text";
}

/**
 * Fetches the next few pictures while you read, so a flick down lands on
 * images instead of grey boxes (FlashList mounts a card only about half a
 * screen ahead, and its request starts then).
 *
 * Strictly bounded: {@link LOOKAHEAD_POSTS} past what's on screen,
 * {@link LOOKAHEAD_IN_FLIGHT} at a time, each URL once per list, and what a
 * fling has already passed is dropped. Nothing while offline, in Low Power
 * Mode or under the data saver, and never a picture that would be blurred. Files go to the image
 * cache's disk half, where the card's own request finds them.
 *
 * Returns a stable handler for the list's viewable items.
 */
export function useImageLookahead(
  entries: readonly FeedEntry[],
  compact: boolean,
): (viewable: readonly Pick<ViewToken<FeedEntry>, "index">[]) => void {
  const { settings } = useSettings();
  const width = usePaneWidth();
  const off = useOffline();
  const lowPower = useLowPowerMode();
  const saver = useDataSaver();
  const latest = useRef({ entries, px: 0, idle: false, settings });
  latest.current = {
    entries,
    // PostCard's numbers: the compact thumb, or the card's inner width.
    px: targetPixels(compact ? COMPACT_THUMB : feedPictureWidth(width)),
    idle: off || lowPower || saver,
    settings,
  };
  const asked = useRef(new Set<string>());
  const queue = useRef<string[]>([]);
  const inFlight = useRef(0);

  const pump = useCallback(() => {
    // Wi-Fi dropped to cellular with some still waiting their turn.
    if (latest.current.idle) queue.current = [];
    while (inFlight.current < LOOKAHEAD_IN_FLIGHT && queue.current.length) {
      const uri = queue.current.shift()!;
      asked.current.add(uri);
      inFlight.current += 1;
      const done = () => {
        inFlight.current -= 1;
        pump();
      };
      Image.prefetch(uri, { cachePolicy: "disk" }).then(done, done);
    }
  }, []);

  return useCallback(
    (viewable) => {
      const { entries: rows, px, idle, settings: s } = latest.current;
      queue.current = [];
      if (idle || viewable.length === 0) return;
      const last = Math.max(...viewable.map((v) => v.index ?? -1));
      for (const { post } of rows.slice(last + 1, last + 1 + LOOKAHEAD_POSTS)) {
        if (post.isNSFW && s.blurNsfw) continue;
        if (post.isSpoiler && s.blurSpoilers) continue;
        const uri = feedImageUri(post, px);
        if (uri && !asked.current.has(uri)) queue.current.push(uri);
      }
      pump();
    },
    [pump],
  );
}
