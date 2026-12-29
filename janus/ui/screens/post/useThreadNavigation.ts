import { useCallback, useMemo, useRef, useState } from "react";
import type { FlashListRef, ViewToken } from "@shopify/flash-list";
import type { VisibleComment } from "../../../core/comment-tree";
import { playHaptic } from "../../haptics";
import { useReduceMotion } from "../../motion";
import { SWAP_TOP_SLOP } from "../feed/useFeedCache";
import {
  indexByIdOf,
  nextAfterWrapping,
  nextRootIndex,
  rootIndicesOf,
} from "./threadNav";

const VIEWABILITY = { itemVisiblePercentThreshold: 1 };

/**
 * Where the reader is in the thread, and how to move (T8/T9/T18): the list
 * ref, the first row on screen (from FlashList viewability, not a tap
 * counter), whether the post header has scrolled off, and jumps relative to
 * that position — next/previous top-level comment, next NEW comment, scroll
 * correction after collapsing a comment you'd scrolled into.
 */
export function useThreadNavigation(
  visible: VisibleComment[],
  opts: {
    /**
     * A jump (next/previous root, next NEW) landed on row `index` — the
     * screen moves VoiceOver focus there (A5).
     */
    onJump?: (index: number) => void;
  } = {},
) {
  const onJumpRef = useRef(opts.onJump);
  onJumpRef.current = opts.onJump;
  // Under Reduce Motion jumps land instantly (A5).
  const reduceMotion = useReduceMotion();
  const reduceRef = useRef(reduceMotion);
  reduceRef.current = reduceMotion;
  const listRef = useRef<FlashListRef<VisibleComment> | null>(null);
  const firstVisibleRef = useRef(-1);
  const scrollYRef = useRef(0);
  const headerHeightRef = useRef(0);
  const [headerOffscreen, setHeaderOffscreen] = useState(false);

  const rootIndices = useMemo(() => rootIndicesOf(visible), [visible]);
  const indexById = useMemo(() => indexByIdOf(visible), [visible]);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  // The last NEW-chip target, valid for this `visible` until the user drags.
  // Jumps land at viewPosition 0.2, so rows above the target stay on screen
  // and viewability reports one of THEM as current — without this anchor
  // the next tap would pick the same target again (stuck chip).
  const jumpAnchorRef = useRef<{ index: number; rows: VisibleComment[] }>({
    index: -1,
    rows: visible,
  });

  const onViewableItemsChanged = useCallback(
    ({ viewableItems }: { viewableItems: ViewToken<VisibleComment>[] }) => {
      let min = Infinity;
      for (const v of viewableItems)
        if (v.index != null && v.index < min) min = v.index;
      firstVisibleRef.current = Number.isFinite(min) ? min : -1;
    },
    [],
  );

  /** -1 while the post header is still on screen, else the first row index. */
  const currentIndex = useCallback((): number => {
    if (scrollYRef.current < headerHeightRef.current - 8) return -1;
    return firstVisibleRef.current;
  }, []);

  const scrollTo = useCallback(
    (index: number, viewPosition = 0, animated?: boolean) => {
      if (index < 0 || index >= visibleRef.current.length) return;
      jumpAnchorRef.current = { index: -1, rows: visibleRef.current };
      listRef.current?.scrollToIndex({
        index,
        animated: animated ?? !reduceRef.current,
        viewPosition,
      });
      // Viewability catches up asynchronously; assume we landed so a quick
      // second tap continues from here.
      firstVisibleRef.current = index;
    },
    [],
  );

  /** Next (1) / previous (-1) top-level comment; a warning tick at the end. */
  const jumpRoot = useCallback(
    (dir: 1 | -1): boolean => {
      const target = nextRootIndex(rootIndices, currentIndex(), dir);
      if (target == null) {
        playHaptic("warning");
        return false;
      }
      playHaptic("selection");
      scrollTo(target, 0);
      onJumpRef.current?.(target);
      return true;
    },
    [rootIndices, currentIndex, scrollTo],
  );

  /** The next of `indices` after the viewport (cycling) — the NEW chip. */
  const jumpToNextOf = useCallback(
    (indices: number[]) => {
      const anchor = jumpAnchorRef.current;
      const from =
        anchor.rows === visibleRef.current
          ? Math.max(currentIndex(), anchor.index)
          : currentIndex();
      const target = nextAfterWrapping(indices, from);
      if (target == null) return;
      playHaptic("selection");
      scrollTo(target, 0.2);
      jumpAnchorRef.current = { index: target, rows: visibleRef.current };
      onJumpRef.current?.(target);
    },
    [currentIndex, scrollTo],
  );

  /**
   * After collapsing row `index`: bring its header back if it's above you
   * (true when it was). `<=`: a row you've scrolled into is still ≥1%
   * visible, so it IS the first viewable row — its header is above the
   * viewport even though index === current.
   */
  const correctAfterCollapse = useCallback(
    (index: number): boolean => {
      if (index < 0 || index > currentIndex()) return false;
      scrollTo(index, 0);
      return true;
    },
    [currentIndex, scrollTo],
  );

  const waitingForTop = useRef(new Set<() => void>());
  /**
   * Runs `fn` once the thread is at its top: now, or when you're back there.
   * For what would push the comments down if it turned up while you read
   * them. No state for it: scrolling off the top shouldn't cost a render.
   */
  const whenAtTop = useCallback((fn: () => void): (() => void) => {
    if (scrollYRef.current <= SWAP_TOP_SLOP) {
      fn();
      return () => {};
    }
    waitingForTop.current.add(fn);
    return () => {
      waitingForTop.current.delete(fn);
    };
  }, []);

  const onScrollY = useCallback((y: number) => {
    scrollYRef.current = y;
    if (y <= SWAP_TOP_SLOP && waitingForTop.current.size > 0) {
      const fns = [...waitingForTop.current];
      waitingForTop.current.clear();
      fns.forEach((fn) => fn());
    }
    const off = headerHeightRef.current > 0 && y > headerHeightRef.current - 8;
    setHeaderOffscreen((prev) => (prev === off ? prev : off));
  }, []);
  /** A manual drag: the reader's position is the viewport again. */
  const onScrollBeginDrag = useCallback(() => {
    jumpAnchorRef.current = { index: -1, rows: visibleRef.current };
  }, []);
  const onHeaderLayout = useCallback((h: number) => {
    headerHeightRef.current = h;
  }, []);

  return {
    listRef,
    viewabilityConfig: VIEWABILITY,
    onViewableItemsChanged,
    currentIndex,
    scrollTo,
    rootIndices,
    indexById,
    jumpRoot,
    jumpToNextOf,
    correctAfterCollapse,
    whenAtTop,
    onScrollY,
    onScrollBeginDrag,
    onHeaderLayout,
    headerOffscreen,
    scrollYRef,
  };
}
