import { createMMKV } from "react-native-mmkv";

import {
  ForbiddenError,
  NotAuthenticatedError,
  ParseError,
  RateLimitError,
  isConnectivityError,
} from "../../core/errors";
import { parseId, type JanusId } from "../../core/ids";
import {
  isFinal,
  isPreflight,
  isRedirected,
  isRefused,
  isUpstream,
  preflight,
  refused,
} from "./routeMarks";
import type { RedditTransport, RequestOptions } from "./transport";

/**
 * Which way Janus reads each kind of thing from Reddit, and what to do when
 * Reddit blocks one.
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
 * So every read and write goes through a route table:
 *  - Each op (search, listing, comments, …; {@link classifyPath}) has an
 *    ordered list of routes: the JSON hosts (www, oauth, old), Reddit's own
 *    app API ("gql") and its web pages ("page"; for writes, its web app). A
 *    request tries them in order and falls through on a BLOCK (403, an HTML
 *    page where JSON was expected, a login wall), so the user gets an answer
 *    even while a route goes dark. The JSON hosts are tried here, by URL
 *    ({@link routedTransport}); the adapter runs the others
 *    (routeRunner.ts).
 *  - Blocks count per account + op + route. Three in a row cool the route
 *    down for that op for 1 h. After that one more block cools it again, for
 *    twice as long, up to a day, so a dead route stops costing a wasted
 *    request on every call and every launch. A success resets it. Persisted.
 *  - A rate limit, lost signal, a cancel or a real 404 never fall through:
 *    another route wouldn't fix them and would only spend more of the budget.
 *  - A write moves on only when it provably didn't land
 *    ({@link writeMayFallThrough}).
 *  - Order can be changed without a release: {@link setRouteOverrides}
 *    takes a validated list per op (fetched by app/redditRoutesRemote.ts).
 *    An override can only reorder or drop known routes, never add a URL.
 *
 * Same session, same User-Agent on every route. Nothing here impersonates
 * another client. It just asks the servers Reddit itself serves.
 */

/** Reddit's JSON hosts. routedTransport moves a JSON request between them. */
export type JsonHost = "www" | "oauth" | "old";
/** @deprecated The JSON hosts: use {@link JsonHost}. */
export type RedditRoute = JsonHost;
/**
 * Every route an op's order may name. Besides the JSON hosts: "gql",
 * Reddit's app GraphQL (gql/), and "page", Reddit's own HTML partials
 * (searchPage.ts, shredditPage.ts) and, for writes, its web app. Those
 * answer signed in or not.
 */
export type RouteId = JsonHost | "gql" | "page";
/** @deprecated Every route: use {@link RouteId}. */
export type SearchRoute = RouteId;

export const JSON_HOSTS: readonly JsonHost[] = ["www", "oauth", "old"];

export function isJsonHost(r: string): r is JsonHost {
  return r === "www" || r === "oauth" || r === "old";
}

/**
 * How the runner groups routes. The JSON hosts are one family: one
 * transport call tries them in turn.
 */
export type RouteFamily = "json" | "gql" | "page";

export function familyOf(r: RouteId): RouteFamily {
  return isJsonHost(r) ? "json" : r;
}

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
  /** Writes: www = classic, oauth = token_v2 bearer, gql, page = web app. */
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

/** Ops that have a "page" route. */
export const PAGE_OPS: readonly RouteOp[] = [
  "search",
  "listing",
  "comments",
  "user",
  "inbox",
  "write",
];

/**
 * Ops that may name "gql". Every op but `other` (/api/v1/me and anything
 * unclassified). An op being here only allows the route: a method with no
 * app API read simply skips it.
 */
export const GQL_OPS: readonly RouteOp[] = [
  "search",
  "info",
  "listing",
  "comments",
  "user",
  "inbox",
  "subreddits",
  "multi",
  "community",
  "write",
];

/**
 * What each write is called for health and per-write orders. Each name is
 * the classic `/api/<name>` it maps to where one exists, so the health a
 * build without these names kept stays meaningful.
 */
