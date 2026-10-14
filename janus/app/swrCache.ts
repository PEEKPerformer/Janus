import { createMMKV } from "react-native-mmkv";

/**
 * A tiny stale-while-revalidate disk cache, modeled on the emoji cache: MMKV
 * (synchronous, no SecureStore size limit) keyed by an arbitrary string, with a
 * timestamp so callers can tell fresh from stale. The point is launch latency —
 * slow-changing, list-shaped network data (subscriptions, a community's about,
 * a profile) can paint instantly from disk while a background refetch reconciles
 * additions/removals. Never throws: a miss or parse error just returns null and
 * the caller falls back to the network.
 *
 * Feeds use the LRU-capped, account-scoped page-1 cache in feedCache.ts.
 */

interface Entry<T> {
  ts: number;
  value: T;
}

export interface CacheRead<T> {
  value: T;
  ageMs: number;
  /** Within the caller's TTL — safe to skip a blocking refetch. */
  fresh: boolean;
}

export interface SwrCache {
  read<T>(key: string, now: number, ttlMs: number): CacheRead<T> | null;
  write<T>(key: string, value: T, now: number): void;
  remove(key: string): void;
}

/** A {@link SwrCache} that can also list, measure and bulk-clear itself. */
export interface ListableSwrCache extends SwrCache {
  keys(): string[];
  /** Bytes on disk (MMKV file size; 0 when unknown). */
  bytes(): number;
  /** Remove every key matching `pred`; returns how many. */
  removeWhere(pred: (key: string) => boolean): number;
}

/** MMKV's on-disk size for a store (0 when the runtime can't say). */
export function mmkvBytes(store: unknown): number {
  try {
    const s = store as { byteSize?: number; size?: number };
    const n = s.byteSize ?? s.size;
    return typeof n === "number" && Number.isFinite(n) ? n : 0;
  } catch {
    return 0;
  }
}

/** Reclaim space after bulk deletes (MMKV doesn't shrink on its own). */
export function mmkvTrim(store: unknown): void {
  try {
    (store as { trim?: () => void }).trim?.();
  } catch {
    /* best-effort */
  }
}

/**
 * The shortest gap between two background revalidations of the same SWR
 * entry (see useCachedAsync's `revalidateAfterMs`): data fetched less than
 * this long ago is shown as is instead of costing another request on every
 * mount. Explicit reloads (pull-to-refresh, a change event) always fetch.
 */
export const SWR_REVALIDATE_FLOOR_MS = 2 * 60_000;

export function createSwrCache(id: string): ListableSwrCache {
  const store = createMMKV({ id });
  return {
    read<T>(key: string, now: number, ttlMs: number): CacheRead<T> | null {
      try {
        const raw = store.getString(key);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as Entry<T>;
        if (!parsed || typeof parsed.ts !== "number") return null;
        const ageMs = now - parsed.ts;
        return { value: parsed.value, ageMs, fresh: ageMs <= ttlMs };
      } catch {
        return null;
      }
    },
    write<T>(key: string, value: T, now: number): void {
      try {
        store.set(key, JSON.stringify({ ts: now, value } satisfies Entry<T>));
      } catch {
        /* best-effort */
      }
    },
    remove(key: string): void {
      try {
        store.remove(key);
      } catch {
        /* best-effort */
      }
    },
    keys(): string[] {
      try {
        return store.getAllKeys();
      } catch {
        return [];
      }
    },
    bytes(): number {
      return mmkvBytes(store);
    },
    removeWhere(pred: (key: string) => boolean): number {
      let removed = 0;
      for (const k of this.keys()) {
        if (!pred(k)) continue;
        try {
          store.remove(k);
          removed++;
        } catch {
          /* best-effort */
        }
      }
      if (removed) mmkvTrim(store);
      return removed;
    },
  };
}
