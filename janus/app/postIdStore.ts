import { createMMKV } from "react-native-mmkv";

/**
 * A bounded, on-device set of post ids (read posts, hidden posts), read
 * synchronously while lists render. Source-agnostic: ids are JanusIds, or a
 * Lemmy post's address (see postAddress), which its copies share.
 *
 * Kept on disk in chunks of {@link CHUNK} ids, oldest chunk first, so marking
 * a post rewrites a few kilobytes instead of the whole history. Past the cap
 * the oldest chunk goes at once.
 */

const CHUNK = 250;

export interface PostIdStore {
  has(id: string): boolean;
  add(ids: readonly string[]): void;
  remove(ids: readonly string[]): void;
  clear(): void;
  count(): number;
  /** Told after every change. Returns the unsubscribe. */
  subscribe(fn: () => void): () => void;
  /** Goes up with every change (a `useSyncExternalStore` snapshot). */
  version(): number;
  /** Test-only: forget the in-memory copy, as a relaunch does. */
  __reset(): void;
}

export function createPostIdStore(mmkvId: string, cap: number): PostIdStore {
  const store = createMMKV({ id: mmkvId });
  /** Chunk number → its ids; numbers only go up, so the lowest is oldest. */
  let chunks: Map<number, string[]> | null = null;
  /** Id → the chunk it's in. */
  let chunkOf = new Map<string, number>();
  let version = 0;
  const listeners = new Set<() => void>();

  const load = (): Map<number, string[]> => {
    if (chunks) return chunks;
    chunks = new Map();
    chunkOf = new Map();
    let numbers: number[] = [];
    try {
      numbers = store
        .getAllKeys()
        .filter((k) => /^\d+$/.test(k))
        .map(Number)
        .sort((a, b) => a - b);
    } catch {
      /* unreadable: start empty */
    }
    for (const n of numbers) {
      let ids: string[] = [];
      try {
        const parsed = JSON.parse(store.getString(String(n)) ?? "[]");
        if (Array.isArray(parsed))
          ids = parsed.filter((x): x is string => typeof x === "string");
      } catch {
        /* one bad chunk loses its own ids only */
      }
      chunks.set(n, ids);
      for (const id of ids) chunkOf.set(id, n);
    }
    return chunks;
  };

  const write = (n: number) => {
    try {
      store.set(String(n), JSON.stringify(load().get(n) ?? []));
    } catch {
      /* best-effort: the in-memory set still holds this session */
    }
  };
  const drop = (n: number) => {
    try {
      store.remove(String(n));
    } catch {
      /* best-effort */
    }
  };
  const changed = () => {
    version++;
    for (const l of [...listeners]) l();
  };

  return {
    has: (id) => {
      load();
      return chunkOf.has(id);
    },
    add: (ids) => {
      const all = load();
      const dirty = new Set<number>();
      let newest = Math.max(0, ...all.keys());
      for (const id of ids) {
        if (chunkOf.has(id)) continue;
        if ((all.get(newest)?.length ?? 0) >= CHUNK) newest++;
        const chunk = all.get(newest);
        if (chunk) chunk.push(id);
        else all.set(newest, [id]);
        chunkOf.set(id, newest);
        dirty.add(newest);
      }
      if (dirty.size === 0) return;
      while (chunkOf.size > cap && all.size > 1) {
        const oldest = Math.min(...all.keys());
        for (const id of all.get(oldest)!) chunkOf.delete(id);
        all.delete(oldest);
        dirty.delete(oldest);
        drop(oldest);
      }
      for (const n of dirty) write(n);
      changed();
    },
    remove: (ids) => {
      const all = load();
      const dirty = new Set<number>();
      for (const id of ids) {
        const n = chunkOf.get(id);
        if (n === undefined) continue;
        chunkOf.delete(id);
        all.set(
          n,
          all.get(n)!.filter((x) => x !== id),
        );
        dirty.add(n);
      }
      if (dirty.size === 0) return;
      for (const n of dirty) write(n);
      changed();
    },
    clear: () => {
      for (const n of load().keys()) drop(n);
      chunks = new Map();
      chunkOf = new Map();
      changed();
    },
    count: () => {
      load();
      return chunkOf.size;
    },
    subscribe: (fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    version: () => version,
    __reset: () => {
      chunks = null;
      chunkOf = new Map();
    },
  };
}
