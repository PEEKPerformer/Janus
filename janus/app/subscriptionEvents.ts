import type { Community } from "../core/model";
import { patchCachedSubscription } from "./communityAbout";

/**
 * A tiny process-wide "your subscriptions changed" signal.
 *
 * Follow/unfollow happens in several places (the feed's community header, the
 * community picker, the drawer's row menu), but the subscription list is read
 * by others (the drawer, the picker) from a shared disk cache that otherwise
 * only revalidates on a timer. Every writer emits here after a successful
 * `setSubscription`; every reader listens and patches/refetches, so a community
 * you just joined shows up in the drawer without a relaunch.
 *
 * Plain synchronous fan-out — no React, so non-UI code can emit too.
 */
export interface SubscriptionChange {
  communityId: string;
  subscribed: boolean;
  /** The community, when the emitter has it — lets listeners insert the row optimistically. */
  community?: Community;
}

type Listener = (change: SubscriptionChange) => void;

const listeners = new Set<Listener>();

/** Announce a follow/unfollow. Call after the adapter call succeeded. */
export function emitSubscriptionChanged(change: SubscriptionChange): void {
  patchCachedSubscription(change.communityId, change.subscribed);
  for (const fn of Array.from(listeners)) {
    try {
      fn(change);
    } catch {
      /* one bad listener must not starve the rest */
    }
  }
}

/** Subscribe to follow/unfollow events. Returns the unsubscribe function. */
export function onSubscriptionChanged(fn: Listener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
