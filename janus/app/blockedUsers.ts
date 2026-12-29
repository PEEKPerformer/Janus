import { createMMKV } from "react-native-mmkv";

/**
 * Who you blocked from Janus, per account. Blocks live on Reddit or the
 * instance, and neither says so cheaply: a Lemmy profile has no blocked flag,
 * and the list of them comes only with the whole site answer (1.7 MB on some
 * instances). This is what lets a profile offer Unblock later, and Settings
 * list them. Blocks made on the website aren't here.
 */
const store = createMMKV({ id: "janus.blockedUsers.v1" });

export interface BlockedUser {
  /** The user's JanusId. */
  id: string;
  handle: string;
  at: number;
}

const keyOf = (accountId: string) => accountId.toLowerCase();
const listeners = new Set<() => void>();
let version = 0;

/** Newest first. */
export function listBlocked(accountId: string): BlockedUser[] {
  try {
    const raw = store.getString(keyOf(accountId));
    const list = raw ? (JSON.parse(raw) as BlockedUser[]) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export function isBlockedHere(accountId: string, userId: string): boolean {
  const id = userId.toLowerCase();
  return listBlocked(accountId).some((u) => u.id.toLowerCase() === id);
}

/** Record that `accountId` blocked (or unblocked) someone. */
export function noteBlocked(
  accountId: string,
  user: { id: string; handle: string },
  blocked: boolean,
  now: number = Date.now(),
): void {
  const id = user.id.toLowerCase();
  const rest = listBlocked(accountId).filter((u) => u.id.toLowerCase() !== id);
  const next = blocked
    ? [{ id: user.id, handle: user.handle, at: now }, ...rest]
    : rest;
  store.set(keyOf(accountId), JSON.stringify(next));
  version++;
  for (const l of [...listeners]) l();
}

export function subscribeBlocked(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Changes with every block: a `useSyncExternalStore` snapshot. */
export function blockedVersion(): number {
  return version;
}
