import type { SourceAdapter, UnreadCounts } from "../../core/adapter";
import { NotAuthenticatedError, RateLimitError } from "../../core/errors";
import type { Notification } from "../../core/model";
import { isOffline } from "../offline";
import { atPriority, type RequestPriority } from "../../core/requestBudget";
import { diffNew } from "./diff";
import { getAccountLedger, putAccountLedger } from "./ledger";
import { accountPrefs, getNotifyPrefs } from "./prefs";
import { notifyKindOf, type FreshItem, type NotifyPrefs } from "./types";

/**
 * The shared inbox poller: one pass over every signed-in account. For Reddit
 * that is only the ACTIVE account: the other stored Reddit accounts would
 * need a cookie-jar swap, which only ever happens in the foreground at the
 * user's request (AccountManager.switchReddit) — never from here.
 *
 * Per account it reads the unread counts first (one cheap call), and reads
 * inbox page 1 only when there is something unread AND a count moved, the
 * account isn't seeded yet, or the last page read is over
 * {@link PAGE_STALE_MS} old. Page 1 goes through the ledger diff, which
 * yields the items to surface. Accounts run in parallel; one failing (rate
 * limited, signed out, offline) never wipes another's state or its ledger.
 *
 * Single-flight: a call while a pass is running joins it, so the foreground
 * loop, the Inbox button and the background task never double the requests.
 *
 * Request budget: a routine pass runs at BACKGROUND priority (paced, and
 * dropped — reported as `rateLimited` — when the origin's budget is low); a
 * forced one (Inbox focus, pull-to-refresh) at `visible`.
 */

export const PAGE_STALE_MS = 10 * 60_000;
/** iOS gives a background fetch ~30 s; stay well inside it. */
export const BACKGROUND_BUDGET_MS = 20_000;
const PAGE_LIMIT = 25;

export type PollError = "rateLimited" | "auth" | "network" | "timeout";

export interface AccountPoll {
  accountId: string;
  accountLabel: string;
  counts: UnreadCounts;
  /** Page 1 when it was read this pass; null when skipped. */
  items: Notification[] | null;
  fresh: FreshItem[];
  error?: PollError;
}

export interface PollResult {
  at: number;
  accounts: AccountPoll[];
  /** Every account's fresh items, newest first. */
  fresh: FreshItem[];
  /** Summed over accounts that answered. */
  unread: UnreadCounts;
  /** The whole pass was skipped (offline / nobody signed in). */
  skipped?: "offline" | "signedOut";
}

export interface PollOptions {
  now?: () => number;
  /** Abort page reads after this long (ms). */
  budgetMs?: number;
  /** Read page 1 whenever anything is unread (Inbox focus, manual refresh). */
  force?: boolean;
  prefs?: NotifyPrefs;
  /** Request-budget tier (default: background; `visible` when forced). */
  priority?: RequestPriority;
}

/** "u/alice" (Reddit) / "alice@lemmy.world" (Lemmy). */
export function accountLabel(a: Pick<SourceAdapter, "account">): string {
  const { source, username, instance } = a.account;
  return source === "reddit" ? `u/${username}` : `${username}@${instance}`;
}

async function readCounts(a: SourceAdapter): Promise<UnreadCounts> {
  if (a.getUnreadCounts) return a.getUnreadCounts();
  return { inbox: await a.getUnreadCount(), messages: 0 };
}

function classify(e: unknown): PollError {
  if (e instanceof RateLimitError) return "rateLimited";
  if (e instanceof NotAuthenticatedError) return "auth";
  if (e instanceof Error && e.name === "AbortError") return "timeout";
  return "network";
}

function withTimeout<T>(
  p: Promise<T>,
  ms: number,
  signal: AbortSignal,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const err = new Error("poll timed out");
      err.name = "AbortError";
      reject(err);
    }, ms);
    signal.addEventListener("abort", () => clearTimeout(timer));
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

