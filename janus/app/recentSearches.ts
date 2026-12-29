import { createMMKV } from "react-native-mmkv";

/**
 * The last few things you searched for, offered when Search opens empty. Only
 * searches you meant are kept (you pressed Return or opened a result), not
 * every pause in typing. Stays on this phone.
 */

const store = createMMKV({ id: "janus.recentSearches.v1" });
const KEY = "queries";
export const RECENT_SEARCHES_MAX = 8;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Newest first. */
export function listRecentSearches(): string[] {
  try {
    const parsed: unknown = JSON.parse(store.getString(KEY) ?? "[]");
    return Array.isArray(parsed)
      ? parsed.filter((q): q is string => typeof q === "string")
      : [];
  } catch {
    return [];
  }
}

function save(list: string[]): string[] {
  try {
    store.set(KEY, JSON.stringify(list));
  } catch {
    /* best-effort */
  }
  return list;
}

/** Put `query` first; the updated list. */
export function rememberSearch(query: string): string[] {
  const q = query.trim();
  const list = listRecentSearches();
  if (q.length < 2) return list;
  return save(
    [q, ...list.filter((x) => !same(x, q))].slice(0, RECENT_SEARCHES_MAX),
  );
}

export function forgetSearch(query: string): string[] {
  return save(listRecentSearches().filter((x) => !same(x, query)));
}

export function clearRecentSearches(): string[] {
  return save([]);
}
