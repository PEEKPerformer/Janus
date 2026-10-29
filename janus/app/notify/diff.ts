import type { Notification } from "../../core/model";
import { addSeen, type AccountLedger } from "./ledger";
import { notifyKindOf, type AccountNotifyPrefs } from "./types";

/** Items older than this never alert (a backlog surfacing on page 1). */
export const MAX_ALERT_AGE_MS = 7 * 24 * 60 * 60_000;

export interface DiffResult {
  /** Unread, never surfaced, an enabled kind — newest first. */
  fresh: Notification[];
  /** The ledger to persist: every id and key on the page recorded as seen. */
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
 *  - Each item is recorded and checked by its id AND its dedupKey: Reddit's
 *    inbox routes name one reply differently (the JSON inbox by fullname,
 *    the app API and the notifications page by notification ids, which grow
 *    when a mention of it arrives) but key it alike, so a route switch never
 *    re-alerts. Ledgers from before keys were recorded hold ids only, which
 *    still match. One alert per key on a page, too.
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
    seen: addSeen(ledger.seen, oldestFirst.flatMap(marksOf)),
  };
  if (!ledger.seeded) return { fresh: [], ledger: nextLedger };

  const seen = new Set(ledger.seen);
  const alerted = new Set<string>();
  const fresh = items
    .filter((n) => {
      if (n.read || marksOf(n).some((m) => seen.has(m))) return false;
      const kind = notifyKindOf(n.kind);
      if (!kind || !prefs[kind]) return false;
      // createdAt 0 = unknown time: let it through.
      return !n.createdAt || now - n.createdAt <= MAX_ALERT_AGE_MS;
    })
    .sort((a, b) => b.createdAt - a.createdAt)
    .filter((n) => {
      const marks = marksOf(n);
      if (marks.some((m) => alerted.has(m))) return false;
      for (const m of marks) alerted.add(m);
      return true;
    });
  return { fresh, ledger: nextLedger };
}

/** What the ledger knows an item by: its id, and its dedupKey when it has one. */
function marksOf(n: Notification): string[] {
  return n.dedupKey ? [n.id, n.dedupKey] : [n.id];
}
