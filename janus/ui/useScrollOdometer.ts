import { useCallback, useRef } from "react";
import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";
import type { ViewToken } from "@shopify/flash-list";

import { noteScroll, type ScrollSurface } from "../app/usageStats";

/**
 * The "distance scrolled" odometer for "Your Janus" (app/usageStats).
 *
 *   const odo = useScrollOdometer("profile");
 *   <FlashList onScroll={odo.onScroll} scrollEventThrottle={odo.scrollEventThrottle} … />
 *
 * A list that already has an onScroll keeps it — pass it in and it runs
 * first, with the same event:
 *
 *   const odo = useScrollOdometer("thread", (e) => nav.onScrollY(e.nativeEvent.contentOffset.y));
 *
 * Per event: two subtractions, a hypot and a module-level add. No setState,
 * no disk (usageStats batches to MMKV every few seconds and on background).
 */

/** Scroll events arrive at most this often from an odometer'd list. */
export const ODOMETER_THROTTLE_MS = 64;
/** Never count less than this as a jump guard (short viewports, tests). */
const MIN_JUMP_CAP = 2000;

type Point = { x: number; y: number };

/**
 * Distance between two scroll offsets, in points. Clamped to four viewports
 * (≥ 2000 pt): a fling at 64 ms intervals moves well under that, so anything
 * bigger is a programmatic jump (scroll-to-top, a list swap, a restored
 * position) — counting it in full would invent distance nobody scrolled.
 */
export function scrollDelta(
  prev: Point,
  next: Point,
  viewportHeight = 0,
): number {
  const d = Math.hypot(next.x - prev.x, next.y - prev.y);
  if (!Number.isFinite(d)) return 0;
  return Math.min(d, Math.max(MIN_JUMP_CAP, viewportHeight * 4));
}

type ScrollHandler = (e: NativeSyntheticEvent<NativeScrollEvent>) => void;

export function useScrollOdometer(
  surface: ScrollSurface,
  compose?: ScrollHandler,
): { onScroll: ScrollHandler; scrollEventThrottle: number } {
  const last = useRef<Point | null>(null);
  const composed = useRef(compose);
  composed.current = compose;
  const onScroll = useCallback<ScrollHandler>(
    (e) => {
      composed.current?.(e);
      const ne = e.nativeEvent;
      const off = ne?.contentOffset;
      if (!off) return;
      const prev = last.current;
      const next = { x: off.x || 0, y: off.y || 0 };
      last.current = next;
      if (prev)
        noteScroll(
          surface,
          scrollDelta(prev, next, ne.layoutMeasurement?.height ?? 0),
        );
    },
    [surface],
  );
  return { onScroll, scrollEventThrottle: ODOMETER_THROTTLE_MS };
}

/**
 * Counts distinct items that scroll into view (FlashList viewability), once
 * per mount: `noteViewable(viewableItems)` from an onViewableItemsChanged.
 * `keyOf` returns the item's id, or null to skip it (a "load more" row).
 * The seen-set lives only as long as the list — nothing about WHICH items
 * is stored, just the count. `onEach` hears every change, new items or not.
 */
export function useViewableCounter<T>(
  keyOf: (item: T) => string | null,
  onNew: (item: T) => void,
  onEach?: (viewable: ViewToken<T>[]) => void,
): (viewable: ViewToken<T>[]) => void {
  const seen = useRef(new Set<string>());
  const fns = useRef({ keyOf, onNew, onEach });
  fns.current = { keyOf, onNew, onEach };
  return useCallback((viewable: ViewToken<T>[]) => {
    fns.current.onEach?.(viewable);
    for (const v of viewable) {
      if (!v.isViewable || v.item == null) continue;
      const k = fns.current.keyOf(v.item);
      if (k == null || seen.current.has(k)) continue;
      seen.current.add(k);
      fns.current.onNew(v.item);
    }
  }, []);
}
