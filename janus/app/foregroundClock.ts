import { AppState } from "react-native";

/**
 * Foreground-only stopwatch for analytics durations. A feed load that starts,
 * then sits while the phone is locked and finishes on return, used to report
 * minutes of wall-clock "latency" (the 93 s offline/initial outlier). This
 * subtracts time spent in the background and says whether it happened.
 *
 * Only "background" counts as away: "inactive" (Control Center, the app
 * switcher) keeps JS running.
 */

let installed = false;
let awaySince: number | null = null;
let awayTotal = 0;
let transitions = 0;
const foregroundListeners = new Set<() => void>();

/** Feed an AppState change in (exported for tests). */
export function noteAppState(state: string, now: number = Date.now()): void {
  const away = state === "background";
  if (away && awaySince === null) {
    awaySince = now;
    transitions++;
  } else if (!away && awaySince !== null) {
    awayTotal += now - awaySince;
    awaySince = null;
    if (state === "active")
      foregroundListeners.forEach((fn) => {
        try {
          fn();
        } catch {
          /* a listener must never break the clock */
        }
      });
  }
}

function ensureInstalled(): void {
  if (installed) return;
  installed = true;
  try {
    if (AppState.currentState === "background") noteAppState("background");
    AppState.addEventListener("change", (s) => noteAppState(s));
  } catch {
    /* no AppState (node tests): always foreground */
  }
}

function awayMs(now: number): number {
  return awayTotal + (awaySince !== null ? now - awaySince : 0);
}

export interface ForegroundMark {
  at: number;
  away: number;
  transitions: number;
}

export function foregroundMark(now: number = Date.now()): ForegroundMark {
  ensureInstalled();
  return { at: now, away: awayMs(now), transitions };
}

/**
 * Time since `mark` minus any time spent backgrounded, and whether the app
 * went to the background in between (or is there now).
 */
export function foregroundElapsed(
  mark: ForegroundMark,
  now: number = Date.now(),
): { ms: number; backgrounded: boolean } {
  const ms = Math.max(0, now - mark.at - (awayMs(now) - mark.away));
  return {
    ms,
    backgrounded: transitions !== mark.transitions || awaySince !== null,
  };
}

/** Called each time the app returns to the foreground. */
export function onForeground(fn: () => void): () => void {
  ensureInstalled();
  foregroundListeners.add(fn);
  return () => {
    foregroundListeners.delete(fn);
  };
}

/** Test-only reset. */
export function __resetForegroundClock(): void {
  awaySince = null;
  awayTotal = 0;
  transitions = 0;
  foregroundListeners.clear();
}
