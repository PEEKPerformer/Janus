import { useSyncExternalStore } from "react";

import type { SourceAdapter } from "../core/adapter";
import type { JanusId } from "../core/ids";
import type { User } from "../core/model";
import {
  blockedVersion,
  isBlockedHere,
  noteBlocked,
  subscribeBlocked,
} from "../app/blockedUsers";
import { PROFILE_CACHE, profileUserKey } from "../app/userCaches";
import { showToast } from "./components/Toast";

/** Re-render when someone is blocked or unblocked. */
export function useBlockedVersion(): number {
  return useSyncExternalStore(subscribeBlocked, blockedVersion);
}

/** What you did since launch, which a profile already loaded can't know. */
const done = new Map<string, boolean>();
const doneKey = (adapter: SourceAdapter, userId: string) =>
  `${adapter.account.id}|${userId}`.toLowerCase();

/**
 * Is this person blocked by the account you'd act as? `user.blocked` is the
 * server's word, where it says (Reddit).
 */
export function isBlocked(
  adapter: SourceAdapter,
  userId: JanusId,
  user: User | undefined,
): boolean {
  return (
    done.get(doneKey(adapter, userId)) ??
    (isBlockedHere(adapter.account.id, userId) || !!user?.blocked)
  );
}

/**
 * Block or unblock someone on their network, as `adapter`'s account, and say
 * how it went. A block offers Undo. One that fails changes nothing and offers
 * another try, so what the button says stays true.
 */
export async function setBlocked(
  adapter: SourceAdapter,
  person: { id: JanusId; handle: string },
  blocked: boolean,
): Promise<void> {
  const verb = blocked ? "block" : "unblock";
  const again = (next: boolean) => ({
    label: next === blocked ? "Retry" : "Undo",
    onPress: () => void setBlocked(adapter, person, next),
  });
  try {
    await adapter.blockUser(person.id, blocked);
  } catch {
    showToast({
      message: `Couldn't ${verb} ${person.handle}`,
      icon: "alert-circle-outline",
      tone: "danger",
      haptic: "warning",
      action: again(blocked),
    });
    return;
  }
  const { account } = adapter;
  done.set(doneKey(adapter, person.id), blocked);
  PROFILE_CACHE.patch<User>(profileUserKey([account.id], person.id), (u) =>
    u ? { ...u, blocked } : u,
  );
  noteBlocked(account.id, person, blocked);
  showToast({
    message: blocked
      ? `Blocked ${person.handle}`
      : `Unblocked ${person.handle}`,
    icon: blocked ? "ban-outline" : "checkmark-circle",
    haptic: blocked ? "warning" : undefined,
    action: blocked ? again(false) : undefined,
  });
}