export const WRITE_ENDPOINTS = [
  "vote",
  "save",
  "unsave",
  "report",
  "subscribe",
  "comment",
  "editusertext",
  "marknsfw",
  "unmarknsfw",
  "spoiler",
  "unspoiler",
  "del",
  "submit",
  "media/asset",
  "block_user",
  "unfriend",
  "read_message",
  "unread_message",
  "read_all_messages",
  "compose",
  "multi",
  "quarantine",
  "gated",
  "remove",
  "approve",
  "lock",
  "unlock",
  "set_subreddit_sticky",
  "distinguish",
] as const;
export type WriteEndpoint = (typeof WRITE_ENDPOINTS)[number];
/** One write's health key and order key. */
export type WriteKey = `write:${WriteEndpoint}`;
/** What health and telemetry are kept per: an op, a write, or the app API's token. */
export type HealthOp = RouteOp | WriteKey | "token";

export function isWriteKey(op: string): op is WriteKey {
  return (
    op.startsWith("write:") &&
    (WRITE_ENDPOINTS as readonly string[]).includes(op.slice("write:".length))
  );
}

const HOSTS: Record<JsonHost, string> = {
  www: "https://www.reddit.com",
  oauth: "https://oauth.reddit.com",
  old: "https://old.reddit.com",
};

/**
 * Built-in order, signed in. www first where it still works, oauth
 * (cookie, no bearer) next, then the app API, which serves full posts at
 * two requests a page against JSON's one, then old (being retired). The web
 * pages come last: HTML is the most fragile to read.
 *
 * Where www is known to refuse, oauth leads and the app API is its
 * stand-in, with www kept behind them in case it reopens: search and info
 * (since Oct 2026), feeds and community search (since early Nov 2026; oauth
 * still answered both at the end of that month).
 */
export const DEFAULT_ROUTES: Record<RouteOp, readonly RouteId[]> = {
  search: ["oauth", "gql", "old", "page"],
  // Icons only: JSON asks for 100 names a request, the app API one.
  info: ["oauth", "old", "www", "gql"],
  listing: ["oauth", "gql", "www", "old", "page"],
  comments: ["www", "oauth", "gql", "old", "page"],
  user: ["www", "oauth", "gql", "old", "page"],
  // The app API's inbox is the one Hydra has read signed in since October
  // 2026; the notifications page is markup, so it comes last here too.
  // Both have notification ids, not the JSON's.
  inbox: ["www", "oauth", "gql", "old", "page"],
  // The app API's subscription rows are thin (no subscriber counts, no NSFW
  // flags), but it answers, which www no longer does.
  subreddits: ["oauth", "gql", "www", "old"],
  multi: ["www", "oauth", "gql", "old"],
  community: ["www", "oauth", "gql", "old"],
  other: ["www", "oauth", "old"],
  // Classic /api/* with the cookie, then oauth.reddit.com with the session's
  // own token_v2 as bearer, then the app API, then the web app's GraphQL /
  // forms (adapter). A few writes ask the app API first: APP_FIRST_WRITES.
  write: ["www", "oauth", "gql", "page"],
};

/**
 * The writes that ask the app API first: votes, saves, subscriptions and
 * the opt-ins to a quarantined or gated community.
 *  - Hydra has sent them there, and nowhere else, since 28 Oct 2026, with the
 *    documents and variables Janus sends.
 *  - They are what an account does most, one tap each. A closed www costs
 *    each a refused request, and a session with no modhash a lookup before
 *    it, on the window every read shares; the app API has its own.
 *  - Sending one twice changes nothing, so a refusal or a failure there can
 *    still go to www: a wrong guess costs a request, never a wrong result.
 *  - www answers an opt-in with a web page, whether it took it or not. The
 *    app API says.
 * A comment, a post, a report keep the classic order: they mustn't land
 * twice, and the first route's answer is the one that matters.
 */
const APP_FIRST_WRITES: ReadonlySet<string> = new Set<WriteKey>([
  "write:vote",
  "write:save",
  "write:unsave",
  "write:subscribe",
  "write:quarantine",
  "write:gated",
]);
const APP_FIRST_ORDER: readonly RouteId[] = ["gql", "www", "oauth", "page"];

/**
 * Built-in order, signed out. Every `.json` answers a guest 403, so the app
 * API and the web pages lead and the JSON hosts come last, where they cool
 * down and stop costing requests until Reddit reopens them.
 */
