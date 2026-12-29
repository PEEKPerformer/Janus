import { useSyncExternalStore } from "react";
import { accountsOfKey } from "../app/accountCaches";
import type { PollResult } from "../app/notify/poller";
import { onReadStatePatched } from "../app/userCaches";

/**
 * The inbox poller's latest unread total (InboxPollerService publishes,
 * InboxButton reads). Its own module so the bell doesn't import the service.
 */
export interface LiveUnread {
  key: string;
  total: number;
  at: number;
}
let live: LiveUnread | null = null;
const liveListeners = new Set<() => void>();

export function publishUnread(next: LiveUnread): void {
  live = next;
  for (const l of liveListeners) l();
}

/**
 * The poller's latest unread total for this account set (`unreadKey`), with
 * when it was read — InboxButton shows it when it's newer than its own fetch.
 */
function subscribe(fn: () => void): () => void {
  liveListeners.add(fn);
  return () => {
    liveListeners.delete(fn);
  };
}
const snapshot = () => live;

export function useLiveUnread(key: string | null): LiveUnread | null {
  const snap = useSyncExternalStore(subscribe, snapshot);
  return snap && key && snap.key === key ? snap : null;
}

// Something was read (or unread) in Janus: the last polled total follows, so
// the bell agrees with what you just did instead of waiting for the next poll.
onReadStatePatched((delta, accounts) => {
  if (!live) return;
  const owners = accountsOfKey(live.key);
  const applies =
    !accounts ||
    (delta === "zero"
      ? owners.every((o) => accounts.includes(o))
      : owners.some((o) => accounts.includes(o)));
  if (!applies) return;
  const total = delta === "zero" ? 0 : Math.max(0, live.total + delta);
  if (total !== live.total) publishUnread({ ...live, total });
});

const pollListeners = new Set<(r: PollResult) => void>();

/** The poller read the inboxes: tell the screens that list them. */
export function publishPoll(result: PollResult): void {
  for (const l of [...pollListeners]) l(result);
}

/**
 * Hear about every inbox poll while a screen is up, so one that lists what
 * was polled can catch up. Returns the unsubscribe.
 */
export function onInboxPoll(fn: (r: PollResult) => void): () => void {
  pollListeners.add(fn);
  return () => {
    pollListeners.delete(fn);
  };
}

/** Reddit names differ in case between its routes, and ids carry the name. */
export function sameUser(a: string | undefined, b: string): boolean {
  return a?.toLowerCase() === b.toLowerCase();
}

/** Test-only. */
export function __resetLiveUnread(): void {
  live = null;
}
