import * as SecureStore from "expo-secure-store";

/**
 * Read Later — a local, account-free bookmark queue. Server-side "saved"
 * requires being signed in to that network; this works for everyone, on both
 * networks at once, and never leaves the device.
 *
 * Entries are small snapshots (title/community/source) keyed by JanusId, like
 * threadVisits — opening one refetches the live post through whichever
 * adapter owns it. Loaded once into memory; reads are synchronous.
 */

const KEY = "janus.readLater.v1";
const CAP = 300;

export interface ReadLaterEntry {
  /** Post JanusId. */
  id: string;
  title: string;
  community: string;
  source: string;
  commentCount: number;
  addedAt: number;
}

/** What a post needs to provide to be queued. */
export interface QueueablePost {
  id: string;
  title: string;
  community: { handle: string };
  source: string;
  commentCount: number;
}

let cache: Map<string, ReadLaterEntry> | null = null;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** Whatever was stored (or is in a backup), as entries; anything else is left out. */
export function coerceReadLater(raw: unknown): ReadLaterEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (e): e is ReadLaterEntry =>
        !!e && typeof e.id === "string" && typeof e.addedAt === "number",
    )
    .map((e) => ({
      id: e.id,
      title: str(e.title),
      community: str(e.community),
      source: str(e.source),
      commentCount: typeof e.commentCount === "number" ? e.commentCount : 0,
      addedAt: e.addedAt,
    }));
}

/**
 * Load the queue into memory once. Safe to call repeatedly. False when
 * storage couldn't be read: it isn't taken for empty, and the next call tries
 * again.
 */
export async function initReadLater(): Promise<boolean> {
  if (cache) return true;
  let raw: string | null;
  try {
    raw = await SecureStore.getItemAsync(KEY);
  } catch {
    return false;
  }
  try {
    const entries = coerceReadLater(raw ? JSON.parse(raw) : []);
    cache = new Map(entries.map((e) => [e.id, e]));
  } catch {
    cache = new Map(); // corrupt: unrecoverable either way
  }
  return true;
}

/** Synchronous — only meaningful after {@link initReadLater} resolves. */
export function isReadLater(id: string): boolean {
  return cache?.has(id) ?? false;
}

export function addReadLater(
  post: QueueablePost,
  now: number = Date.now(),
): void {
  if (!cache) cache = new Map();
  cache.delete(post.id); // re-adding bumps recency
  cache.set(post.id, {
    id: post.id,
    title: post.title,
    community: post.community.handle,
    source: post.source,
    commentCount: post.commentCount,
    addedAt: now,
  });
  if (cache.size > CAP) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  schedulePersist();
}

export function removeReadLater(id: string): void {
  cache?.delete(id);
  schedulePersist();
}

/** Toggle membership; returns the new state (true = now queued). */
export function toggleReadLater(
  post: QueueablePost,
  now: number = Date.now(),
): boolean {
  if (isReadLater(post.id)) {
    removeReadLater(post.id);
    return false;
  }
  addReadLater(post, now);
  return true;
}

/** Newest first. */
export function listReadLater(): ReadLaterEntry[] {
  if (!cache) return [];
  return [...cache.values()].sort((a, b) => b.addedAt - a.addedAt);
}

export function readLaterCount(): number {
  return cache?.size ?? 0;
}

export function clearReadLater(): void {
  cache = new Map();
  schedulePersist();
}

/**
 * The whole queue at once (a restored backup), oldest first like the store.
 * Written before it's shown, and a failed write throws and changes nothing.
 */
export async function replaceReadLater(
  list: readonly ReadLaterEntry[],
): Promise<void> {
  const next = new Map(list.slice(-CAP).map((e) => [e.id, e]));
  await SecureStore.setItemAsync(KEY, JSON.stringify([...next.values()]));
  cache = next;
}

function schedulePersist(): void {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    void flushReadLater();
  }, 1500);
  // A debounce must never hold a process open on its own (Node/Jest only —
  // RN timers are plain numbers).
  (persistTimer as { unref?: () => void }).unref?.();
}

/** Persist now (also used by tests to assert the written value). */
export async function flushReadLater(): Promise<void> {
  try {
    await SecureStore.setItemAsync(
      KEY,
      JSON.stringify([...(cache?.values() ?? [])]),
    );
  } catch {
    /* non-fatal */
  }
}

/** Test-only: drop in-memory state so each test starts clean. */
export function __resetReadLater(): void {
  cache = null;
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
}
