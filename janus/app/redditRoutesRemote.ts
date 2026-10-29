import { createMMKV } from "react-native-mmkv";

import { setGqlOverrides } from "../sources/reddit/gql/operations";
import { setRouteOverrides } from "../sources/reddit/routes";

/**
 * Reroute Reddit reads without shipping a build. Reddit blocks one endpoint
 * family at a time, and a fix that takes an IPA build plus a sideload
 * reaches the phone days late. So the route order (sources/reddit/routes.ts)
 * can be overridden by `config/reddit-routes.json` in the Janus repo. It's
 * fetched on launch and on return to the foreground, at most every 3 hours,
 * as a conditional GET with ETag.
 *
 * Safe by construction: the file can only reorder or drop the routes the
 * app already knows (www / oauth / old, Reddit's app API and its web
 * pages). Its `gql` section can swap a known app API query's hash for a
 * newer one, switch queries off and order the app API's two hosts; it
 * can't name a new query, change what a query sends, or add a URL, a
 * header or anything executable. Anything invalid is ignored, and so is
 * any file over 16 KB. The last good copy is kept, so an offline launch
 * routes the way the last online one did. The request carries no account
 * or usage data; GitHub sees a GET for a public file.
 */

export const ROUTES_URL =
  "https://raw.githubusercontent.com/PEEKPerformer/Janus/main/config/reddit-routes.json";
const MIN_INTERVAL_MS = 3 * 60 * 60 * 1000;
const MAX_BYTES = 16 * 1024;

const store = createMMKV({ id: "janus.redditRoutesRemote.v1" });

export interface RemoteFetch {
  (
    url: string,
    init: { headers: Record<string, string> },
  ): Promise<{
    status: number;
    headers: { get(name: string): string | null };
    text(): Promise<string>;
  }>;
}

/**
 * Install a parsed route file: its route orders, and its app API section
 * (gql/operations.ts), which routes.ts doesn't read. Both halves always go
 * together, so a stored copy and a fresh one apply the same way.
 */
export function applyRoutesFile(parsed: unknown): void {
  setRouteOverrides(parsed);
  setGqlOverrides(
    parsed && typeof parsed === "object"
      ? (parsed as { gql?: unknown }).gql
      : undefined,
  );
}

/** Apply the last fetched copy (call once at launch, before any request). */
export function applyStoredRedditRoutes(): void {
  try {
    const raw = store.getString("body");
    if (raw) applyRoutesFile(JSON.parse(raw));
  } catch {
    /* a bad stored copy just means built-in routes */
  }
}

/**
 * Fetch the route file if it's due. Resolves to what happened (for tests and
 * diagnostics); never throws.
 */
export async function refreshRedditRoutes(
  opts: { fetch?: RemoteFetch; now?: number; force?: boolean } = {},
): Promise<"skipped" | "unchanged" | "updated" | "invalid" | "failed"> {
  const now = opts.now ?? Date.now();
  const checked = store.getString("checkedAt");
  const last = checked ? Number(checked) : -Infinity;
  if (!opts.force && now - last < MIN_INTERVAL_MS) return "skipped";
  store.set("checkedAt", String(now));
  const doFetch = opts.fetch ?? (fetch as unknown as RemoteFetch);
  try {
    const etag = store.getString("etag");
    const res = await doFetch(ROUTES_URL, {
      headers: etag ? { "If-None-Match": etag } : {},
    });
    if (res.status === 304) return "unchanged";
    if (res.status !== 200) return "failed";
    const body = await res.text();
    if (body.length > MAX_BYTES) return "invalid";
    const parsed = JSON.parse(body) as { version?: unknown };
    if (!parsed || parsed.version !== 1) return "invalid";
    applyRoutesFile(parsed);
    store.set("body", body);
    const tag = res.headers.get("ETag");
    if (tag) store.set("etag", tag);
    return "updated";
  } catch {
    return "failed";
  }
}

/** Test seam. */
export function __resetRedditRoutesRemote(): void {
  store.clearAll();
}
