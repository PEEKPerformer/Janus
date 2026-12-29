/**
 * useThreadNavigation regressions (wave-2 review): the NEW chip must advance
 * past its own target even though viewability reports a row above it, and
 * collapsing the first (partly scrolled-past) row must bring its header back.
 */
import { act, renderHook } from "@testing-library/react-native";
import { useThreadNavigation } from "../screens/post/useThreadNavigation";
import type { VisibleComment } from "../../core/comment-tree";

const row = (i: number) =>
  ({
    comment: { id: `c${i}` },
    depth: 0,
    descendantCount: 0,
    hasChildren: false,
    collapsed: false,
  }) as unknown as VisibleComment;

const rows = Array.from({ length: 20 }, (_, i) => row(i));

function setup() {
  const scrollToIndex = jest.fn();
  const hook = renderHook(() => useThreadNavigation(rows));
  hook.result.current.listRef.current = {
    scrollToIndex,
  } as never;
  // Header scrolled off: currentIndex() reports the first viewable row.
  act(() => {
    hook.result.current.onHeaderLayout(100);
    hook.result.current.onScrollY(500);
  });
  const viewable = (...idx: number[]) =>
    act(() =>
      hook.result.current.onViewableItemsChanged({
        viewableItems: idx.map((index) => ({ index })) as never,
      }),
    );
  return { hook, scrollToIndex, viewable };
}

describe("NEW chip (review #1)", () => {
  it("advances past the last target even when rows above it are on screen", () => {
    const { hook, scrollToIndex, viewable } = setup();
    viewable(0, 1, 2);
    act(() => hook.result.current.jumpToNextOf([5, 10, 15]));
    expect(scrollToIndex).toHaveBeenLastCalledWith(
      expect.objectContaining({ index: 5, viewPosition: 0.2 }),
    );
    // Landed at viewPosition 0.2: rows 3,4 above the target are visible, so
    // viewability says the reader is at 3 — the next tap must still go to 10.
    viewable(3, 4, 5, 6);
    act(() => hook.result.current.jumpToNextOf([5, 10, 15]));
    expect(scrollToIndex).toHaveBeenLastCalledWith(
      expect.objectContaining({ index: 10 }),
    );
    viewable(8, 9, 10, 11);
    act(() => hook.result.current.jumpToNextOf([5, 10, 15]));
    expect(scrollToIndex).toHaveBeenLastCalledWith(
      expect.objectContaining({ index: 15 }),
    );
    // Then it cycles.
    viewable(13, 14, 15);
    act(() => hook.result.current.jumpToNextOf([5, 10, 15]));
    expect(scrollToIndex).toHaveBeenLastCalledWith(
      expect.objectContaining({ index: 5 }),
    );
  });

  it("a manual drag hands position back to the viewport", () => {
    const { hook, scrollToIndex, viewable } = setup();
    viewable(0, 1);
    act(() => hook.result.current.jumpToNextOf([5, 10, 15]));
    // The reader drags back up to the top.
    act(() => hook.result.current.onScrollBeginDrag());
    viewable(0, 1, 2);
    act(() => hook.result.current.jumpToNextOf([5, 10, 15]));
    expect(scrollToIndex).toHaveBeenLastCalledWith(
      expect.objectContaining({ index: 5 }),
    );
  });
});

describe("landing after a fold", () => {
  it("puts a comment at a given height once the rows have changed, at once", () => {
    const scrollToIndex = jest.fn();
    const hook = renderHook(
      ({ rows: r }: { rows: VisibleComment[] }) => useThreadNavigation(r),
      { initialProps: { rows } },
    );
    hook.result.current.listRef.current = {
      scrollToIndex,
      getLayout: (i: number) => ({ y: i * 100 }),
      getFirstItemOffset: () => 300,
    } as never;
    act(() => hook.result.current.onScrollY(1200));
    expect(hook.result.current.placeOf(10)).toBe(100);
    hook.result.current.landOn("c12", 80);
    hook.rerender({ rows });
    expect(scrollToIndex).not.toHaveBeenCalled();
    hook.rerender({ rows: [...rows.slice(0, 5), ...rows.slice(12)] });
    expect(scrollToIndex).toHaveBeenCalledTimes(1);
    expect(scrollToIndex).toHaveBeenLastCalledWith({
      index: 5,
      animated: false,
      viewPosition: 0,
      viewOffset: -80,
    });
    // Once: later changes leave the reader alone.
    hook.rerender({ rows: rows.slice(3) });
    expect(scrollToIndex).toHaveBeenCalledTimes(1);
  });
});

describe("collapse correction (review #10)", () => {
  it("collapsing the first viewable row (scrolled into) scrolls to its header", () => {
    const { hook, scrollToIndex, viewable } = setup();
    viewable(4, 5, 6);
    act(() => hook.result.current.correctAfterCollapse(4));
    expect(scrollToIndex).toHaveBeenLastCalledWith(
      expect.objectContaining({ index: 4, viewPosition: 0 }),
    );
  });

  it("leaves rows below the top alone", () => {
    const { hook, scrollToIndex, viewable } = setup();
    viewable(4, 5, 6);
    act(() => hook.result.current.correctAfterCollapse(5));
    expect(scrollToIndex).not.toHaveBeenCalled();
  });
});
