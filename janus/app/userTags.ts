import * as SecureStore from "expo-secure-store";

/**
 * RES-style user tags — a local label + color pinned to a username, shown
 * wherever that user appears. The classic power-user memory aid ("GPU expert",
 * "always wrong about batteries"), never sent anywhere.
 *
 * Keys are full unified handles ("u/name" or "name@instance", lowercased), so
 * tags are cross-network for free: a Reddit account and a Lemmy account each
 * carry their own tag, and the same tag UI works on both.
 */

const KEY = "janus.userTags.v1";
const CAP = 1000;

export interface UserTag {
  label: string;
  /** One of TAG_COLORS (hex). */
  color: string;
}

/** The fixed palette the editor offers — readable on light and dark cards. */
export const TAG_COLORS = [
  "#8b7cff", // lavender (brand)
  "#ff6a3d", // ember
  "#18d6a6", // mint
  "#3d9bff", // sky
  "#f9ca24", // gold
  "#e84393", // rose
] as const;

let cache: Map<string, UserTag> | null = null;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

// Null-safe: a demo/partial author can arrive without a handle.
const norm = (handle: string | null | undefined) =>
  (handle ?? "").trim().toLowerCase();

const LABEL_MAX = 40;

/** Whatever was stored (or is in a backup), as handle to tag. */
export function coerceUserTags(raw: unknown): Record<string, UserTag> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw as Record<string, unknown>).flatMap(([handle, v]) => {
      const tag = (v ?? {}) as Partial<Record<keyof UserTag, unknown>>;
      const label =
        typeof tag.label === "string"
          ? tag.label.trim().slice(0, LABEL_MAX)
          : "";
      if (!norm(handle) || !label) return [];
      const color =
        typeof tag.color === "string" && /^#[0-9a-f]{6}$/i.test(tag.color)
          ? tag.color
          : TAG_COLORS[0];
      return [[norm(handle), { label, color }]];
    }),
  );
}

/**
 * Load tags into memory once. Safe to call repeatedly. False when
 * storage couldn't be read: it isn't taken for empty, and the next call tries
 * again.
 */
export async function initUserTags(): Promise<boolean> {
  if (cache) return true;
  let raw: string | null;
  try {
    raw = await SecureStore.getItemAsync(KEY);
  } catch {
    return false;
  }
  try {
    cache = new Map(Object.entries(coerceUserTags(raw ? JSON.parse(raw) : {})));
  } catch {
    cache = new Map(); // corrupt: unrecoverable either way
  }
  return true;
}

/** Synchronous — only meaningful after {@link initUserTags} resolves. */
export function getUserTag(handle: string): UserTag | undefined {
  return cache?.get(norm(handle));
}

/** Set (or clear, with an empty label) the tag for a handle. */
export function setUserTag(handle: string, tag: UserTag): void {
  if (!cache) cache = new Map();
  const key = norm(handle);
  if (!tag.label.trim()) {
    cache.delete(key);
  } else {
    // Re-insert so Map order tracks recency (eviction drops the oldest).
    cache.delete(key);
    cache.set(key, {
      label: tag.label.trim().slice(0, LABEL_MAX),
      color: tag.color,
    });
    if (cache.size > CAP) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
  }
  schedulePersist();
}

export function removeUserTag(handle: string): void {
  cache?.delete(norm(handle));
  schedulePersist();
}

/** Every tag, oldest first (a backup reads them all). */
export function allUserTags(): Record<string, UserTag> {
  return Object.fromEntries(cache ?? new Map<string, UserTag>());
}

/**
 * Every tag at once (a restored backup). Written before it's shown, and a
 * failed write throws and changes nothing.
 */
export async function replaceUserTags(
  all: Record<string, UserTag>,
): Promise<void> {
  const next = new Map(Object.entries(all).slice(-CAP));
  await SecureStore.setItemAsync(KEY, JSON.stringify(Object.fromEntries(next)));
  cache = next;
}

function schedulePersist(): void {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    void flushUserTags();
  }, 1500);
  // A debounce must never hold a process open on its own (Node/Jest only —
  // RN timers are plain numbers).
  (persistTimer as { unref?: () => void }).unref?.();
}

/** Persist now (also used by tests to assert the written value). */
export async function flushUserTags(): Promise<void> {
  try {
    await SecureStore.setItemAsync(
      KEY,
      JSON.stringify(Object.fromEntries(cache ?? new Map())),
    );
  } catch {
    /* non-fatal */
  }
}

/** Test-only: drop in-memory state so each test starts clean. */
export function __resetUserTags(): void {
  cache = null;
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
}
