import { accountScopedKey, createIndexedCache } from "./accountCaches";

/**
 * Profile + inbox disk caches (account-scoped, see `accountCaches`).
 *
 * Profile: the user header (`getUser`) and page 1 of each tab, per viewed
 * user AND per viewing account (vote state; the Saved tab exists only on your
 * own profile). Painted instantly — stale ones too, a profile barely moves —
 * then revalidated.
 *
 * Inbox: page 1 of the merged inbox per filter, plus the bell's unread
 * count, per signed-in account set. Mark read / mark all read patch these in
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

/**
 * Apply a read-state change to every cached inbox page (all filters, all
 * account sets) and nudge the cached unread counts, keeping timestamps.
 *  - `ids`: the notifications whose state changed (`"all"` = every item).
 *  - `read`: the new state.
 *  - `unreadDelta`: added to each cached unread count (clamped at 0);
 *    `"zero"` clears them (mark all read).
 */
export function patchInboxReadState(
  ids: readonly string[] | "all",
  read: boolean,
  unreadDelta: number | "zero",
): void {
  const set = ids === "all" ? null : new Set(ids);
  for (const key of INBOX_CACHE.keys()) {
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
}
