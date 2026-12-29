import { useCallback, useEffect, useRef, type RefObject } from "react";
import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";

import { isReduceMotionOn } from "./motion";

/**
 * "Tap again to go back": iOS scrolls a list to the top when you tap the
 * status bar; a second tap returns it to where you were, so a stray tap 200
 * posts deep doesn't lose your place. (Hydra's idea, its
 * StatusBarReturnScrollView; the detection differs, see below.)
 *
 *   const back = useStatusBarReturn(listRef, listKey);
 *   <FlashList ref={listRef} {...back} … />
 *
 * UIKit ignores a status-bar tap when the list is already at its top, so
 * after the first one the list is parked a point below it. The second tap
 * then has something to do, and says so with another `onScrollToTop`, which
 * nothing else produces. That event waits for UIKit's own short animation;
 * Hydra acts on the first frame instead, from a scroll-event field React
 * Native 0.83 doesn't send, and guessing from offsets alone would mistake a
 * pull-to-refresh for a tap.
 *
 * Any drag forgets the way back: you've moved on. So does a new list
 * (`listKey`).
 */

/** How far below the top the list is parked (invisible, but not "at top"). */
const PARKED = 1;
/** Offsets up to here count as the top. */
const TOP = PARKED * 2;

export interface ReturnableList {
  scrollToOffset: (p: { offset: number; animated?: boolean }) => void;
  /** The header's height (the first item starts below it). */
  getFirstItemOffset?: () => number;
}

type ScrollEvent = NativeSyntheticEvent<NativeScrollEvent>;

export function useStatusBarReturn(
  list: RefObject<ReturnableList | null>,
  listKey?: unknown,
): {
  onScrollBeginDrag: () => void;
  onScrollEndDrag: (e: ScrollEvent) => void;
  onMomentumScrollEnd: (e: ScrollEvent) => void;
  onScrollToTop: (e: ScrollEvent) => void;
} {
  // Where the list last came to rest, and the place a second tap returns to
  // (from the first item, so a card added to the header doesn't shift it).
  const resting = useRef(0);
  const returnTo = useRef<number | null>(null);
  const undoing = useRef(false);

  useEffect(() => {
    returnTo.current = null;
    resting.current = 0;
  }, [listKey]);

  const headerHeight = useCallback(() => {
    try {
      return list.current?.getFirstItemOffset?.() ?? 0;
    } catch {
      return 0; // not laid out yet
    }
  }, [list]);
  const scrollTo = useCallback(
    (offset: number, animated: boolean) =>
      list.current?.scrollToOffset({
        offset,
        animated: animated && !isReduceMotionOn(),
      }),
    [list],
  );

  const onScrollBeginDrag = useCallback(() => {
    returnTo.current = null;
    undoing.current = false;
  }, []);
  const onScrollEndDrag = useCallback((e: ScrollEvent) => {
    // The fling's target: a tap can land while it's still coasting.
    const { targetContentOffset, contentOffset } = e.nativeEvent;
    resting.current = (targetContentOffset ?? contentOffset).y;
  }, []);
  // Also fires when a scrollTo finishes: the return trip, or the parking.
  const onMomentumScrollEnd = useCallback((e: ScrollEvent) => {
    resting.current = e.nativeEvent.contentOffset.y;
    undoing.current = false;
    if (resting.current > TOP) returnTo.current = null;
  }, []);
  const onScrollToTop = useCallback(
    (e: ScrollEvent) => {
      const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
      if (contentOffset.y > TOP) {
        // Not at the top: a second tap cut the first one's trip short. Going
        // back interrupts UIKit once more, which lands here again.
        if (undoing.current) return;
        undoing.current = true;
        scrollTo(resting.current, true);
        return;
      }
      const back = returnTo.current;
      if (back !== null) {
        returnTo.current = null;
        // The list may have shrunk (a filter); never scroll past its end.
        const end = contentSize.height - layoutMeasurement.height;
        scrollTo(Math.max(0, Math.min(back + headerHeight(), end)), true);
        return;
      }
      if (resting.current <= TOP) return;
      returnTo.current = resting.current - headerHeight();
      scrollTo(PARKED, false);
    },
    [scrollTo, headerHeight],
  );
  return {
    onScrollBeginDrag,
    onScrollEndDrag,
    onMomentumScrollEnd,
    onScrollToTop,
  };
}
