import type { BudgetStatus } from "../core/requestBudget";

/**
 * Settings → About → Network: one row per origin's request budget
 * ("Reddit requests · 42/100 this window"). Pure formatting, so it's tested
 * without rendering.
 */

/** "42/100 this window" (≈ while the window is a local estimate). */
export function budgetValueLabel(s: BudgetStatus): string {
  return `${s.fromHeaders ? "" : "≈"}${s.used}/${s.limit} this window`;
}

function duration(sec: number): string {
  if (sec < 60) return `${sec} s`;
  const m = Math.floor(sec / 60);
  const r = sec % 60;
  return r ? `${m} m ${r} s` : `${m} m`;
}

/** "Resets in 3 m 5 s · 2 queued · 1 deferred" (+ a 429 pause when on). */
export function budgetDetailLabel(s: BudgetStatus): string {
  const parts: string[] = [];
  if (s.pausedForSeconds > 0)
    parts.push(
      `Rate limited — background paused ${duration(s.pausedForSeconds)}`,
    );
  else parts.push(`Resets in ${duration(s.resetInSeconds)}`);
  const queued = s.queued.interactive + s.queued.visible + s.queued.background;
  if (s.inFlight) parts.push(`${s.inFlight} in flight`);
  if (queued) parts.push(`${queued} queued`);
  if (s.deferred) parts.push(`${s.deferred} deferred`);
  if (s.coalesced) parts.push(`${s.coalesced} shared`);
  if (!s.healthy && s.pausedForSeconds === 0)
    parts.push("background work held");
  return parts.join(" · ");
}

/** One line for the clipboard (bug reports). */
export function budgetDiagnostics(origin: string, s: BudgetStatus): string {
  return [
    `${origin}: ${s.used}/${s.limit}`,
    `remaining ${s.remaining}`,
    `reset ${s.resetInSeconds}s`,
    s.fromHeaders ? "headers" : "estimate",
    `paused ${s.pausedForSeconds}s`,
    `sent ${s.sent}`,
    `deferred ${s.deferred}`,
    `shared ${s.coalesced}`,
    `429s ${s.rateLimited}`,
  ].join(", ");
}
