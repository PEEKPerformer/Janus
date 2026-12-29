import { createMMKV } from "react-native-mmkv";

import { mmkvBytes, mmkvTrim, type CacheRead, type SwrCache } from "./swrCache";

/**
 * Account-scoped, size-capped disk caches (feeds, profiles, inbox).
 *
 * Everything cached here was fetched AS someone: a feed carries that
 * account's votes and subscriptions, a profile its Saved tab, the inbox its
 * unread state. So every key starts with the identity it was fetched under,
 * `<accountTag>::<rest>`, where the tag is the sorted signed-in account ids
 * (`"guest"` when none). Two consequences:
 *  - one account's data can never be read under another identity (the key
 *    differs), and
 *  - {@link sweepAccountCaches} can drop everything an account touched
 *    on logout/removal, by parsing the tag back out of each key.
 *
 * Unlike a bare {@link SwrCache}, each store keeps an index (key → last
 * use) so it can evict least-recently-used entries past `maxEntries` and
 * expire anything older than `maxAgeMs`. The index lives in the same MMKV
 * store and is read fresh on every call (it's ≤ a few dozen entries), so
 * there's no in-memory state to drift from disk. Never throws.
 */

export const GUEST_TAG = "guest";
const SEP = "::";
const INDEX_KEY = "__index__";

/** The identity part of a key: sorted account ids, or "guest". */
export function accountTag(accountIds: readonly string[]): string {
  return accountIds.length
    ? [...accountIds]
        .map((id) => id.toLowerCase())
        .sort()
        .join("|")
    : GUEST_TAG;
}

/** `<accountTag>::<rest>` — the only key shape these caches accept. */
export function accountScopedKey(
  accountIds: readonly string[],
  rest: string,
): string {
  return `${accountTag(accountIds)}${SEP}${rest}`;
}

/** The account ids a key was written under ([] for guest/unscoped keys). */
export function accountsOfKey(key: string): string[] {
  const at = key.indexOf(SEP);
  if (at < 0) return [];
  const tag = key.slice(0, at);
  return tag === GUEST_TAG ? [] : tag.split("|");
}

interface Entry<T> {
  ts: number;
  value: T;
}
interface IndexRow {
  k: string;
  /** Last read or write (LRU order). */
  at: number;
}

export interface IndexedCache extends SwrCache {
  /** Every live key, most recently used first. */
  keys(): string[];
  /**
   * Rewrite a cached value in place, KEEPING its timestamp (a patch is not a
   * refetch — it mustn't make stale data look fresh). No-op on a miss, or
   * when `fn` hands the same value back.
   */
  patch<T>(key: string, fn: (value: T) => T): void;
  /** Drop every entry written under `accountId`. Returns how many. */
  removeForAccount(accountId: string): number;
  clear(): void;
  /** Bytes on disk (MMKV file size; 0 when unknown). */
  bytes(): number;
}

export interface IndexedCacheOptions {
  /** LRU cap on entries. */
  maxEntries: number;
  /** Entries older than this are gone (a read misses and deletes them). */
  maxAgeMs: number;
}

/** Anything {@link sweepAccountCaches} should sweep. */
export interface AccountScopedStore {
  removeForAccount(accountId: string): unknown;
}
const registry = new Set<AccountScopedStore>();

/** Have `sweepAccountCaches` sweep `store` too. Returns an unregister. */
export function registerAccountCache(store: AccountScopedStore): () => void {
  registry.add(store);
  return () => registry.delete(store);
}

/**
 * Forget everything cached under an account (feeds, profiles, inbox, and
 * any store registered via {@link registerAccountCache}). Called when an
 * account logs out or is removed, so a later sign-in by someone else — or a
 * guest session — never paints the old account's feeds, Saved tab or inbox.
 */
export function sweepAccountCaches(accountKey: string): void {
  for (const store of registry) {
    try {
      store.removeForAccount(accountKey);
    } catch {
      /* best-effort */
    }
  }
}

export function createIndexedCache(
  id: string,
  { maxEntries, maxAgeMs }: IndexedCacheOptions,
): IndexedCache {
  const store = createMMKV({ id });

  const readIndex = (): IndexRow[] => {
    try {
      const raw = store.getString(INDEX_KEY);
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      return Array.isArray(parsed)
        ? parsed.filter(
            (r): r is IndexRow =>
              !!r &&
              typeof (r as IndexRow).k === "string" &&
              typeof (r as IndexRow).at === "number",
          )
        : [];
    } catch {
      return [];
    }
  };
  const writeIndex = (rows: IndexRow[]) => {
    try {
      store.set(INDEX_KEY, JSON.stringify(rows));
    } catch {
      /* best-effort */
    }
  };
  const drop = (key: string) => {
    try {
      store.remove(key);
    } catch {
      /* best-effort */
    }
  };
  /** Move `key` to the front (or drop it), then enforce the cap. */
  const touch = (key: string, now: number, remove = false) => {
    const rows = readIndex().filter((r) => r.k !== key);
    if (!remove) rows.unshift({ k: key, at: now });
    rows.sort((a, b) => b.at - a.at);
    while (rows.length > maxEntries) drop(rows.pop()!.k);
    writeIndex(rows);
  };
  const readEntry = <T>(key: string): Entry<T> | null => {
    try {
      const raw = store.getString(key);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Entry<T>;
      return parsed && typeof parsed.ts === "number" ? parsed : null;
    } catch {
      return null;
    }
  };

  const cache: IndexedCache = {
    read<T>(key: string, now: number, ttlMs: number): CacheRead<T> | null {
      const e = readEntry<T>(key);
      if (!e) return null;
      const ageMs = now - e.ts;
      if (ageMs > maxAgeMs) {
        drop(key);
        touch(key, now, true);
        return null;
      }
      touch(key, now);
      return { value: e.value, ageMs, fresh: ageMs <= ttlMs };
    },
    write<T>(key: string, value: T, now: number): void {
      try {
        store.set(key, JSON.stringify({ ts: now, value } satisfies Entry<T>));
      } catch {
        return;
      }
      touch(key, now);
    },
    remove(key: string): void {
      drop(key);
      touch(key, 0, true);
    },
    patch<T>(key: string, fn: (value: T) => T): void {
      const e = readEntry<T>(key);
      if (!e) return;
      const value = fn(e.value);
      if (value === e.value) return;
      try {
        store.set(key, JSON.stringify({ ts: e.ts, value } satisfies Entry<T>));
      } catch {
        /* best-effort */
      }
    },
    keys(): string[] {
      return readIndex().map((r) => r.k);
    },
    removeForAccount(accountId: string): number {
      const target = accountId.toLowerCase();
      const rows = readIndex();
      const keep: IndexRow[] = [];
      let removed = 0;
      for (const r of rows) {
        if (accountsOfKey(r.k).includes(target)) {
          drop(r.k);
          removed++;
        } else keep.push(r);
      }
      if (removed) writeIndex(keep);
      return removed;
    },
    clear(): void {
      for (const r of readIndex()) drop(r.k);
      writeIndex([]);
      mmkvTrim(store);
    },
    bytes(): number {
      return mmkvBytes(store);
    },
  };
  registry.add(cache);
  return cache;
}
