import { createMMKV } from "react-native-mmkv";

import {
  ForbiddenError,
  NotAuthenticatedError,
  ParseError,
} from "../../core/errors";
import type { RedditTransport, RequestOptions } from "./transport";

/**
 * Which Reddit host serves each kind of read, and what to do when Reddit
 * blocks one.
 *
 * Reddit is closing third-party paths one endpoint at a time, without
 * notice. Since Oct 2026 www.reddit.com 403s `/search.json` and
 * `/api/info.json` for a logged-in session ("blocked by network
 * security") while listings and threads still work. oauth.reddit.com serves
 * the same JSON to the same session cookie when there is no bearer
 * (Apollo-Reborn #1557). old.reddit.com does too, but only for accounts that
 * used Old Reddit lately, and it is being retired. The next block will land
 * somewhere else.
 *
 * So every JSON GET the adapter makes to www goes through a route table:
 *  - Each op (search, listing, comments, …; {@link classifyPath}) has an
 *    ordered list of hosts. A request tries them in order and falls through
 *    on a BLOCK (403, an HTML page where JSON was expected, a login wall), so
 *    the user gets an answer even while a host goes dark.
 *  - Blocks count per account + op + host. Three in a row cool the host down
 *    for that op for 1 h, doubling up to 8 h, so a dead host stops costing a
 *    wasted request on every call. A success resets it. Persisted.
 *  - A rate limit, lost signal, a cancel or a real 404 never fall through:
 *    another host wouldn't fix them and would only spend more of the budget.
 *  - Writes are never routed or resent.
 *  - Order can be changed without a release: {@link setRouteOverrides}
 *    takes a validated list per op (fetched by app/redditRoutesRemote.ts).
 *    An override can only reorder or drop known hosts, never add a URL.
 *
 * Same JSON, same session, same User-Agent on every host. Nothing here
 * impersonates another client. It just asks the hosts Reddit itself serves.
 */

export type RedditRoute = "www" | "oauth" | "old";
/**
 * The last resort for search, community feeds and threads: Reddit's own HTML
 * partials (searchPage.ts, shredditPage.ts). They answer signed in or not.
 */
export type SearchRoute = RedditRoute | "page";

/** Ops that have a "page" route. */
const PAGE_OPS: readonly RouteOp[] = [
  "search",
  "listing",
  "comments",
  "user",
  "write",
];

export type RouteOp =
  | "search"
  | "info"
  | "listing"
  | "comments"
  | "user"
  | "inbox"
  | "subreddits"
  | "multi"
  | "community"
  | "other"
  /** Writes (POST /api/*): www = classic, oauth = token_v2 bearer, page = web app. */
  | "write";

export const ROUTE_OPS: readonly RouteOp[] = [
  "search",
  "info",
  "listing",
  "comments",
  "user",
  "inbox",
  "subreddits",
  "multi",
  "community",
  "other",
  "write",
];

const HOSTS: Record<RedditRoute, string> = {
  www: "https://www.reddit.com",
  oauth: "https://oauth.reddit.com",
  old: "https://old.reddit.com",
};

/**
 * Built-in order. www first where it still works, oauth (cookie, no
 * bearer) next, old last (being retired). Search and info lead with oauth:
 * www blocks both.
 */
export const DEFAULT_ROUTES: Record<RouteOp, readonly SearchRoute[]> = {
  search: ["oauth", "old", "page"],
  info: ["oauth", "old", "www"],
  listing: ["www", "oauth", "old", "page"],
  comments: ["www", "oauth", "old", "page"],
  user: ["www", "oauth", "old", "page"],
  inbox: ["www", "oauth", "old"],
  subreddits: ["www", "oauth", "old"],
  multi: ["www", "oauth", "old"],
  community: ["www", "oauth", "old"],
  other: ["www", "oauth", "old"],
  // Classic /api/* with the cookie, then oauth.reddit.com with the session's
  // own token_v2 as bearer, then the web app's GraphQL / forms (adapter).
  write: ["www", "oauth", "page"],
};

