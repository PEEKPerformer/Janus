import { useSyncExternalStore } from "react";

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

/** Test-only. */
export function __resetLiveUnread(): void {
  live = null;
}
