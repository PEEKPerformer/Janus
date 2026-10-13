import { useCallback, useEffect, useRef } from "react";
import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";

import { patchCachedFeedPosts } from "../../../app/feedCache";
import type { Post } from "../../../core/model";
import type { ViewMode, VoteOverlay } from "./types";

/** Within this many points of the top, the list counts as "not scrolled". */
export const SWAP_TOP_SLOP = 48;

export interface FeedSwapGate {
  /** May a fresh page 1 replace the cached one right now? */
  canSwap: () => boolean;
  /** The list's scroll handler (tracks the offset; no re-renders). */
  onScroll: (e: NativeSyntheticEvent<NativeScrollEvent>) => void;
  /** Any touch on the feed body (the grid has no scroll callback). */
  onTouchStart: () => void;
  /** A new list is on screen (another feed, or a held page applied). */
  reset: () => void;
}

/**
 * When the disk-cached page 1 is on screen and the fresh one lands, swap it
 * in only if nobody's reading yet: the screen is focused (not under a pushed
 * post or the Reel) and the list is still at the top — for the grid, which
 * reports no scroll offset, untouched. Otherwise the fresh page is held
 * behind the "N new posts" pill. Refs only: nothing here re-renders.
 */
export function useFeedSwapGate(
  navigation: { isFocused?: () => boolean },
  viewMode: ViewMode,
): FeedSwapGate {
  const scrollY = useRef(0);
  const touched = useRef(false);
  const latest = useRef({ navigation, viewMode });
  latest.current = { navigation, viewMode };
  const canSwap = useCallback(() => {
    const { navigation: nav, viewMode: mode } = latest.current;
    if (typeof nav.isFocused === "function" && !nav.isFocused()) return false;
    return mode === "gallery"
      ? !touched.current
      : scrollY.current <= SWAP_TOP_SLOP;
  }, []);
  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    scrollY.current = e.nativeEvent.contentOffset.y;
  }, []);
  const onTouchStart = useCallback(() => {
    touched.current = true;
  }, []);
  const reset = useCallback(() => {
    scrollY.current = 0;
    touched.current = false;
  }, []);
  return { canSwap, onScroll, onTouchStart, reset };
}

/**
 * Keeps the feed's disk cache honest while it's on screen:
 * - a new list (`listGen`) re-arms the swap gate (it starts at the top);
 * - a swipe vote/save is written into the cached page 1, so a relaunch
 *   within the TTL doesn't resurrect the old vote before revalidation.
 * Called after the feed and vote overlay exist; its effects run last.
 */
export function useFeedCacheSync({
  cacheKey,
  listGen,
  gate,
  voteOverlay,
}: {
  cacheKey: string | null;
  listGen: number | undefined;
  gate: FeedSwapGate;
  voteOverlay: Record<string, VoteOverlay>;
}): void {
  const { reset } = gate;
  useEffect(() => reset(), [listGen, cacheKey, reset]);

  const written = useRef<Record<string, VoteOverlay>>({});
  useEffect(() => {
    if (!cacheKey) return;
    const changed: Record<string, VoteOverlay> = {};
    let any = false;
    for (const [id, o] of Object.entries(voteOverlay)) {
      if (written.current[id] !== o) {
        changed[id] = o;
        any = true;
      }
    }
    written.current = voteOverlay;
    if (!any) return;
    patchCachedFeedPosts<Post>(cacheKey, (p) => {
      const o = changed[p.id];
      return o
        ? { ...p, userVote: o.userVote, score: o.score, saved: o.saved }
        : p;
    });
  }, [voteOverlay, cacheKey]);
}
