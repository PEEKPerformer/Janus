import { useEffect, useState } from "react";
import { AccessibilityInfo } from "react-native";
import type { WithSpringConfig } from "react-native-reanimated";

/**
 * Janus's motion vocabulary — one small, shared set of springs so every
 * interactive surface moves with the same hand. This is the thing that reads as
 * "calibrated" rather than "animated": consistency, plus spring physics instead
 * of duration easing.
 *
 * The personality lives almost entirely in `dampingRatio`. Apollo sat around
 * ~0.8 — a barely-perceptible overshoot that reads as "alive". 1.0 is critically
 * damped and feels stiff/cheap; below ~0.6 reads as a toy. Pick a spring by
 * intent, never hand-roll per component:
 *
 *  - `snappy`  — controls, chips, press states, swipe snap-back. Quick, with the
 *                faintest overshoot. The default for anything the finger drives.
 *  - `gentle`  — sheets, drawers, screen transitions. Smooth, almost no bounce.
 *  - `playful` — a committed, celebratory action (a landed vote/save). A visible
 *                bounce — used sparingly, as a reward.
 *
 * Pass the finger's release velocity into `withSpring(target, { ...SPRING.x,
 * velocity })` so motion continues your throw instead of restarting — that
 * velocity hand-off is most of why a gesture feels physical.
 */
export const SPRING: Record<"snappy" | "gentle" | "playful", WithSpringConfig> =
  {
    snappy: { duration: 320, dampingRatio: 0.82 },
    gentle: { duration: 420, dampingRatio: 0.9 },
    playful: { duration: 480, dampingRatio: 0.62 },
  };

/** Press-down dip for any tappable cell/button; springs back with `snappy`. */
export const PRESS_SCALE = 0.97;

/**
 * The few places a fixed duration beats a spring — exits, where nothing is
 * being thrown and the surface just needs to get out of the way.
 *
 *  - `dismiss` — a sheet/drawer sliding out (the Sheet's `onDismissed` fires
 *                when this completes).
 *  - `fade`    — a toast or overlay fading in/out (and the Reduce Motion
 *                replacement for a slide).
 *  - `toast`   — how long a toast stays up; `toastWithAction` when it carries
 *                an Undo-style button the user needs time to reach.
 */
export const DURATION = {
  dismiss: 190,
  fade: 180,
  toast: 3000,
  toastWithAction: 5000,
} as const;

/**
 * Live iOS "Reduce Motion" preference, for the JS-driven animations Reanimated
 * doesn't already adapt (RN `Animated` loops, layout choreography). Reanimated
 * springs/timings respect the system setting on their own.
 */
// Last known Reduce Motion state, shared by every hook instance. Each new
// mount seeds from it, so a video card mounted after the first answer never
// renders one "motion allowed" frame (and starts its player) before the
// async query lands.
let reduceMotionOn = false;
let reducePrimed = false;
const reduceListeners = new Set<(on: boolean) => void>();

function setReduceMotion(on: boolean): void {
  if (on === reduceMotionOn) return;
  reduceMotionOn = on;
  for (const l of reduceListeners) l(on);
}

function primeReduceMotion(): void {
  if (reducePrimed) return;
  reducePrimed = true;
  void Promise.resolve(AccessibilityInfo.isReduceMotionEnabled?.())
    .then((v) => setReduceMotion(!!v))
    .catch(() => {});
  AccessibilityInfo.addEventListener?.("reduceMotionChanged", (v: boolean) =>
    setReduceMotion(!!v),
  );
}

/** Last known Reduce Motion state (false until the first native answer). */
export function isReduceMotionOn(): boolean {
  primeReduceMotion();
  return reduceMotionOn;
}

/** Test hook: set (or with `undefined`, forget) the cached state. */
export function __setReduceMotion(on: boolean | undefined): void {
  if (on === undefined) {
    reducePrimed = false;
    setReduceMotion(false);
    return;
  }
  reducePrimed = true;
  setReduceMotion(on);
}

export function useReduceMotion(): boolean {
  const [reduced, setReduced] = useState(isReduceMotionOn);
  useEffect(() => {
    primeReduceMotion();
    setReduced(reduceMotionOn);
    reduceListeners.add(setReduced);
    return () => {
      reduceListeners.delete(setReduced);
    };
  }, []);
  return reduced;
}

/**
 * iOS rubber-band resistance. Past a limit, motion shouldn't track 1:1 — it
 * should get "heavy", signalling you've gone as far as the surface allows. Feed
 * `overshoot` (px beyond the limit) and the surface `dimension`; returns the
 * damped offset, asymptotically approaching `dimension` no matter how hard you
 * pull. Constant 0.55 matches UIScrollView's feel. Runs on the UI thread.
 */
export function rubberBand(
  overshoot: number,
  dimension: number,
  c = 0.55,
): number {
  "worklet";
  const x = Math.abs(overshoot);
  const damped = (1 - 1 / ((x * c) / dimension + 1)) * dimension;
  return overshoot < 0 ? -damped : damped;
}
