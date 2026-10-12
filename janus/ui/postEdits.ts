import type { Post } from "../core/model";

/**
 * A tiny process-wide "this post was edited" signal (W33). ComposeScreen's
 * edit mode emits the updated post after a successful save, then goes back;
 * every PostScreen showing that post listens and patches its local copy
 * (title, body, link, NSFW/spoiler) without refetching. Plain synchronous
 * fan-out, like app/subscriptionEvents.
 */
type Listener = (post: Post) => void;

const listeners = new Set<Listener>();

export function emitPostEdited(post: Post): void {
  for (const fn of Array.from(listeners)) {
    try {
      fn(post);
    } catch {
      /* one bad listener must not starve the rest */
    }
  }
}

/** Subscribe to post edits. Returns the unsubscribe function. */
export function onPostEdited(fn: Listener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
