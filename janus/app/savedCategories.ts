import * as SecureStore from "expo-secure-store";

/**
 * Saved-post categories — RES-style organization layered over both networks'
 * saved content. Reddit and Lemmy each keep a flat "saved" list server-side;
 * this local overlay files any saved item (post or comment, either network —
 * keys are JanusIds) into a named category, so "Recipes", "Buildapc parts",
 * "Churning datapoints" stop being one undifferentiated pile.
 */

const KEY = "janus.savedCategories.v1";
const CAP = 2000;

let cache: Map<string, string> | null = null;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

const NAME_MAX = 40;

/** Whatever was stored (or is in a backup), as item id to category name. */
export function coerceSavedCategories(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw as Record<string, unknown>).flatMap(([id, v]) => {
      const name = typeof v === "string" ? v.trim().slice(0, NAME_MAX) : "";
      return name ? [[id, name]] : [];
    }),
  );
}

/**
 * Load assignments into memory once. Safe to call repeatedly. False when
 * storage couldn't be read: it isn't taken for empty, and the next call tries
 * again.
 */
export async function initSavedCategories(): Promise<boolean> {
  if (cache) return true;
  let raw: string | null;
  try {
    raw = await SecureStore.getItemAsync(KEY);
  } catch {
    return false;
  }
  try {
    cache = new Map(
      Object.entries(coerceSavedCategories(raw ? JSON.parse(raw) : {})),
    );
  } catch {
    cache = new Map(); // corrupt: unrecoverable either way
  }
  return true;
}

/** Synchronous — only meaningful after {@link initSavedCategories} resolves. */
export function getCategory(id: string): string | undefined {
  return cache?.get(id);
}

/** Assign (or clear, with null/empty) the category for a saved item. */
export function setCategory(id: string, category: string | null): void {
  if (!cache) cache = new Map();
  const name = category?.trim().slice(0, NAME_MAX);
  if (!name) {
    cache.delete(id);
  } else {
    cache.delete(id); // re-insert so Map order tracks recency
    cache.set(id, name);
    if (cache.size > CAP) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
  }
  schedulePersist();
}

/** Every assignment, oldest first (a backup reads them all). */
export function allCategories(): Record<string, string> {
  return Object.fromEntries(cache ?? new Map<string, string>());
}

/**
 * Every assignment at once (a restored backup). Written before it's shown, and
 * a failed write throws and changes nothing.
 */
export async function replaceCategories(
  all: Record<string, string>,
): Promise<void> {
  const next = new Map(Object.entries(all).slice(-CAP));
  await SecureStore.setItemAsync(KEY, JSON.stringify(Object.fromEntries(next)));
  cache = next;
}

/** Distinct category names, alphabetical — drives the filter chips. */
export function listCategories(): string[] {
  if (!cache) return [];
  return [...new Set(cache.values())].sort((a, b) => a.localeCompare(b));
}

function schedulePersist(): void {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    void flushSavedCategories();
  }, 1500);
  // A debounce must never hold a process open on its own (Node/Jest only —
  // RN timers are plain numbers).
  (persistTimer as { unref?: () => void }).unref?.();
}

/** Persist now (also used by tests to assert the written value). */
export async function flushSavedCategories(): Promise<void> {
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
export function __resetSavedCategories(): void {
  cache = null;
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
}
