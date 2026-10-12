/**
 * Pure navigation maths for the thread list (jump FAB, NEW chip, search),
 * kept out of the hooks so it unit-tests without a list. Every function works
 * on indices into the flattened `visible` rows and a "current" index — the
 * first row on screen, or -1 while the post header is still showing.
 */
import type { VisibleComment } from "../../../core/comment-tree";

/** Indices of the top-level comment rows (load-more rows excluded). */
export function rootIndicesOf(visible: VisibleComment[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < visible.length; i++)
    if (!visible[i].loadMore && visible[i].depth === 0) out.push(i);
  return out;
}

/** comment id → row index (comment rows only). */
export function indexByIdOf(visible: VisibleComment[]): Map<string, number> {
  const m = new Map<string, number>();
  visible.forEach((v, i) => {
    if (!v.loadMore) m.set(v.comment.id as string, i);
  });
  return m;
}

/**
 * The next (dir 1) or previous (dir -1) top-level comment relative to the
 * viewport — never a stale tap counter. Null when there's nowhere to go (the
 * caller plays a "warning" haptic instead of silently wrapping).
 */
export function nextRootIndex(
  rootIndices: number[],
  current: number,
  dir: 1 | -1,
): number | null {
  if (dir === 1) {
    for (const r of rootIndices) if (r > current) return r;
    return null;
  }
  for (let i = rootIndices.length - 1; i >= 0; i--)
    if (rootIndices[i] < current) return rootIndices[i];
  return null;
}

/**
 * The first of `sorted` strictly after `current`, wrapping to the first one
 * when the viewport is already past them all (NEW comments cycle). Null when
 * `sorted` is empty.
 */
export function nextAfterWrapping(
  sorted: number[],
  current: number,
): number | null {
  if (sorted.length === 0) return null;
  for (const i of sorted) if (i > current) return i;
  return sorted[0];
}

/**
 * Position (into `sorted`) of the first entry at or after `current` — where a
 * fresh search lands relative to what you're reading. Wraps to 0.
 */
export function firstPositionAtOrAfter(
  sorted: number[],
  current: number,
): number {
  const p = sorted.findIndex((i) => i >= current);
  return p < 0 ? 0 : p;
}