export const GUEST_ROUTES: Record<RouteOp, readonly RouteId[]> = {
  search: ["gql", "page", "oauth", "old"],
  info: ["gql", "oauth", "old", "www"],
  listing: ["gql", "page", "www", "oauth", "old"],
  comments: ["gql", "page", "www", "oauth", "old"],
  user: ["gql", "page", "www", "oauth", "old"],
  // Signed in only: never runs signed out.
  inbox: ["www", "oauth", "old", "gql"],
  subreddits: ["gql", "www", "oauth", "old"],
  multi: ["gql", "www", "oauth", "old"],
  community: ["gql", "www", "oauth", "old"],
  other: ["www", "oauth", "old"],
  // Guests can't write: every route refuses before sending.
  write: ["www", "oauth", "gql", "page"],
};

/**
 * Whether the built-in orders above are live. Off, every account gets the
 * order Janus had before the app API route (DEFAULT_ROUTES without "gql")
 * and the remote `ops` apply to every session: the switch back, should the
 * app API route have to come out of a build. Tests turn it either way
 * through {@link __resetRoutesForTests}.
 */
const GQL_ORDERS_ON = true;
let gqlOrders = GQL_ORDERS_ON;

/** DEFAULT_ROUTES without the app API: the order Janus has always had. */
const CLASSIC_ROUTES = {} as Record<RouteOp, readonly RouteId[]>;
for (const op of ROUTE_OPS)
  CLASSIC_ROUTES[op] = DEFAULT_ROUTES[op].filter((r) => r !== "gql");

/** Whether an account id is the signed-out guest (reddit-adapter.ts). */
export function isGuestAccountId(account: string): boolean {
  try {
    return parseId(account as JanusId).nativeId === "__guest__";
  } catch {
    return false;
  }
}

/** The built-in order for an op, before overrides and the preference. */
export function defaultOrder(op: RouteOp, guest: boolean): readonly RouteId[] {
  if (!gqlOrders) return CLASSIC_ROUTES[op];
  return (guest ? GUEST_ROUTES : DEFAULT_ROUTES)[op];
}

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

/** A failure that means "this route refused", worth trying the next one. */
export function isRouteBlock(e: unknown): boolean {
  return (
    e instanceof ForbiddenError ||
    e instanceof ParseError ||
    e instanceof NotAuthenticatedError
  );
}

/**
 * Failures another route wouldn't fix (a rate limit or a budget deferral,
 * lost signal, a cancel): rethrow rather than spend more of the budget.
 */
export function noFallback(e: unknown, signal?: AbortSignal): boolean {
  return (
    e instanceof RateLimitError ||
    isConnectivityError(e) ||
    (e as Error)?.name === "AbortError" ||
    !!signal?.aborted
  );
}

/**
 * Whether a write that failed on one route may go out on the next. Only
 * when it provably didn't land, because a second route would do it again:
 *  - nothing was sent (a preflight), or the route refused it outright (a
 *    401/403, a block page, a human check, a login wall reached by
 *    redirect, an app API request its router turned away);
 *  - a 2xx Reddit answered with something unreadable may have landed, so
 *    only a write that's harmless to repeat (a vote, a save) moves on;
 *  - so may one the app API's backend failed on, or that got no answer
 *    there in time: the app API leads for those writes, and its trouble
 *    mustn't take them down with it;
 *  - lost signal, a rate limit (runWrite has the app API's), or www's
 *    timeout or 5xx never moves on, and neither does an answer about the
 *    write itself (Reddit rejected the comment).
 * Lives here rather than in routeRunner.ts so routedWrite can use it
 * without an import cycle.
 */
export function writeMayFallThrough(
  e: unknown,
  idempotent: boolean,
  signal?: AbortSignal,
): boolean {
  if (signal?.aborted || (e as Error)?.name === "AbortError") return false;
  if (isPreflight(e)) return true;
  if (isFinal(e)) return false;
  // Reddit's backend failed partway, or the app API never answered: the
  // write may have run. Asked first, since that timeout reads as lost signal.
  if (isUpstream(e)) return idempotent;
  if (noFallback(e, signal)) return false;
  if (isRefused(e)) return true;
  if (e instanceof NotAuthenticatedError || e instanceof ForbiddenError)
    return true;
  if (e instanceof ParseError) return isRedirected(e) || idempotent;
  return false;
}

