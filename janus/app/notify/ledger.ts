import { createMMKV } from "react-native-mmkv";

import type { UnreadCounts } from "../../core/adapter";

/**
 * The notified-ledger: per account, the ids already surfaced (a ring of the
 * last {@link LEDGER_CAP}), whether the account has been seeded (first poll
 * records the current inbox without alerting, so signing in never blasts the
 * backlog), and the last unread counts + page fetch time (the poller only
 * re-reads page 1 when a count moved or it's gone stale).
 *
 * Shared by every tier: the foreground toast and the background fetch both
 * record here, so an item never alerts twice — not after a relaunch, not
 * across foreground and background.
 *
 * Plus two app-wide stamps: when Janus was last in use (the digest's "away"
 * clock) and the last background run (shown in Settings, because whether
 * iOS ever runs it is the open question on a sideloaded install).
 */
const store = createMMKV({ id: "janus.notify.v1" });

export const LEDGER_CAP = 500;

export interface AccountLedger {
  seen: string[];
  seeded: boolean;
  counts?: UnreadCounts;
  /** When page 1 was last fetched (ms). */
  fetchedAt?: number;
}

const EMPTY: AccountLedger = { seen: [], seeded: false };

const ACCOUNT_PREFIX = "acct:";
const accountKey = (accountId: string) =>
  `${ACCOUNT_PREFIX}${accountId.toLowerCase()}`;

function parse<T>(raw: string | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function getAccountLedger(accountId: string): AccountLedger {
  const v = parse<Partial<AccountLedger>>(
    store.getString(accountKey(accountId)),
    EMPTY,
  );
  return {
    seen: Array.isArray(v.seen)
      ? v.seen.filter((x) => typeof x === "string")
      : [],
    seeded: v.seeded === true,
    counts:
      v.counts && typeof v.counts === "object"
        ? {
            inbox: Number(v.counts.inbox) || 0,
            messages: Number(v.counts.messages) || 0,
          }
        : undefined,
    fetchedAt: typeof v.fetchedAt === "number" ? v.fetchedAt : undefined,
  };
}

export function putAccountLedger(
  accountId: string,
  entry: AccountLedger,
): void {
  store.set(
    accountKey(accountId),
    JSON.stringify({ ...entry, seen: entry.seen.slice(-LEDGER_CAP) }),
  );
}

/**
 * Something was read, or marked unread, in Janus: the last known counts
 * follow, so that a check that fails later doesn't bring back what you
 * cleared. `delta` is the change; `"zero"` is mark all read. `accountIds`:
 * whose it was (omitted = every account). Nothing to do for an account that
 * was never counted.
 */
export function patchUnreadCounts(
  delta: number | "zero",
  accountIds?: readonly string[],
): void {
  const ids =
    accountIds ??
    store
      .getAllKeys()
      .filter((k) => k.startsWith(ACCOUNT_PREFIX))
      .map((k) => k.slice(ACCOUNT_PREFIX.length));
  for (const id of ids) {
    const ledger = getAccountLedger(id);
    if (!ledger.counts) continue;
    const { inbox, messages: dms } = ledger.counts;
    const total = delta === "zero" ? 0 : Math.max(0, inbox + dms + delta);
    // Which of the two it was isn't said: the inbox's, until that runs out.
    const messages = Math.min(dms, total);
    putAccountLedger(id, {
      ...ledger,
      counts: { inbox: total - messages, messages },
    });
  }
}

/**
 * Append ids to a seen ring (oldest dropped past the cap). Pure; an id
 * already present moves to the newest end so a still-unread item isn't
 * evicted while it keeps showing up.
 */
export function addSeen(
  seen: readonly string[],
  ids: readonly string[],
): string[] {
  if (ids.length === 0) return seen.slice(-LEDGER_CAP);
  const add = new Set(ids);
  const kept = seen.filter((id) => !add.has(id));
  return [...kept, ...ids].slice(-LEDGER_CAP);
}

/** Record ids as surfaced for an account (e.g. a test or a manual mark). */
export function markSeen(accountId: string, ids: readonly string[]): void {
  const cur = getAccountLedger(accountId);
  putAccountLedger(accountId, { ...cur, seen: addSeen(cur.seen, ids) });
}

/** Forget an account (signed out): its next sign-in re-seeds quietly. */
export function forgetAccount(accountId: string): void {
  store.remove(accountKey(accountId));
}

// --- App-wide stamps --------------------------------------------------------

const ACTIVE_KEY = "lastActiveAt";
const BG_KEY = "background";

/** When Janus was last in the foreground (ms), or null on a first launch. */
export function getLastActiveAt(): number | null {
  const v = Number(store.getString(ACTIVE_KEY));
  return Number.isFinite(v) && v > 0 ? v : null;
}

export function setLastActiveAt(at: number): void {
  store.set(ACTIVE_KEY, String(at));
}

export interface BackgroundRun {
  at: number;
  /** "new" (posted alerts) · "none" · "skipped" (off/offline) · "failed". */
  result: "new" | "none" | "skipped" | "failed";
  posted: number;
}

export function getLastBackgroundRun(): BackgroundRun | null {
  const v = parse<BackgroundRun | null>(store.getString(BG_KEY), null);
  return v && typeof v.at === "number" ? v : null;
}

export function setLastBackgroundRun(run: BackgroundRun): void {
  store.set(BG_KEY, JSON.stringify(run));
}
