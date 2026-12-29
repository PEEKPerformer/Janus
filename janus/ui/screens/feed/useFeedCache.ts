import { useCallback, useEffect, useRef } from "react";
import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";

import { patchCachedFeedPosts } from "../../../app/feedCache";
import { onForeground } from "../../../app/foregroundClock";
import type { Post } from "../../../core/model";
import type { ViewMode, VoteOverlay } from "./types";

/** Within this many points of the top, the list counts as "not scrolled". */
export const SWAP_TOP_SLOP = 48;

export interface FeedSwapGate {
  /** May a fresh page 1 replace the cached one right now? */
  canSwap: () => boolean;
  /** The list's scroll handler (tracks the offset; no re-renders). */
  onScroll: (e: NativeSyntheticEvent<NativeScrollEvent>) => void;
  /** Any touch on the feed body: a finger is there, nothing may move. */
  onTouchStart: () => void;
  /** A new list is on screen (another feed, or a held page applied). */
  reset: () => void;
  /** The reader just came back, or asked for fresh posts: earlier touches
   * don't count. The scroll offset does. */
  rearm: () => void;
  /** How far the list is scrolled right now. */
  offset: () => number;
  /** Called each time a scrolled list arrives back at the top. */
  onReachTop: (fn: () => void) => () => void;
}

/**
 * When the disk-cached page 1 is on screen and the fresh one lands, swap it
 * in only if nobody's reading yet: the screen is focused (not under a pushed
 * post or the Reel), the list is still at the top, and it hasn't been touched
 * since it appeared (a swap a second after launch would change the card under
 * the finger). Otherwise the fresh page is held behind the "N new posts"
 * pill. Refs only: nothing here re-renders.
 */
export function useFeedSwapGate(
  navigation: { isFocused?: () => boolean },
  viewMode: ViewMode,
): FeedSwapGate {
  const scrollY = useRef(0);
  const touched = useRef(false);
  const latest = useRef(navigation);
  latest.current = navigation;
  const canSwap = useCallback(
    () =>
      isFocused(latest.current) &&
      !touched.current &&
      scrollY.current <= SWAP_TOP_SLOP,
    [],
  );
  const topListeners = useRef(new Set<() => void>());
  const moveTo = useCallback((y: number) => {
    const arrived = scrollY.current > SWAP_TOP_SLOP && y <= SWAP_TOP_SLOP;
    scrollY.current = y;
    if (arrived) topListeners.current.forEach((fn) => fn());
  }, []);
  const offset = useCallback(() => scrollY.current, []);
  const onReachTop = useCallback((fn: () => void) => {
    topListeners.current.add(fn);
    return () => {
      topListeners.current.delete(fn);
    };
  }, []);
  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    moveTo(e.nativeEvent.contentOffset.y);
  }, []);
  const onTouchStart = useCallback(() => {
    touched.current = true;
  }, []);
  const reset = useCallback(() => {
    moveTo(0);
    touched.current = false;
  }, []);
  const rearm = useCallback(() => {
    touched.current = false;
  }, []);
  // List ⇄ gallery is a different list, mounted at its top.
  useEffect(() => reset(), [viewMode, reset]);
  return {
    canSwap,
    onScroll,
    onTouchStart,
    reset,
    rearm,
    offset,
    onReachTop,
  };
}

type Focusable = { isFocused?: () => boolean };
const isFocused = (nav: Focusable) =>
  typeof nav.isFocused !== "function" || nav.isFocused();

/**
 * Coming back to a feed that's been sitting there: the phone was locked
 * overnight with Janus in memory, or a long thread was open on top. The feed
 * catches up (one request, only past FEED_FRESH_MS), silently if it's still
 * at the top, else behind the "N new posts" pill.
 *
 * Only the screen being looked at asks when the app returns; the ones under
 * it ask when you get back to them, so a stack of feeds never fires several
 * Reddit requests at once.
 */
export function useFeedReturn({
  navigation,
  rearm,
  catchUp,
}: {
  navigation: Focusable & {
    addListener?: (event: "focus", fn: () => void) => () => void;
  };
  rearm: () => void;
  catchUp: (() => void) | undefined;
}): void {
  const latest = useRef({ rearm, catchUp });
  latest.current = { rearm, catchUp };
  useEffect(() => {
    const offForeground = onForeground(() => {
      if (!isFocused(navigation)) return;
      latest.current.rearm();
      latest.current.catchUp?.();
    });
    // No rearm here: closing a post you opened from this list isn't a fresh
    // look at it, so new posts wait in the pill.
    const offFocus = navigation.addListener?.("focus", () =>
      latest.current.catchUp?.(),
    );
    return () => {
      offForeground();
      offFocus?.();
    };
  }, [navigation]);
}

/**
 * Keeps the feed's disk cache honest while it's on screen:
 * - a new list (`listGen`, or one that replaces the skeleton) re-arms the
 *   swap gate (it starts at the top);
 * - a swipe vote/save is written into the cached page 1, so a relaunch
 *   within the TTL doesn't resurrect the old vote before revalidation.
 * Called after the feed and vote overlay exist; its effects run last.
 */
export function useFeedCacheSync({
  cacheKey,
  listGen,
  loading,
  gate,
  voteOverlay,
}: {
  cacheKey: string | null;
  listGen: number | undefined;
  loading?: boolean;
  gate: FeedSwapGate;
  voteOverlay: Record<string, VoteOverlay>;
}): void {
  const { reset } = gate;
  useEffect(() => reset(), [listGen, cacheKey, loading, reset]);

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
