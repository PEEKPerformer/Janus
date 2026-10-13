import { AppState } from "react-native";

import { nativeConditions } from "./coremlEngine";
import { engineBackend } from "./pangramEngine";

/**
 * When background judging may run — the guardrails that keep "judge
 * everything" polite. Three device signals, one pure decision function:
 *
 *   app state     backgrounded → hold every unasked-for check (resume on
 *                 foreground); a backgrounded app has no reader to serve.
 *   Low Power     the user asked the phone to save energy → speculative
 *                 work (feed prefetch) holds; the thread they're reading
 *                 still fills in, at a slower pace.
 *   thermal       serious → only the open thread, slowly; critical → hold
 *                 everything but taps.
 *
 * A tap (priority 0) is never held: the user is literally waiting on it.
 *
 * The engine decides the baseline pace. The Neural Engine (~60 ms/check,
 * efficient silicon) runs back-to-back with only a yield between checks; the
 * CPU fallbacks (~0.5–5 s/check) keep the old breathers.
 */

export type ThermalState =
  | "nominal"
  | "fair"
  | "serious"
  | "critical"
  | "unknown";

export interface DeviceConditions {
  lowPower: boolean;
  thermal: ThermalState;
  /** False while the app is backgrounded. */
  active: boolean;
}

export type PauseReason = "background" | "lowPower" | "thermal";

/** Queue priorities: 0 tap · 1 auto (open thread) · 2 prefetch (feed) · 3 speculative. */
export type AiPriority = 0 | 1 | 2 | 3;

export interface Throttle {
  /** Non-null → hold jobs at this priority until conditions change. */
  pause: PauseReason | null;
  /** Breather before the next job at this priority (0 = just yield). */
  paceMs: number;
}

/** True when the engine is the fast path (Core ML on the Neural Engine). */
export function aiLensFastPath(backend = engineBackend()): boolean {
  return backend === "Neural Engine";
}

/** Baseline pace per priority on the slow (CPU) engines — unchanged from
 * the pre-ANE tuning: auto scans breathe 250 ms, prefetch 800 ms. */
const CPU_PACE: Record<AiPriority, number> = { 0: 0, 1: 250, 2: 800, 3: 800 };

/**
 * The guardrail table. Pure — the queue consults it before every job.
 */
export function throttleFor(
  priority: AiPriority,
  c: DeviceConditions,
  fast: boolean,
): Throttle {
  if (priority === 0) return { pause: null, paceMs: 0 };
  if (!c.active) return { pause: "background", paceMs: 0 };
  if (c.thermal === "critical") return { pause: "thermal", paceMs: 0 };
  if (c.thermal === "serious")
    return priority === 1
      ? { pause: null, paceMs: fast ? 500 : 1500 }
      : { pause: "thermal", paceMs: 0 };
  if (c.lowPower)
    return priority === 1
      ? { pause: null, paceMs: fast ? 250 : CPU_PACE[1] * 2 }
      : { pause: "lowPower", paceMs: 0 };
  const base = fast ? 0 : CPU_PACE[priority];
  // "fair" = warm, not hot: give speculative work a short breather so the
  // ANE runs at roughly half duty rather than flat out.
  if (c.thermal === "fair" && priority >= 2)
    return { pause: null, paceMs: Math.max(base, fast ? 60 : 800) };
  return { pause: null, paceMs: base };
}

/** "Paused: Low Power Mode" — copy for the settings status card. */
export function pauseLabel(reason: PauseReason): string {
  return reason === "background"
    ? "Paused while Janus is in the background"
    : reason === "lowPower"
      ? "Paused: Low Power Mode"
      : "Paused: phone is hot";
}

// --- Live conditions -------------------------------------------------------

const THERMALS: ThermalState[] = ["nominal", "fair", "serious", "critical"];
const asThermal = (s: string | undefined): ThermalState =>
  THERMALS.includes(s as ThermalState) ? (s as ThermalState) : "unknown";

const listeners = new Set<() => void>();
let unsubscribers: (() => void)[] | null = null;

function notify(): void {
  listeners.forEach((fn) => {
    try {
      fn();
    } catch {
      /* a listener must never break the others */
    }
  });
}

/**
 * Snapshot of the current conditions. The native reads are synchronous
 * property lookups (ProcessInfo), cheap enough to call before every job;
 * absent functions (older builds, Jest) read as "nothing to worry about".
 */
export function readConditions(): DeviceConditions {
  const nat = nativeConditions();
  let lowPower = false;
  let thermal: ThermalState = "unknown";
  try {
    lowPower = nat.isLowPowerMode?.() ?? false;
  } catch {
    /* keep default */
  }
  try {
    thermal = asThermal(nat.thermalState?.());
  } catch {
    /* keep default */
  }
  let active = true;
  try {
    active = AppState.currentState !== "background";
  } catch {
    /* keep default */
  }
  return { lowPower, thermal, active };
}

/**
 * Fires when any condition may have changed (app foreground/background,
 * Low Power toggled, thermal state moved). Listeners re-read with
 * {@link readConditions}. Native/AppState subscriptions are shared and
 * live only while someone is listening.
 */
export function subscribeConditions(fn: () => void): () => void {
  listeners.add(fn);
  if (!unsubscribers) {
    unsubscribers = [];
    try {
      const sub = AppState.addEventListener("change", () => notify());
      unsubscribers.push(() => sub.remove());
    } catch {
      /* no AppState (exotic test env) — foreground assumed */
    }
    try {
      const off = nativeConditions().subscribe?.(() => notify());
      if (off) unsubscribers.push(off);
    } catch {
      /* older native build — the queue's pause poll covers it */
    }
  }
  return () => {
    listeners.delete(fn);
    if (!listeners.size && unsubscribers) {
      unsubscribers.forEach((u) => u());
      unsubscribers = null;
    }
  };
}
