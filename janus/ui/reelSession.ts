import { useSyncExternalStore } from "react";
import type { Post } from "../core/model";
import type { Vote } from "../core/vote";

/**
 * A live link between a feed and the full-screen Reel it opened.
 *
 * Navigation params are a frozen snapshot (and a large Post[] in params is a
 * liability), so a feed instead registers a session — the same module-singleton
 * indirection as {@link ./imageViewer} — and navigates with the returned id:
 *
 * ```ts
 * const sessionId = registerReelSession({
 *   getPosts: channel.get, subscribe: channel.subscribe,  // see createPostsChannel
 *   loadMore: feed.loadMore,
 *   onActive: (id) => markSeen(id),
 *   onVote: (id, s) => setVoteOverlay((o) => ({ ...o, [id]: s })),
 *   allowDownvote, isGuest: (p) => adapterForEntity(p).account.isGuest,
 * });
 * navigation.navigate("Reel", { postId, sessionId });
 * ```
 *
 * The Reel then pages over the feed's live list (new pages append as the feed
 * loads more), reports each page it lands on, and pushes vote/save results
 * back so the list isn't stale on return. A Reel whose `sessionId` doesn't
 * match the registered session (or that has none) falls back to
 * `route.params.posts`.
 *
 * Independently of any session, the last post the Reel showed is published
 * via {@link subscribeReelActive} so the gallery grid can scroll to it.
 */

export interface ReelVoteState {
  userVote: Vote;
  score: number;
  saved: boolean;
}

export interface ReelSession {
  /** Current posts, in feed order. Must return the SAME array until it changes. */
  getPosts(): Post[];
  /** Notify when getPosts() would return something new. */
  subscribe?(onChange: () => void): () => void;
  /** Ask the feed for its next page (the Reel calls this near the end). */
  loadMore?(): void;
  /** The Reel settled on this post. */
  onActive?(postId: string): void;
  /** A vote or save landed (optimistically, then confirmed) in the Reel. */
  onVote?(postId: string, state: ReelVoteState): void;
  /** Instance allows downvotes for this post (default true). */
  allowDownvote?(post: Post): boolean;
  /** The account that would vote on this post is a guest (default false). */
  isGuest?(post: Post): boolean;
}

let current: { id: string; session: ReelSession } | null = null;
let seq = 0;

/** Register `session` as THE live reel session; returns its id for the route. */
export function registerReelSession(session: ReelSession): string {
  seq += 1;
  const id = `reel-${seq}`;
  current = { id, session };
  return id;
}

/** Drop the session — only if `id` is still the registered one (or omitted). */
export function unregisterReelSession(id?: string): void {
  if (!current) return;
  if (id === undefined || current.id === id) current = null;
}

/**
 * The registered session. With an `id`, only when it's still that session —
 * a Reel opened from a stale or different feed gets null and uses its params.
 */
export function getReelSession(id?: string): ReelSession | null {
  if (!current) return null;
  if (id !== undefined && current.id !== id) return null;
  return current.session;
}

// --- Last active post (grid follows the reel) ------------------------------

let lastActive: string | null = null;
const activeListeners = new Set<(postId: string | null) => void>();

/** The Reel landed on `postId`: publish it and tell the session, if any. */
export function reportReelActive(postId: string, sessionId?: string): void {
  if (lastActive !== postId) {
    lastActive = postId;
    for (const l of [...activeListeners]) l(postId);
  }
  getReelSession(sessionId)?.onActive?.(postId);
}

export function getLastReelActive(): string | null {
  return lastActive;
}

export function subscribeReelActive(
  fn: (postId: string | null) => void,
): () => void {
  activeListeners.add(fn);
  return () => {
    activeListeners.delete(fn);
  };
}

// --- Posts channel ----------------------------------------------------------

export interface PostsChannel {
  get(): Post[];
  set(posts: Post[]): void;
  subscribe(onChange: () => void): () => void;
}

/**
 * A tiny external store a feed can push its current list into (in an effect),
 * giving a session the stable `getPosts`/`subscribe` pair it needs.
 */
export function createPostsChannel(initial: Post[] = []): PostsChannel {
  let posts = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => posts,
    set: (next) => {
      if (next === posts) return;
      posts = next;
      for (const l of [...listeners]) l();
    },
    subscribe: (fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
  };
}

const noopSubscribe = () => () => {};

/** Posts from `session` (live) or `fallback` when there's no session. */
export function useReelSessionPosts(
  session: ReelSession | null,
  fallback: Post[],
): Post[] {
  return useSyncExternalStore(
    session?.subscribe ? session.subscribe : noopSubscribe,
    session ? session.getPosts : () => fallback,
    session ? session.getPosts : () => fallback,
  );
}

/** Test hook. */
export function __resetReelSession(): void {
  current = null;
  lastActive = null;
  activeListeners.clear();
}
