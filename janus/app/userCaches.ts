import {
  accountScopedKey,
  accountsOfKey,
  createIndexedCache,
} from "./accountCaches";
import { patchUnreadCounts } from "./notify/ledger";

/**
 * Profile + inbox disk caches (account-scoped, see `accountCaches`).
 *
 * Profile: the user header (`getUser`) and page 1 of each tab, per viewed
 * user AND per viewing account (vote state; the Saved tab exists only on your
 * own profile). Painted instantly — stale ones too, a profile barely moves —
 * then revalidated.
 *
 * Inbox: page 1 of the merged inbox per filter, the Messages list, plus the
 * bell's unread count, per signed-in account set. Mark read / mark all read patch these in
 * place, so a relaunch never resurrects unread state the user cleared.
 */
const DAY = 24 * 60 * 60_000;

export const PROFILE_FRESH_MS = 10 * 60_000;
export const PROFILE_CACHE = createIndexedCache("janus.profiles.v1", {
  maxEntries: 60,
  maxAgeMs: 7 * DAY,
});

/** The profile header (`User`) as seen by `viewerIds`. */
export function profileUserKey(viewerIds: string[], userId: string): string {
  return accountScopedKey(viewerIds, `user|${userId}`);
}

/** Page 1 of one profile tab as seen by `viewerIds`. */
export function profileTabKey(
  viewerIds: string[],
  userId: string,
  tab: string,
): string {
  return accountScopedKey(viewerIds, `tab|${userId}|${tab}`);
}

export const INBOX_FRESH_MS = 2 * 60_000;
export const UNREAD_FRESH_MS = 60_000;
export const INBOX_CACHE = createIndexedCache("janus.inbox.v1", {
  maxEntries: 20,
  maxAgeMs: 7 * DAY,
});

/** Page 1 of the merged inbox (one filter) for a signed-in account set. */
export function inboxKey(accountIds: string[], filter: string): string {
  return accountScopedKey(accountIds, `inbox|${filter}`);
}

/** The bell's summed unread count for a signed-in account set. */
export function unreadKey(accountIds: string[]): string {
  return accountScopedKey(accountIds, "unread");
}

export interface CachedInboxPage<T> {
  items: T[];
}

type ReadStateListener = (
  unreadDelta: number | "zero",
  /** Lowercased account ids; undefined = every account. */
  accounts: string[] | undefined,
) => void;
const readStateListeners = new Set<ReadStateListener>();

/** Hear about each {@link patchInboxReadState} (the live unread total does). */
export function onReadStatePatched(fn: ReadStateListener): () => void {
  readStateListeners.add(fn);
  return () => {
    readStateListeners.delete(fn);
  };
}

/**
 * Apply a read-state change to the cached inbox pages and nudge the cached
 * unread counts, keeping timestamps.
 *  - `ids`: the notifications whose state changed (`"all"` = every item).
 *  - `read`: the new state.
 *  - `unreadDelta`: added to each affected unread count (clamped at 0);
 *    `"zero"` clears them (mark all read).
 *  - `accounts`: the account(s) the change belongs to. Only cached account
 *    SETS containing one of them are touched — marking B's notification read
 *    mustn't lower the cached badge of {A} — and `"zero"` / `"all"` only
 *    apply to sets made up entirely of these accounts (a set with another
 *    account still has that account's unread). Omitted = every set.
 *
 * The poller's own counts are per account, and follow as well: they're what
 * the badge falls back on when an account can't be asked.
 */
export function patchInboxReadState(
  ids: readonly string[] | "all",
  read: boolean,
  unreadDelta: number | "zero",
  opts: { accounts?: readonly string[] } = {},
): void {
  const set = ids === "all" ? null : new Set(ids);
  const mine = opts.accounts?.map((a) => a.toLowerCase());
  const wholeSet = ids === "all" || unreadDelta === "zero";
  for (const l of readStateListeners) l(unreadDelta, mine);
  for (const key of INBOX_CACHE.keys()) {
    if (mine) {
      const owners = accountsOfKey(key);
      const touches = owners.some((o) => mine.includes(o));
      const covered =
        owners.length > 0 && owners.every((o) => mine.includes(o));
      if (!touches || (wholeSet && !covered)) continue;
    }
    if (key.endsWith("::unread")) {
      INBOX_CACHE.patch<number>(key, (n) =>
        unreadDelta === "zero"
          ? 0
          : Math.max(0, (typeof n === "number" ? n : 0) + unreadDelta),
      );
      continue;
    }
    INBOX_CACHE.patch<CachedInboxPage<{ id: string; read: boolean }>>(
      key,
      (page) =>
        page && Array.isArray(page.items)
          ? {
              ...page,
              items: page.items.map((n) =>
                !set || set.has(n.id) ? { ...n, read } : n,
              ),
            }
          : page,
    );
  }
  patchUnreadCounts(unreadDelta, mine);
}
