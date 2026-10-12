import {
  firstPositionAtOrAfter,
  nextAfterWrapping,
  nextRootIndex,
  rootIndicesOf,
} from "../screens/post/threadNav";
import type { VisibleComment } from "../../core/comment-tree";

const row = (depth: number, loadMore = false) =>
  ({
    comment: { id: `c${Math.random()}` },
    depth,
    loadMore: loadMore
      ? { kind: "count-only", missingCount: 1, depth }
      : undefined,
  }) as unknown as VisibleComment;

describe("thread navigation (T8)", () => {
  // roots at 0, 3, 5; replies and a load-more row in between.
  const visible = [row(0), row(1), row(2, true), row(0), row(1), row(0)];
  const roots = rootIndicesOf(visible);

  it("finds the top-level rows, skipping replies and load-more rows", () => {
    expect(roots).toEqual([0, 3, 5]);
  });

  it("jumps to the next root after the first row on screen, not a tap counter", () => {
    expect(nextRootIndex(roots, -1, 1)).toBe(0); // header showing
    expect(nextRootIndex(roots, 0, 1)).toBe(3);
    // Manually scrolled into root 3's replies: next is 5, not "the 2nd root".
    expect(nextRootIndex(roots, 4, 1)).toBe(5);
  });

  it("does not wrap past the last root (the caller plays a warning)", () => {
    expect(nextRootIndex(roots, 5, 1)).toBeNull();
  });

  it("long-press goes to the previous root relative to the viewport", () => {
    expect(nextRootIndex(roots, 4, -1)).toBe(3);
    expect(nextRootIndex(roots, 3, -1)).toBe(0);
    expect(nextRootIndex(roots, 0, -1)).toBeNull();
  });

  it("NEW jumps cycle from the viewport", () => {
    expect(nextAfterWrapping([2, 7, 9], 3)).toBe(7);
    expect(nextAfterWrapping([2, 7, 9], 9)).toBe(2);
    expect(nextAfterWrapping([], 0)).toBeNull();
  });

  it("a fresh search lands on the first hit at or after the viewport", () => {
    expect(firstPositionAtOrAfter([1, 4, 8], 4)).toBe(1);
    expect(firstPositionAtOrAfter([1, 4, 8], 5)).toBe(2);
    expect(firstPositionAtOrAfter([1, 4, 8], 9)).toBe(0);
  });
});
