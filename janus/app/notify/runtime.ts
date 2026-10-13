import type { AccountManager } from "../AccountManager";
import type { SourceAdapter } from "../../core/adapter";

/**
 * The background task's handle on the app's AccountManager. The task is
 * defined at module scope (it must exist before React mounts, for a headless
 * background launch), but accounts are only usable once JanusRoot's launch
 * (`prepareLaunch` → `manager.init()`) has restored them, so the task waits
 * for {@link markNotifyReady}.
 */
let manager: AccountManager | null = null;
let ready = false;
const waiters = new Set<() => void>();

export function setNotifyManager(m: AccountManager): void {
  manager = m;
}

/** Accounts are restored (JanusRoot finished its launch sequence). */
export function markNotifyReady(): void {
  ready = true;
  for (const w of waiters) w();
  waiters.clear();
}

/**
 * The signed-in adapters once the app has launched, or null if it doesn't
 * within `timeoutMs` (or no manager was registered).
 */
export function whenSignedIn(
  timeoutMs: number,
): Promise<SourceAdapter[] | null> {
  const read = () => (manager ? manager.signedInAdapters() : null);
  if (ready) return Promise.resolve(read());
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      waiters.delete(done);
      resolve(read());
    };
    const timer = setTimeout(() => {
      waiters.delete(done);
      resolve(null);
    }, timeoutMs);
    waiters.add(done);
  });
}

/** Test-only. */
export function __resetNotifyRuntime(): void {
  manager = null;
  ready = false;
  waiters.clear();
}
