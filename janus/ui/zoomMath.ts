import { rubberBand } from "./motion";

/**
 * The arithmetic behind ZoomableImage, pure and callable from its UI-thread
 * gestures. Positions are measured from the page's centre: the picture is
 * drawn by translating, then scaling about that centre, so a point `p` of the
 * unzoomed picture appears at `t + p * scale`.
 */

/** Pinch limit for an ordinary picture. */
const MAX_SCALE = 4;
/** Hard ceiling, for pictures that start out as a thin strip. */
const MAX_STRIP_SCALE = 16;
/** Double-tap zoom for an ordinary picture. */
const DOUBLE_TAP_SCALE = 2.5;

/**
 * An image of `ratio` (width / height) fitted in the page. `ratio` 0 = not
 * known yet, so the page itself.
 */
export function fitSize(
  ratio: number,
  width: number,
  height: number,
): { width: number; height: number } {
  "worklet";
  if (!(ratio > 0)) return { width, height };
  const w = Math.min(width, height * ratio);
  return { width: w, height: w / ratio };
}

/** How far the picture may sit from centre before it shows a gap at its edge. */
export function panLimit(fitted: number, scale: number, page: number): number {
  "worklet";
  return Math.max(0, (fitted * scale - page) / 2);
}

/**
 * The offset that puts whatever was under `from` (at offset `t`, scale `s0`)
 * under `to` at scale `s1` — what keeps a pinch or a double-tap on its spot.
 */
export function offsetFor(
  from: number,
  to: number,
  t: number,
  s0: number,
  s1: number,
): number {
  "worklet";
  return to - ((from - t) * s1) / s0;
}

/** `v`, turning heavy once it's past ±`limit`. */
export function bandOffset(v: number, limit: number, page: number): number {
  "worklet";
  const over = Math.abs(v) - limit;
  if (over <= 0) return v;
  return (v < 0 ? -1 : 1) * (limit + rubberBand(over, page));
}

/** A pinch's scale, turning heavy below 1× and past `max`. */
export function bandScale(raw: number, max: number): number {
  "worklet";
  if (raw < 1) return 1 + rubberBand(raw - 1, 0.5);
  if (raw > max) return max + rubberBand(raw - max, max / 2);
  return raw;
}

/**
 * How far a picture can be pinched. A long screenshot fits the page as a thin
 * strip, where 4× may still not be readable: it can always reach twice the
 * page's width.
 */
export function maxScale(ratio: number, width: number, height: number): number {
  "worklet";
  const fit = fitSize(ratio, width, height);
  const strip = Math.max((2 * width) / fit.width, height / fit.height);
  return Math.min(MAX_STRIP_SCALE, Math.max(MAX_SCALE, strip));
}

/** Double-tap zoom: 2.5×, or a strip's full width when that's more. */
export function doubleTapScale(
  ratio: number,
  width: number,
  height: number,
): number {
  "worklet";
  const fill = width / fitSize(ratio, width, height).width;
  return Math.min(
    maxScale(ratio, width, height),
    Math.max(DOUBLE_TAP_SCALE, fill),
  );
}
