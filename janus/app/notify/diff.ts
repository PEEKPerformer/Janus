import type { Notification } from "../../core/model";
import { addSeen, type AccountLedger } from "./ledger";
import { notifyKindOf, type AccountNotifyPrefs } from "./types";

/** Items older than this never alert (a backlog surfacing on page 1). */
export const MAX_ALERT_AGE_MS = 7 * 24 * 60 * 60_000;

export interface DiffResult {
  /** Unread, never surfaced, an enabled kind — newest first. */
  fresh: Notification[];
  /** The ledger to persist: every id on the page recorded as seen. */
  ledger: AccountLedger;
}

/**
 * What's new on one account's inbox page 1, given its ledger. Pure.
 *
 *  - Only unread items alert; read state is always re-read from the server,
 *    so marking read anywhere (Janus, the web, another client) stops alerts.
 *  - The ledger is the dedupe point (ids, not timestamps): a Lemmy reply that
 *    federates late with an old `published` still alerts once.
 *  - First run (unseeded) records the page silently: signing in or turning
 *    notifications on never replays the backlog.
 *  - Every id on the page — read or not, enabled kind or not — is recorded, so
 *    flipping a kind on later, or marking something unread yourself, doesn't
 *    alert for old items.
 */
export function diffNew(
  items: readonly Notification[],
  ledger: AccountLedger,
  prefs: AccountNotifyPrefs,
  now: number,
): DiffResult {
  const oldestFirst = [...items].sort((a, b) => a.createdAt - b.createdAt);
  const nextLedger: AccountLedger = {
    ...ledger,
    seeded: true,
    seen: addSeen(
      ledger.seen,
      oldestFirst.map((n) => n.id),
    ),
  };
  if (!ledger.seeded) return { fresh: [], ledger: nextLedger };

  const seen = new Set(ledger.seen);
  const fresh = items
    .filter((n) => {
      if (n.read || seen.has(n.id)) return false;
      const kind = notifyKindOf(n.kind);
      if (!kind || !prefs[kind]) return false;
      // createdAt 0 = unknown time: let it through.
      return !n.createdAt || now - n.createdAt <= MAX_ALERT_AGE_MS;
    })
    .sort((a, b) => b.createdAt - a.createdAt);
  return { fresh, ledger: nextLedger };
}
