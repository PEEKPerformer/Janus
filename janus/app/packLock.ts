import type { PackProgress } from "./packer";

/**
 * The process-wide packing state — a single-slot lock plus an observable
 * snapshot. Packing is a heavy, network-bound job; the manual Plane Mode button
 * and the background refresher must never run one on top of the other (double
 * the requests = the rate-limit bracket the app works to avoid). First caller
 * wins; the other no-ops.
 *
 * It's observable (not just a boolean) so the UI can reflect a pack started by
 * EITHER source — otherwise a background refresh is invisible on the screen and
 * the manual button looks dead while the lock is held. `source` lets the UI tell
 * "you started this" (a full progress takeover) from "this is the automatic one"
 * (a quiet banner).
 */
export type PackSource = "manual" | "background";

export interface PackState {
  packing: boolean;
  progress: PackProgress | null;
  source: PackSource | null;
  /** When the slot was claimed (drives the live ETA). */
  startedAt: number | null;
}

const IDLE: PackState = {
  packing: false,
  progress: null,
  source: null,
  startedAt: null,
};
let state: PackState = IDLE;
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

/** Claim the pack slot. Returns false if a pack is already running. */
export function beginPacking(
  source: PackSource,
  now: number = Date.now(),
): boolean {
  if (state.packing) return false;
  state = { packing: true, progress: null, source, startedAt: now };
  emit();
  return true;
}

export function reportPackProgress(progress: PackProgress | null): void {
  if (!state.packing) return;
  state = { ...state, progress };
  emit();
}

export function endPacking(): void {
  if (state === IDLE) return;
  state = IDLE;
  emit();
}

export function getPackState(): PackState {
  return state;
}

export function isPackingNow(): boolean {
  return state.packing;
}

export function subscribePack(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Resolves true once nothing is packing (immediately if idle), or false after
 * `timeoutMs` — used to hand the slot from a stopping automatic refresh to a
 * pack the user just asked for.
 */
export function waitForPackIdle(timeoutMs: number): Promise<boolean> {
  if (!state.packing) return Promise.resolve(true);
  return new Promise((resolve) => {
    const unsubscribe = subscribePack(() => {
      if (state.packing) return;
      clearTimeout(timer);
      unsubscribe();
      resolve(true);
    });
    const timer = setTimeout(() => {
      unsubscribe();
      resolve(false);
    }, timeoutMs);
  });
}

/** Test-only reset. */
export function __resetPackLock(): void {
  state = IDLE;
  listeners.clear();
}
