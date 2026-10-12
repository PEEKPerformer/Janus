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
 * Sessions are keyed by id, so two mounted feeds (the root and a pushed
 * Community screen) can each have a live Reel without clobbering the other's
 * session. A feed re-opening its Reel unregisters its previous session first.
 *
 * Independently of any session, the last post the Reel showed is published
 * via {@link subscribeReelActive} — tagged with the session id — so a gallery
 * grid can scroll to it, following only the Reel IT opened.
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

const sessions = new Map<string, ReelSession>();
let latestId: string | null = null;
let seq = 0;

/** Register a live reel session; returns its id for the route. */
export function registerReelSession(session: ReelSession): string {
  seq += 1;
  const id = `reel-${seq}`;
  sessions.set(id, session);
  latestId = id;
  return id;
}

/**
 * Drop session `id`. `undefined` (a feed that never opened a Reel) is a
 * no-op — it must never drop another feed's live session.
 */
export function unregisterReelSession(id: string | undefined): void {
  if (id === undefined) return;
  sessions.delete(id);
  if (latestId === id) latestId = null;
}

/**
 * The session registered under `id` (omitted: the most recent one). A Reel
 * whose session was dropped gets null and uses its params.
 */
export function getReelSession(id?: string): ReelSession | null {
  const key = id ?? latestId;
  if (key === null) return null;
  return sessions.get(key) ?? null;
}

// --- Last active post (grid follows the reel) ------------------------------

let lastActive: string | null = null;
let lastActiveSession: string | undefined;
type ActiveListener = (postId: string | null, sessionId?: string) => void;
const activeListeners = new Set<ActiveListener>();

/**
 * The Reel landed on `postId`: publish it (with the session it belongs to)
 * and tell THAT session, if it's still registered. A session-less Reel
 * (params-only) never reaches another feed's session.
 */
export function reportReelActive(postId: string, sessionId?: string): void {
  if (lastActive !== postId || lastActiveSession !== sessionId) {
    lastActive = postId;
    lastActiveSession = sessionId;
    for (const l of [...activeListeners]) l(postId, sessionId);
  }
  if (sessionId !== undefined) sessions.get(sessionId)?.onActive?.(postId);
}

export function getLastReelActive(): string | null {
  return lastActive;
}

export function subscribeReelActive(fn: ActiveListener): () => void {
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
  sessions.clear();
  latestId = null;
  lastActive = null;
  lastActiveSession = undefined;
  activeListeners.clear();
}

/**
 * The list an OPEN Reel pages over, given what it showed last (`prev`) and
 * the feed's latest list (`next`). The Reel never blanks or swaps content
 * under the user:
 *  - an empty `next` (a feed mid-refresh) keeps `prev`;
 *  - a `next` that extends `prev` (same ids, same order, then more — a
 *    loadMore) is taken as is, picking up fresh objects for existing posts;
 *  - anything else (the feed refreshed behind the Reel) keeps `prev` in
 *    place — refreshed objects swapped in by id — and only APPENDS the posts
 *    `prev` doesn't have, so paging on still reaches new content.
 * `prev` is always a prefix of the result, so the post on screen (tracked by
 * id) never moves. Returns `prev` itself when nothing changed.
 */
export function mergeReelList<T extends { id: string }>(
  prev: readonly T[],
  next: readonly T[],
): readonly T[] {
  if (prev.length === 0) return next;
  if (next.length === 0 || next === prev) return prev;
  const extends_ =
    next.length >= prev.length && prev.every((p, i) => next[i].id === p.id);
  if (extends_) return next;
  const byId = new Map(next.map((p) => [p.id, p] as const));
  const seen = new Set(prev.map((p) => p.id));
  const extra = next.filter((p) => !seen.has(p.id));
  let changed = extra.length > 0;
  const kept = prev.map((p) => {
    const fresh = byId.get(p.id);
    if (fresh && fresh !== p) {
      changed = true;
      return fresh;
    }
    return p;
  });
  return changed ? [...kept, ...extra] : prev;
}