/** What a www JSON path is, for routing. Pure. */
export function classifyPath(path: string): RouteOp {
  const p = path.split("?")[0].replace(/\.json$/, "");
  if (/^\/(r\/[^/]+\/|user\/[^/]+\/m\/[^/]+\/)?search\/?$/.test(p))
    return "search";
  if (/^\/api\/info\/?$/.test(p) || /^\/by_id\//.test(p)) return "info";
  if (/^\/(r\/[^/]+\/)?comments\//.test(p)) return "comments";
  if (/^\/message\//.test(p)) return "inbox";
  if (/^\/subreddits\//.test(p)) return "subreddits";
  if (/^\/api\/multi\//.test(p)) return "multi";
  if (/^\/r\/[^/]+\/(about|wiki|api\/link_flair)/.test(p)) return "community";
  if (/^\/(users?)\//.test(p) && !/\/m\//.test(p)) return "user";
  if (
    /^\/(best|hot|new|top|rising|controversial)?\/?$/.test(p) ||
    /^\/r\/[^/]+(\/(best|hot|new|top|rising|controversial))?\/?$/.test(p) ||
    /^\/user\/[^/]+\/m\/[^/]+(\/[a-z]+)?\/?$/.test(p)
  )
    return "listing";
  return "other";
}

/** A failure that means "this host refused", worth trying the next one. */
export function isRouteBlock(e: unknown): boolean {
  return (
    e instanceof ForbiddenError ||
    e instanceof ParseError ||
    e instanceof NotAuthenticatedError
  );
}

// --- Health ------------------------------------------------------------------

/** Blocks in a row before a host cools down for an op. */
export const BLOCKS_TO_COOL = 3;
export const COOLDOWN_BASE_MS = 60 * 60 * 1000;
export const COOLDOWN_MAX_MS = 8 * 60 * 60 * 1000;

interface Health {
  /** Consecutive blocks. */
  blocks: number;
  /** Skip this host until then. */
  until?: number;
  /** The last cooldown's length (the next one doubles it). */
  lastMs?: number;
}

export interface RouteStore {
  get(key: string): string | undefined;
  set(key: string, value: string): void;
  clear(): void;
}

function mmkvStore(): RouteStore {
  const s = createMMKV({ id: "janus.redditRoutes.v1" });
  return {
    get: (k) => s.getString(k),
    set: (k, v) => s.set(k, v),
    clear: () => s.clearAll(),
  };
}

/** A route event worth reporting: a host blocked, a fallback that answered. */
export interface RouteEvent {
  op: RouteOp;
  route: SearchRoute;
  outcome: "blocked" | "cooled" | "fallback_ok" | "empty_page";
  /** The error code for blocked/cooled ("FORBIDDEN", "PARSE", …). */
  code?: string;
}

let store: RouteStore | null = null;
const getStore = () => (store ??= mmkvStore());
let overrides: Partial<Record<RouteOp, SearchRoute[]>> = {};
let onEvent: ((e: RouteEvent) => void) | undefined;
let now: () => number = Date.now;
/** Each event reported once per process per op + route + outcome. */
const reported = new Set<string>();

function report(e: RouteEvent): void {
  const k = `${e.op}|${e.route}|${e.outcome}`;
  if (reported.has(k)) return;
  reported.add(k);
  try {
    onEvent?.(e);
  } catch {
    /* telemetry must never break a request */
  }
}

const healthKey = (account: string, op: RouteOp, route: SearchRoute) =>
  `${account.toLowerCase()}|${op}|${route}`;

function readHealth(key: string): Health {
  try {
    const raw = getStore().get(key);
    const h = raw ? (JSON.parse(raw) as Health) : null;
    return h && typeof h.blocks === "number" ? h : { blocks: 0 };
  } catch {
    return { blocks: 0 };
  }
}

function writeHealth(key: string, h: Health): void {
  try {
    getStore().set(key, JSON.stringify(h));
  } catch {
    /* best-effort */
  }
}

/** A host answered for this op: forget its blocks. */
export function noteRouteOk(
  account: string,
  op: RouteOp,
  route: SearchRoute,
): void {
  const key = healthKey(account, op, route);
  const h = readHealth(key);
  if (h.blocks || h.until || h.lastMs) writeHealth(key, { blocks: 0 });
}

/** A host refused this op. The third block in a row starts a cooldown. */
export function noteRouteBlocked(
  account: string,
  op: RouteOp,
  route: SearchRoute,
  code?: string,
): void {
  const key = healthKey(account, op, route);
  const h = readHealth(key);
  const blocks = h.blocks + 1;
  report({ op, route, outcome: "blocked", code });
  if (blocks < BLOCKS_TO_COOL) {
    writeHealth(key, { ...h, blocks });
    return;
  }
  const ms = h.lastMs
    ? Math.min(COOLDOWN_MAX_MS, h.lastMs * 2)
    : COOLDOWN_BASE_MS;
  writeHealth(key, { blocks: 0, until: now() + ms, lastMs: ms });
  report({ op, route, outcome: "cooled", code });
}

/**
 * A web page came back whole (not blocked, not tiny) but the parser found
 * nothing in it: Reddit probably changed its markup. Reported once per
 * process per op, so a parser that's gone stale shows up in analytics.
 */
export function noteEmptyPage(op: RouteOp, html: string): void {
  if (html.length < 50_000) return;
  report({ op, route: "page", outcome: "empty_page" });
}

/** Whether a host is cooling down for this op. */
export function isRouteCooling(
  account: string,
  op: RouteOp,
  route: SearchRoute,
): boolean {
  const until = readHealth(healthKey(account, op, route)).until;
  return until !== undefined && until > now();
}

/** The configured order for an op (override, else the built-in one). */
export function routeOrder(op: RouteOp): readonly SearchRoute[] {
  const order = overrides[op] ?? DEFAULT_ROUTES[op];
  return pagesFirst() && op !== "write" && order.includes("page")
    ? ["page", ...order.filter((r) => r !== "page")]
    : order;
}

/**
 * Whether an op reads Reddit's web pages before its JSON hosts: the user's
 * "web pages first" choice (Settings → About → Reddit hosts), for the ops
 * that have a page route.
 */
export function pageFirst(op: RouteOp): boolean {
  return routeOrder(op)[0] === "page";
}

const PAGES_FIRST_KEY = "pref:pagesFirst";
/** The user's "read Reddit's web pages first" choice. Persisted. */
export function pagesFirst(): boolean {
  try {
    return getStore().get(PAGES_FIRST_KEY) === "1";
  } catch {
    return false;
  }
}
export function setPagesFirst(on: boolean): void {
  try {
    getStore().set(PAGES_FIRST_KEY, on ? "1" : "0");
  } catch {
    /* best-effort */
  }
}

/**
 * The hosts to try now for an op: its order minus hosts cooling down. When
 * every one is cooling, the order's first (a dead path still gets probed,
 * so a reopened host is noticed).
 */
export function routesToTry(account: string, op: RouteOp): SearchRoute[] {
  const order = routeOrder(op);
  const live = order.filter((r) => !isRouteCooling(account, op, r));
  return live.length ? live : order.slice(0, 1);
}

/**
 * Install remotely fetched orders. Validates: known ops only, known routes
 * only, `page` only for search, listings and threads, no duplicates, at
 * least one route. Invalid
 * entries are dropped. `{}` restores the built-in order.
 */
export function setRouteOverrides(raw: unknown): void {
  const next: Partial<Record<RouteOp, SearchRoute[]>> = {};
  const ops =
    raw && typeof raw === "object"
      ? ((raw as { ops?: unknown }).ops as Record<string, unknown> | undefined)
      : undefined;
  if (ops && typeof ops === "object") {
    for (const [op, routes] of Object.entries(ops)) {
      if (!(ROUTE_OPS as readonly string[]).includes(op)) continue;
      if (!Array.isArray(routes)) continue;
      const ok = routes.filter(
        (r): r is SearchRoute =>
          r === "www" ||
          r === "oauth" ||
          r === "old" ||
          (r === "page" && PAGE_OPS.includes(op as RouteOp)),
      );
      const unique = [...new Set(ok)];
      if (unique.length) next[op as RouteOp] = unique;
    }
  }
  overrides = next;
}

/** Report route events (blocked / cooled / fallback that answered). */
export function setRouteEventHandler(fn?: (e: RouteEvent) => void): void {
  onEvent = fn;
}

/** Per op: the host a request would try first now, and the hosts cooling. */
export function routeSnapshot(
  account: string,
): { op: RouteOp; first: SearchRoute; cooling: SearchRoute[] }[] {
  return ROUTE_OPS.map((op) => ({
    op,
    first: routesToTry(account, op)[0],
    cooling: routeOrder(op).filter((r) => isRouteCooling(account, op, r)),
  }));
}

/** Forget every block and cooldown (Settings → About: "Retry all hosts"). */
export function clearRouteHealth(): void {
  const keep = pagesFirst();
  try {
    getStore().clear();
  } catch {
    /* best-effort */
  }
  if (keep) setPagesFirst(true);
}

/** Test seam: a store, a clock, and a clean slate. */
export function __resetRoutesForTests(
  opts: {
    store?: RouteStore;
    now?: () => number;
  } = {},
): void {
  store = opts.store ?? null;
  now = opts.now ?? Date.now;
  overrides = {};
  onEvent = undefined;
  reported.clear();
  try {
    getStore().clear();
  } catch {
    /* ignore */
  }
}

// --- The routed transport ----------------------------------------------------

const WWW_PREFIX = `${HOSTS.www}/`;

/** `url` with its www host swapped for `route`'s. */
export function rehost(url: string, route: RedditRoute): string {
  return url.startsWith(WWW_PREFIX)
    ? `${HOSTS[route]}${url.slice(HOSTS.www.length)}`
    : url;
}

/**
 * `inner` with every routable request (a JSON GET to www.reddit.com) sent
 * through the route table for `account()`'s session. Everything else passes
 * straight through.
 */
export function routedTransport(
  inner: RedditTransport,
  account: () => string,
  opts: RoutedOptions = {},
): RedditTransport {
  const view = Object.create(inner) as RedditTransport;
  view.request = async <T = unknown>(
    url: string,
    options: RequestOptions = {},
  ): Promise<T> => {
    const method = (options.method ?? "GET").toUpperCase();
    if (method === "POST" && url.startsWith(`${WWW_PREFIX}api/`))
      return routedWrite<T>(inner, url, options, account(), opts);
    if (
      method !== "GET" ||
      options.parse === "text" ||
      !url.startsWith(WWW_PREFIX)
    )
      return inner.request<T>(url, options);
    const path = url.slice(HOSTS.www.length);
    const op = classifyPath(path);
    const who = account();
    const json = (rs: readonly SearchRoute[]) =>
      rs.filter((r): r is RedditRoute => r !== "page");
    let routes = json(routesToTry(who, op));
    // Every JSON host is cooling: still probe the first one.
    if (!routes.length) routes = json(routeOrder(op)).slice(0, 1);
    if (!routes.length) return inner.request<T>(url, options);
    let first: unknown;
    for (const [i, route] of routes.entries()) {
      try {
        const res = await inner.request<T>(rehost(url, route), options);
        noteRouteOk(who, op, route);
        if (i > 0) report({ op, route, outcome: "fallback_ok" });
        return res;
      } catch (e) {
        if (!isRouteBlock(e) || options.signal?.aborted) throw e;
        first ??= e;
        noteRouteBlocked(
          who,
          op,
          route,
          (e as { code?: string }).code ?? "BLOCKED",
        );
      }
    }
    // Every host refused: the first host's error (its wording, e.g. a
    // guest's "Reddit needs sign-in", is the one the UI knows).
    throw first;
  };
  view.at = (priority) =>
    typeof inner.at === "function"
      ? routedTransport(inner.at(priority), account, opts)
      : view;
  return view;
}

export interface RoutedOptions {
  /** A cookie of the web session (the oauth write route needs token_v2). */
  cookie?: (name: string) => Promise<string | undefined>;
}

/**
 * What reddit.com's own requests carry. Apollo-Reborn added these to its
 * classic writes after block pages started following writes without them.
 */
const SAME_ORIGIN_HEADERS = {
  Origin: "https://www.reddit.com",
  Referer: "https://www.reddit.com/",
  "Sec-Fetch-Site": "same-origin",
  "Sec-Fetch-Mode": "cors",
  "Sec-Fetch-Dest": "empty",
};

/**
 * A classic write (POST www /api/<x>): www with the cookie + modhash, then
 * oauth.reddit.com with the same form and the session's own `token_v2` as
 * bearer (no modhash). Reports say it takes classic writes that www turns
 * away (Apollo-Reborn #1298/#1311). Health is kept per endpoint
 * ("write:vote", "write:compose", …): /api/compose 401ing for cookies
 * (reported Oct 2026) mustn't send votes elsewhere. Only a clear refusal
 * falls through. A timeout, lost signal or rate limit never resends a
 * write that may have landed. The web app's own GraphQL / forms, the
 * third route, are the adapter's (they need to know what the write means).
 */
async function routedWrite<T>(
  inner: RedditTransport,
  url: string,
  options: RequestOptions,
  who: string,
  opts: RoutedOptions,
): Promise<T> {
  const endpoint = url
    .slice(`${WWW_PREFIX}api/`.length)
    .split("?")[0]
    .replace(/\.json$/, "");
  // Signed out there's nothing to route: the transport's own refusal.
  if (options.requireAuth && !options.auth?.modhash)
    return inner.request<T>(url, options);
  const key = `write:${endpoint}` as RouteOp;
  const order = routeOrder("write").filter(
    (r): r is RedditRoute => r === "www" || r === "oauth",
  );
  const live = order.filter((r) => !isRouteCooling(who, key, r));
  const routes = live.length ? live : order.slice(0, 1);
  let first: unknown;
  for (const [i, route] of routes.entries()) {
    try {
      let res: T;
      if (route === "www") {
        res = await inner.request<T>(url, {
          ...options,
          headers: { ...SAME_ORIGIN_HEADERS, ...options.headers },
        });
      } else {
        const token = await opts.cookie?.("token_v2");
        if (!token) throw new NotAuthenticatedError("No web token.");
        res = await inner.request<T>(rehost(url, "oauth"), {
          ...options,
          requireAuth: false,
          auth: {},
          headers: { ...options.headers, Authorization: `Bearer ${token}` },
        });
      }
      noteRouteOk(who, key, route);
      if (i > 0) report({ op: key, route, outcome: "fallback_ok" });
      return res;
    } catch (e) {
      if (!isRouteBlock(e) || options.signal?.aborted) throw e;
      first ??= e;
      noteRouteBlocked(who, key, route, (e as { code?: string }).code);
    }
  }
  throw first;
}