async function pollAccount(
  account: SourceAdapter,
  prefs: NotifyPrefs,
  now: number,
  budgetMs: number,
  force: boolean,
  signal: AbortSignal,
  priority: RequestPriority,
): Promise<AccountPoll> {
  const a = atPriority(account, priority);
  const accountId = a.account.id;
  const label = accountLabel(a);
  const ledger = getAccountLedger(accountId);
  const base: AccountPoll = {
    accountId,
    accountLabel: label,
    counts: ledger.counts ?? { inbox: 0, messages: 0 },
    items: null,
    fresh: [],
  };
  // A Reddit account switch mid-pass changes who the adapter is: anything
  // read after it belongs to the new account and must not land in this
  // account's ledger (the switch itself refuses requests while it swaps).
  const switched = () => account.account.id !== accountId;
  let counts: UnreadCounts;
  try {
    counts = await withTimeout(readCounts(a), budgetMs, signal);
  } catch (e) {
    // Read again: something may have been marked read while this waited.
    const { counts: known = base.counts } = getAccountLedger(accountId);
    return { ...base, counts: known, error: classify(e) };
  }
  if (switched()) return { ...base, error: "auth" };
  const total = counts.inbox + counts.messages;
  const moved =
    !ledger.counts ||
    ledger.counts.inbox !== counts.inbox ||
    ledger.counts.messages !== counts.messages;
  const stale = !ledger.fetchedAt || now - ledger.fetchedAt > PAGE_STALE_MS;
  const needPage = total > 0 && (force || moved || stale || !ledger.seeded);

  if (!needPage) {
    // Nothing unread: an unseeded account is seeded with an empty page, so
    // the first reply after sign-in alerts.
    putAccountLedger(accountId, {
      ...ledger,
      counts,
      seeded: ledger.seeded || total === 0,
    });
    return { ...base, counts };
  }

  try {
    const page = await withTimeout(
      a.getInbox("all", { limit: PAGE_LIMIT, signal }),
      budgetMs,
      signal,
    );
    if (switched()) return { ...base, error: "auth" };
    const { fresh, ledger: next } = diffNew(
      page.items,
      ledger,
      accountPrefs(prefs, accountId),
      now,
    );
    putAccountLedger(accountId, { ...next, counts, fetchedAt: now });
    return {
      ...base,
      counts,
      items: page.items,
      fresh: fresh.map((item) => ({
        accountId,
        accountLabel: label,
        kind: notifyKindOf(item.kind)!,
        item,
      })),
    };
  } catch (e) {
    // Keep the old counts in the ledger so the next pass still sees "moved".
    return { ...base, counts, error: classify(e) };
  }
}

let inFlight: Promise<PollResult> | null = null;

/** One pass over `adapters` (the signed-in ones). See the module comment. */
export function pollInbox(
  adapters: readonly SourceAdapter[],
  opts: PollOptions = {},
): Promise<PollResult> {
  if (inFlight) return inFlight;
  const run = (async (): Promise<PollResult> => {
    const now = (opts.now ?? Date.now)();
    const empty: PollResult = {
      at: now,
      accounts: [],
      fresh: [],
      unread: { inbox: 0, messages: 0 },
    };
    const signedIn = adapters.filter((a) => !a.account.isGuest);
    if (signedIn.length === 0) return { ...empty, skipped: "signedOut" };
    if (isOffline()) return { ...empty, skipped: "offline" };
    const prefs = opts.prefs ?? getNotifyPrefs();
    const budgetMs = opts.budgetMs ?? BACKGROUND_BUDGET_MS;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), budgetMs);
    try {
      const accounts = await Promise.all(
        signedIn.map((a) =>
          pollAccount(
            a,
            prefs,
            now,
            budgetMs,
            !!opts.force,
            controller.signal,
            opts.priority ?? (opts.force ? "visible" : "background"),
          ),
        ),
      );
      const unread = { inbox: 0, messages: 0 };
      // A failed account contributes its last known counts (the badge
      // shouldn't drop to 0 on one timed-out request).
      for (const acc of accounts) {
        unread.inbox += acc.counts.inbox;
        unread.messages += acc.counts.messages;
      }
      const fresh = accounts
        .flatMap((acc) => acc.fresh)
        .sort((x, y) => y.item.createdAt - x.item.createdAt);
      return { at: now, accounts, fresh, unread };
    } finally {
      clearTimeout(timer);
    }
  })();
  inFlight = run;
  const clear = () => {
    if (inFlight === run) inFlight = null;
  };
  run.then(clear, clear);
  return run;
}

/** Test-only: drop a stuck in-flight pass. */
export function __resetPoller(): void {
  inFlight = null;
}
