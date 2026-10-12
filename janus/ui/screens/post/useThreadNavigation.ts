import { useCallback, useMemo, useRef, useState } from "react";
import type { FlashListRef, ViewToken } from "@shopify/flash-list";
import type { VisibleComment } from "../../../core/comment-tree";
import { playHaptic } from "../../haptics";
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
export function useThreadNavigation(visible: VisibleComment[]) {
  const listRef = useRef<FlashListRef<VisibleComment> | null>(null);
  const firstVisibleRef = useRef(-1);
  const scrollYRef = useRef(0);
  const headerHeightRef = useRef(0);
  const [headerOffscreen, setHeaderOffscreen] = useState(false);

  const rootIndices = useMemo(() => rootIndicesOf(visible), [visible]);
  const indexById = useMemo(() => indexByIdOf(visible), [visible]);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;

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
    (index: number, viewPosition = 0, animated = true) => {
      if (index < 0 || index >= visibleRef.current.length) return;
      listRef.current?.scrollToIndex({ index, animated, viewPosition });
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
      return true;
    },
    [rootIndices, currentIndex, scrollTo],
  );

  /** The next of `indices` after the viewport (cycling) — the NEW chip. */
  const jumpToNextOf = useCallback(
    (indices: number[]) => {
      const target = nextAfterWrapping(indices, currentIndex());
      if (target == null) return;
      playHaptic("selection");
      scrollTo(target, 0.2);
    },
    [currentIndex, scrollTo],
  );

  /** After collapsing row `index`: bring its header back if it's above you. */
  const correctAfterCollapse = useCallback(
    (index: number) => {
      if (index >= 0 && index < currentIndex()) scrollTo(index, 0);
    },
    [currentIndex, scrollTo],
  );

  const onScrollY = useCallback((y: number) => {
    scrollYRef.current = y;
    const off = headerHeightRef.current > 0 && y > headerHeightRef.current - 8;
    setHeaderOffscreen((prev) => (prev === off ? prev : off));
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
    onScrollY,
    onHeaderLayout,
    headerOffscreen,
    scrollYRef,
  };
}