// --- Health ------------------------------------------------------------------

/** Blocks in a row before a route cools down for an op. */
export const BLOCKS_TO_COOL = 3;
export const COOLDOWN_BASE_MS = 60 * 60 * 1000;
/**
 * A day: a host Reddit has closed for good costs one wasted request in
 * that time, not one on every launch.
 */
export const COOLDOWN_MAX_MS = 24 * 60 * 60 * 1000;

interface Health {
  /** Consecutive blocks. */
  blocks: number;
  /** Skip this route until then. */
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

export type RouteOutcome =
  | "blocked"
  | "cooled"
  | "fallback_ok"
  | "empty_page"
  /** An app API document Reddit no longer knows (code "<Op>:<hash8>"). */
  | "hash_dead"
  /** The app API's router turned a request down (code "<Op>:<reason>"). */
  | "schema_error"
  /** Reddit's backend failed behind the app API (code "<Op>"). */
  | "upstream_error"
  /** Data came back with errors alongside it, or partly (code "<Op>[:<what>]"). */
  | "partial_data"
  /** A retired document's backup answered (code: the backup's registry key). */
  | "backup_used"
  /** Cloudflare turned the app API away for its User-Agent (code "<Op>"). */
  | "ua_block"
  /** The app API's edge refused a token minted under a minute ago (code "<Op>"). */
  | "edge_block"
  /** The app API's token (op "token", route "gql"; code its kind or why not). */
  | "token_minted"
  | "token_refreshed"
  | "token_failed"
  | "token_wrong_kind"
  /** A list's cursor reached a method with no route for it (code: its tag). */
  | "cursor_lost";

/** A route event worth reporting: a route blocked, a fallback that answered. */
export interface RouteEvent {
  op: HealthOp;
  route: RouteId;
  outcome: RouteOutcome;
  /** The error code for blocked/cooled ("FORBIDDEN", "PARSE", …), or the app API op. */
  code?: string;
}

/** Outcomes reported once per code: each app API op shows up on its own. */
const PER_CODE: ReadonlySet<RouteOutcome> = new Set<RouteOutcome>([
  "hash_dead",
  "schema_error",
  "upstream_error",
  "partial_data",
  "backup_used",
  "ua_block",
  "edge_block",
  "token_minted",
  "token_refreshed",
  "token_failed",
  "token_wrong_kind",
]);

let store: RouteStore | null = null;
const getStore = () => (store ??= mmkvStore());
type Orders = Partial<Record<RouteOp | WriteKey, RouteId[]>>;
/** Remote orders: signed in (and every write), and signed out. */
let overrides: Orders = {};
let guestOverrides: Orders = {};
let onEvent: ((e: RouteEvent) => void) | undefined;
let now: () => number = Date.now;
/** Each event reported once per process per op + route + outcome. */
const reported = new Set<string>();

/**
 * Report a route event, once per process per op + route + outcome (and per
 * code for the app API's own outcomes). Telemetry drops a value with a
 * slash in it (analytics.ts), so a write like `write:media/asset` is
 * reported as `write:media.asset`; its health key keeps the slash.
 */
export function reportRouteEvent(e: RouteEvent): void {
  const k = `${e.op}|${e.route}|${e.outcome}${PER_CODE.has(e.outcome) ? `|${e.code ?? ""}` : ""}`;
  if (reported.has(k)) return;
  reported.add(k);
  try {
    onEvent?.(
      e.op.includes("/")
        ? { ...e, op: e.op.replace(/\//g, ".") as HealthOp }
        : e,
    );
  } catch {
    /* telemetry must never break a request */
  }
}

const healthKey = (account: string, op: HealthOp, route: RouteId) =>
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

/** A route answered for this op: forget its blocks. */
export function noteRouteOk(
  account: string,
  op: HealthOp,
  route: RouteId,
): void {
  const key = healthKey(account, op, route);
  const h = readHealth(key);
  if (h.blocks || h.until || h.lastMs) writeHealth(key, { blocks: 0 });
}

/**
 * A route refused this op. The third block in a row starts a cooldown. One
 * that has cooled before and hasn't answered since starts the next with its
 * first refusal. A refusal while it's cooling changes nothing: it's from a
 * request already out (twenty replies asked for at once are twenty
 * refusals), or the probe when every route is down.
 */
export function noteRouteBlocked(
  account: string,
  op: HealthOp,
  route: RouteId,
  code?: string,
): void {
  const key = healthKey(account, op, route);
  const h = readHealth(key);
  const blocks = h.blocks + 1;
  reportRouteEvent({ op, route, outcome: "blocked", code });
  if (h.until !== undefined && h.until > now()) return;
  if (!h.lastMs && blocks < BLOCKS_TO_COOL) {
    writeHealth(key, { ...h, blocks });
    return;
  }
  const ms = h.lastMs
    ? Math.min(COOLDOWN_MAX_MS, h.lastMs * 2)
    : COOLDOWN_BASE_MS;
  writeHealth(key, { blocks: 0, until: now() + ms, lastMs: ms });
  reportRouteEvent({ op, route, outcome: "cooled", code });
}

/**
 * A web page came back whole (not blocked, not tiny) but the parser found
 * nothing in it: Reddit probably changed its markup. Reported once per
 * process per op, so a parser that's gone stale shows up in analytics.
 */
export function noteEmptyPage(op: RouteOp, html: string): void {
  if (html.length < 50_000) return;
  reportRouteEvent({ op, route: "page", outcome: "empty_page" });
}

/** Whether a route is cooling down for this op. */
export function isRouteCooling(
  account: string,
  op: HealthOp,
  route: RouteId,
): boolean {
  const until = readHealth(healthKey(account, op, route)).until;
  return until !== undefined && until > now();
}

/**
 * The configured order for an op: a remote override, else the built-in
 * one, for the account's session (signed out has its own). Reads put the
 * user's preferred route first when the op has it. A write uses its own
 * remote order, else the remote one for every write, else its built-in one,
 * and ignores the preference: the first route of a write is the one that
 * matters.
 */
export function routeOrder(
  op: RouteOp | WriteKey,
  account?: string,
): readonly RouteId[] {
  if (op === "write" || op.startsWith("write:")) {
    return (
      (op === "write" ? undefined : overrides[op]) ??
      overrides.write ??
      (gqlOrders && APP_FIRST_WRITES.has(op)
        ? APP_FIRST_ORDER
        : defaultOrder("write", false))
    );
  }
  const read = op as RouteOp;
  const guest = gqlOrders && account !== undefined && isGuestAccountId(account);
  return withPreference(
    guest
      ? (guestOverrides[read] ?? defaultOrder(read, true))
      : (overrides[read] ?? defaultOrder(read, false)),
  );
}

/** A read's order with the user's preferred route first, when it has it. */
function withPreference(order: readonly RouteId[]): readonly RouteId[] {
  const pref = readPreference();
  if (pref === "auto" || !order.includes(pref)) return order;
  return [pref, ...order.filter((r) => r !== pref)];
}

/**
 * Which of `order` to ask when every one is cooling down: the one with the
 * shortest cooldown, the order's first among equals. A cooldown doubles
 * with every refusal, so a host Reddit closed weeks ago is on a day's and a
 * route that worked until just now on an hour's: asking the first in the
 * order instead would keep a dead JSON host in front of the app API.
 */
export function probeRoute(
  account: string,
  op: HealthOp,
  order: readonly RouteId[],
): RouteId[] {
  const wait = (r: RouteId) =>
    readHealth(healthKey(account, op, r)).lastMs ?? 0;
  const least = Math.min(...order.map(wait));
  return order.filter((r) => wait(r) === least).slice(0, 1);
}

/**
 * The routes to try now for an op: its order minus routes cooling down.
 * When every one is cooling, {@link probeRoute}'s (a dead path still gets
 * probed, so a reopened route is noticed).
 */
export function routesToTry(
  account: string,
  op: RouteOp | WriteKey,
): RouteId[] {
  const order = routeOrder(op, account);
  const live = order.filter((r) => !isRouteCooling(account, op, r));
  return live.length ? live : probeRoute(account, op, order);
}

// --- The user's preference ---------------------------------------------------

/**
 * "Read Reddit through" (Settings → About → Reddit hosts): "auto" is the
 * order above, "gql" puts the app API first and "page" the web pages, for
 * every read that has that route.
 */
export type ReadPreference = "auto" | "gql" | "page";

const READ_PREF_KEY = "pref:readFirst";
/** The old on/off "Read web pages first", read once to carry it over. */
const PAGES_FIRST_KEY = "pref:pagesFirst";

/** The user's choice. Persisted. */
export function readPreference(): ReadPreference {
  try {
    const s = getStore();
    const v = s.get(READ_PREF_KEY);
    if (v === "auto" || v === "gql" || v === "page") return v;
    if (s.get(PAGES_FIRST_KEY) === "1") {
      s.set(READ_PREF_KEY, "page");
      return "page";
    }
  } catch {
    /* fall through to the default */
  }
  return "auto";
}

export function setReadPreference(p: ReadPreference): void {
  try {
    getStore().set(READ_PREF_KEY, p);
  } catch {
    /* best-effort */
  }
}

/**
 * Whether an op reads Reddit's web pages before anything else.
 * @deprecated Ask {@link routeOrder}.
 */
export function pageFirst(op: RouteOp, account?: string): boolean {
  return routeOrder(op, account)[0] === "page";
}

/** @deprecated The "Web pages" preference: use {@link readPreference}. */
export function pagesFirst(): boolean {
  return readPreference() === "page";
}

/** @deprecated Use {@link setReadPreference}. */
export function setPagesFirst(on: boolean): void {
  setReadPreference(on ? "page" : "auto");
}

// --- Remote orders -----------------------------------------------------------

/** One remote order, keeping only the routes this op may use. */
function validOrder(op: RouteOp, routes: unknown): RouteId[] | undefined {
  if (!Array.isArray(routes)) return undefined;
  const ok = routes.filter(
    (r): r is RouteId =>
      typeof r === "string" &&
      (isJsonHost(r) ||
        (r === "gql" && GQL_OPS.includes(op)) ||
        (r === "page" && PAGE_OPS.includes(op))),
  );
  const unique = [...new Set(ok)];
  return unique.length ? unique : undefined;
}

function validOrders(raw: unknown, writes: boolean): Orders {
  const out: Orders = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [key, routes] of Object.entries(raw)) {
    // A write's own order takes the routes every write may use.
    const op = writes && isWriteKey(key) ? "write" : key;
    if (!(ROUTE_OPS as readonly string[]).includes(op)) continue;
    if (!writes && op === "write") continue;
    const order = validOrder(op as RouteOp, routes);
    if (order) out[key as RouteOp | WriteKey] = order;
  }
  return out;
}

/**
 * Install remotely fetched orders. Validates:
 *  - `ops` (signed in, and every write): known ops, or `write:<endpoint>`
 *    for one write;
 *  - `guestOps` (signed out): known ops but no writes, since guests don't
 *    write;
 *  - in each order: JSON hosts, `gql` for any op but `other`, `page` only
 *    for search, listings, threads, profiles, the inbox and writes; no
 *    duplicates, at least one route.
 * Invalid entries are dropped. `{}` restores the built-in orders. The
 * file's `gql` section (app API documents) isn't read here:
 * app/redditRoutesRemote.ts hands it to gql/operations.ts.
 */
export function setRouteOverrides(raw: unknown): void {
  const file =
    raw && typeof raw === "object"
      ? (raw as { ops?: unknown; guestOps?: unknown })
      : {};
  overrides = validOrders(file.ops, true);
  guestOverrides = validOrders(file.guestOps, false);
}

/** Report route events (blocked / cooled / fallback that answered / …). */
export function setRouteEventHandler(fn?: (e: RouteEvent) => void): void {
  onEvent = fn;
}

/**
 * Per op: the route a request would try first now, the first route of the
 * built-in order for this session (a guest's isn't www), that order's
 * first with the user's read preference applied (writes ignore it), and
 * the routes cooling.
 */
export function routeSnapshot(account: string): {
  op: RouteOp;
  first: RouteId;
  usual: RouteId;
  preferred: RouteId;
  cooling: RouteId[];
}[] {
  const guest = isGuestAccountId(account);
  return ROUTE_OPS.map((op) => {
    const builtIn = defaultOrder(op, guest && gqlOrders);
    return {
      op,
      first: routesToTry(account, op)[0],
      usual: builtIn[0],
      preferred: (op === "write" ? builtIn : withPreference(builtIn))[0],
      cooling: routeOrder(op, account).filter((r) =>
        isRouteCooling(account, op, r),
      ),
    };
  });
}

/** Forget every block and cooldown (Settings → About: "Retry all hosts"). */
export function clearRouteHealth(): void {
  const keep = readPreference();
  try {
    getStore().clear();
  } catch {
    /* best-effort */
  }
  if (keep !== "auto") setReadPreference(keep);
}

/**
 * Test seam: a store, a clock, and a clean slate. `gqlOrders` turns the
 * built-in orders that name the app API on.
 */
export function __resetRoutesForTests(
  opts: {
    store?: RouteStore;
    now?: () => number;
    gqlOrders?: boolean;
  } = {},
): void {
  store = opts.store ?? null;
  now = opts.now ?? Date.now;
  gqlOrders = opts.gqlOrders ?? GQL_ORDERS_ON;
  overrides = {};
  guestOverrides = {};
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
export function rehost(url: string, route: JsonHost): string {
  return url.startsWith(WWW_PREFIX)
    ? `${HOSTS[route]}${url.slice(HOSTS.www.length)}`
    : url;
}

/** The request without the options only the routed transport reads. */
function plainOptions(options: RequestOptions): RequestOptions {
  const {
    routes: _routes,
    onRoute: _onRoute,
    routeKey: _routeKey,
    forgiveBlocks: _forgiveBlocks,
    ...rest
  } = options;
  return rest;
}

/**
 * `inner` with every routable request (a JSON GET to www.reddit.com) sent
 * through the route table for `account()`'s session. Everything else passes
 * straight through.
 *
 * The route runner names the hosts itself (`options.routes`, already minus
 * the cooling ones) and reports its own fallbacks; `options.onRoute` tells
 * it which host answered.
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
    const plain = plainOptions(options);
    if (
      method !== "GET" ||
      options.parse === "text" ||
      !url.startsWith(WWW_PREFIX)
    )
      return inner.request<T>(url, plain);
    const path = url.slice(HOSTS.www.length);
    const op = classifyPath(path);
    const who = account();
    const explicit = options.routes;
    let routes: JsonHost[] = explicit
      ? [...explicit]
      : routesToTry(who, op).filter(isJsonHost);
    // Every JSON host is cooling: still probe the first one.
    if (!routes.length)
      routes = routeOrder(op, who).filter(isJsonHost).slice(0, 1);
    if (!routes.length) return inner.request<T>(url, plain);
    let first: unknown;
    for (const [i, route] of routes.entries()) {
      try {
        const res = await inner.request<T>(rehost(url, route), plain);
        noteRouteOk(who, op, route);
        options.onRoute?.(route);
        if (i > 0 && !explicit)
          reportRouteEvent({ op, route, outcome: "fallback_ok" });
        return res;
      } catch (e) {
        // Nothing was sent (no session for a signed-in read): every host
        // would say the same, and none of them refused.
        if (isPreflight(e)) throw e;
        // An answer about the community, not the host: no host says better.
        if (isFinal(e)) throw e;
        if (!isRouteBlock(e) || options.signal?.aborted) throw e;
        first ??= e;
        if (!options.forgiveBlocks)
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
  /**
   * A cookie of the web session. The oauth write route sends the raw
   * `token_v2` when there's no {@link bearer}.
   * @deprecated The jar's token_v2 can be stale or a guest's: use bearer.
   */
  cookie?: (name: string) => Promise<string | undefined>;
  /**
   * A fresh signed-in token_v2 for the oauth write route; undefined skips
   * that route without sending anything. Wins over `cookie`.
   */
  bearer?: () => Promise<string | undefined>;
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
 * A classic write a host answered with a 200 and didn't run: it read the
 * session as signed out, wants a captcha, or its form failed
 * (`success: false`, from the writes that don't take `api_type`). Nothing was
 * written, so the next host or route may send it. Reddit's other errors are
 * about what was sent, and each write reads those itself (reddit-adapter.ts).
 */
function classicRefusal(answer: unknown): Error | undefined {
  const res = answer as
    | { json?: { errors?: unknown }; success?: unknown }
    | null
    | undefined;
  const errs = res?.json?.errors;
  const codes = Array.isArray(errs) ? errs.map((e) => e?.[0]) : [];
  if (codes.includes("USER_REQUIRED"))
    return refused(new NotAuthenticatedError());
  // Worded as a rejection, so the user reads it (ui/writeErrors.ts).
  // Reddit's own words here ("care to try these again?") don't say what
  // to do.
  if (codes.includes("BAD_CAPTCHA"))
    return refused(
      new ForbiddenError(
        "Reddit rejected the request: Reddit wants a captcha for it. Use reddit.com instead.",
      ),
    );
  if (res?.success === false) return refused(new ForbiddenError());
  return undefined;
}

/**
 * A classic write (POST www /api/*): www with the cookie + modhash, then
 * oauth.reddit.com with the same form and the session's own `token_v2` as
 * bearer (no modhash). Reports say it takes classic writes that www turns
 * away (Apollo-Reborn #1298/#1311). Health is kept per write ("write:vote",
 * "write:compose", …; `options.routeKey`, else the endpoint in the URL):
 * /api/compose 401ing for cookies (reported Oct 2026) mustn't send votes
 * elsewhere. A write moves to oauth only when www provably didn't take it
 * ({@link writeMayFallThrough}, or a 200 that says so,
 * {@link classicRefusal}): a timeout, lost signal or rate limit
 * never resends one that may have landed, and neither does an unreadable
 * answer to a write that mustn't happen twice (`idempotent: false`). The
 * app API and the web app, the routes after these, are the adapter's (they
 * need to know what the write means).
 *
 * A session with no modhash to be had skips www, which wants one, and still
 * asks oauth: a private message has no other route.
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
  // A write not named in WRITE_ENDPOINTS gets the order every write has.
  const key = (options.routeKey ?? `write:${endpoint}`) as WriteKey;
  const plain = plainOptions(options);
  const modhash = !options.requireAuth || !!options.auth?.modhash;
  const order = (options.routes ?? routeOrder(key, who)).filter(
    (r): r is "www" | "oauth" =>
      (r === "www" && modhash) || (r === "oauth" && (modhash || !!opts.bearer)),
  );
  // Signed out there's nothing to route: the transport's own refusal.
  if (!modhash && !order.length) return inner.request<T>(url, plain);
  const live = order.filter((r) => !isRouteCooling(who, key, r));
  const routes = live.length ? live : order.slice(0, 1);
  if (!routes.length)
    throw preflight(new ForbiddenError("No classic route for this write."));
  const idempotent = options.idempotent !== false;
  let first: unknown;
  let skipped: unknown;
  for (const [i, route] of routes.entries()) {
    try {
      let res: T;
      if (route === "www") {
        res = await inner.request<T>(url, {
          ...plain,
          headers: { ...SAME_ORIGIN_HEADERS, ...plain.headers },
        });
      } else {
        const token = opts.bearer
          ? await opts.bearer()
          : await opts.cookie?.("token_v2");
        if (!token) throw preflight(new NotAuthenticatedError("No web token."));
        res = await inner.request<T>(rehost(url, "oauth"), {
          ...plain,
          requireAuth: false,
          auth: {},
          headers: { ...plain.headers, Authorization: `Bearer ${token}` },
        });
      }
      // Before the host counts as working: the next one gets the write.
      const unsent = classicRefusal(res);
      if (unsent) throw unsent;
      noteRouteOk(who, key, route);
      options.onRoute?.(route);
      if (i > 0 && !options.routes)
        reportRouteEvent({ op: key, route, outcome: "fallback_ok" });
      return res;
    } catch (e) {
      if (options.signal?.aborted) throw e;
      if (isPreflight(e)) {
        skipped ??= e;
        continue;
      }
      if (isRouteBlock(e) && !isFinal(e))
        noteRouteBlocked(who, key, route, (e as { code?: string }).code);
      if (!writeMayFallThrough(e, idempotent, options.signal)) throw e;
      first ??= e;
    }
  }
  throw first ?? skipped;
}
