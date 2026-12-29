import {
  ForbiddenError,
  NetworkError,
  ParseError,
  RateLimitError,
} from "../../core/errors";
import type { PageCursor } from "../../core/pagination";
import { parseCursor, type ParsedCursor } from "./cursor";
import { isFinal, isPreflight, isUpstream } from "./routeMarks";
import {
  familyOf,
  isJsonHost,
  isRouteBlock,
  isRouteCooling,
  noFallback,
  noteRouteBlocked,
  noteRouteOk,
  probeRoute,
  reportRouteEvent,
  routeOrder,
  writeMayFallThrough,
  type HealthOp,
  type JsonHost,
  type RouteFamily,
  type RouteId,
  type RouteOp,
  type WriteEndpoint,
  type WriteKey,
} from "./routes";

/**
 * One way to run every Reddit read and write over its routes.
 *
 * A method describes what each route would do (its JSON request, its web
 * page, Reddit's app API) and the runner walks the op's order
 * (routes.ts): it skips routes cooling down, tries the next one on a block,
 * stops on anything another route wouldn't fix, records health for the
 * routes the adapter runs itself, and only continues a list on a route
 * that can read its cursor (cursor.ts). The JSON hosts in a row are one
 * attempt: routedTransport tries them in turn and records their health.
 *
 * It knows nothing of the adapter, so it's tested with fake routes.
 */

/** What a route's implementation gets. */
export interface RouteCall {
  /** JSON only: the hosts to try, in order (→ RequestOptions.routes). */
  hosts?: readonly JsonHost[];
  /** JSON only: which host answered (→ RequestOptions.onRoute). */
  onRoute?: (h: JsonHost) => void;
  /** The caller's cursor, parsed. Each route reads its own form of it. */
  cursor?: ParsedCursor;
  signal?: AbortSignal;
}
export type RouteImpl<T> = (call: RouteCall) => Promise<T>;

export interface ReadPlan<T> {
  op: RouteOp;
  json?: RouteImpl<T>;
  gql?: RouteImpl<T>;
  page?: RouteImpl<T>;
  cursor?: PageCursor;
  /**
   * Which cursors a route can continue, where it differs from the default:
   * JSON takes neutral fullnames, JSON's own and legacy cursors; the app
   * API takes its own (g:, gqo:, gqs:); the web pages theirs (p:, w:).
   */
  accepts?: Partial<Record<RouteFamily, (c: ParsedCursor) => boolean>>;
  /**
   * Only this route may run: a load-more stub that route made means
   * nothing to another. It runs even while cooling down and even if a
   * remote order dropped it.
   */
  pinned?: RouteFamily;
  /**
   * The route that answers this read far more cheaply than the op's usual
   * first (one request against dozens): tried first unless it's cooling.
   */
  prefer?: RouteFamily;
  signal?: AbortSignal;
}

export interface WritePlan<T> {
  /** Health and per-write order key: `write:<endpoint>`. */
  endpoint: WriteEndpoint;
  /** Harmless to send twice (a vote, a save), so an unreadable answer may move on. */
  idempotent: boolean;
  /** www, then oauth (routedWrite): pass `hosts` as RequestOptions.routes. */
  classic?: RouteImpl<T>;
  gql?: RouteImpl<T>;
  /** Reddit's web app (route "page"). */
  web?: RouteImpl<T>;
  /**
   * The route that carries all of this write where the others may drop a
   * part of it: tried first, unless it's cooling or a remote order has
   * taken it out.
   */
  prefer?: RouteFamily;
  signal?: AbortSignal;
}

export interface RunnerEnv {
  /** The adapter's account id: health is kept per account. */
  account: string;
  guest: boolean;
}

/** A list's cursor reached a method that has no route left to continue it. */
export class CursorRouteError extends ParseError {}

export {
  finalAnswer,
  isFinal,
  isPreflight,
  isRefused,
  isUpstream,
  preflight,
  refused,
  upstream,
} from "./routeMarks";
export { noFallback, writeMayFallThrough } from "./routes";

const DEFAULT_ACCEPTS: Record<RouteFamily, (c: ParsedCursor) => boolean> = {
  json: (c) =>
    c.route === "neutral" || c.route === "unknown" || c.route === "json",
  gql: (c) => c.route === "gql",
  page: (c) => c.route === "page",
};

/** A read over the op's routes, first answer wins. */
export async function runRead<T>(
  env: RunnerEnv,
  plan: ReadPlan<T>,
): Promise<T> {
  const cursor = parseCursor(plan.cursor);
  const impl = (f: RouteFamily) =>
    f === "json" ? plan.json : f === "gql" ? plan.gql : plan.page;
  const eligible = (f: RouteFamily) =>
    !!impl(f) && (!cursor || (plan.accepts?.[f] ?? DEFAULT_ACCEPTS[f])(cursor));

  const configured = routeOrder(plan.op, env.account);
  let order: RouteId[];
  if (plan.pinned)
    order = !impl(plan.pinned)
      ? []
      : plan.pinned === "json"
        ? configured.filter(isJsonHost)
        : [plan.pinned];
  else {
    order = configured.filter((r) => eligible(familyOf(r)));
    order = preferred(order, plan.prefer);
  }
  if (!order.length) {
    if (cursor) {
      const route: RouteId =
        cursor.route === "gql"
          ? "gql"
          : cursor.route === "page"
            ? "page"
            : "www";
      reportRouteEvent({
        op: plan.op,
        route,
        outcome: "cursor_lost",
        code: cursor.tag || cursor.route,
      });
      throw new CursorRouteError(
        "Reddit stopped serving the rest of this list. Pull to refresh.",
      );
    }
    // A plan with no route at all, or a remote order that removed them all.
    throw new ForbiddenError("No route can read this.");
  }
  const tryList = plan.pinned ? order : liveRoutes(env.account, plan.op, order);

  let first: unknown;
  let skipped: unknown;
  let failedOnce = false;
  for (const seg of segments(tryList)) {
    if (plan.signal?.aborted) throw abortError();
    let answered: JsonHost | undefined;
    try {
      const res = await impl(seg.family)!({
        ...hostsOf(seg, (h) => {
          answered = h;
        }),
        cursor,
        signal: plan.signal,
      });
      const route: RouteId =
        seg.family === "json" ? (answered ?? seg.hosts[0]) : seg.family;
      if (seg.family !== "json") noteRouteOk(env.account, plan.op, route);
      if (route !== tryList[0])
        reportRouteEvent({ op: plan.op, route, outcome: "fallback_ok" });
      return res;
    } catch (e) {
      if (plan.signal?.aborted || (e as Error)?.name === "AbortError") throw e;
      // Nothing was sent, or the app API's document is retired (its own
      // memory has it): no health either way.
      if (isPreflight(e) || isHashDead(e)) {
        skipped ??= e;
        continue;
      }
      if (isFinal(e) || noFallback(e, plan.signal)) throw e;
      // Reddit's backend failed behind a route that works: try the next one
      // without holding it against this one.
      if (isUpstream(e) || serverFailed(e)) {
        first ??= e;
        // A second route's 5xx is Reddit being down, not one service. The
        // transport already retried each for some seconds, so asking the
        // rest only keeps the reader waiting.
        if (isServerError(e)) {
          if (failedOnce) throw first;
          failedOnce = true;
        }
        continue;
      }
      if (!isRouteBlock(e)) throw e;
      first ??= e;
      // routedTransport keeps the JSON hosts' health itself.
      if (seg.family !== "json")
        noteRouteBlocked(env.account, plan.op, seg.family, codeOf(e));
    }
  }
  // Nothing answered: the first real refusal (its wording is the one the UI
  // knows), else the first route that couldn't even ask.
  throw first ?? skipped;
}

/**
 * A write over its routes. It moves on only when the last route provably
 * didn't take it ({@link writeMayFallThrough}): a write that may have
 * landed must not land twice.
 */
export async function runWrite<T>(
  env: RunnerEnv,
  plan: WritePlan<T>,
): Promise<T> {
  const key: WriteKey = `write:${plan.endpoint}`;
  const impl = (f: RouteFamily) =>
    f === "json" ? plan.classic : f === "gql" ? plan.gql : plan.web;
  const order = preferred(
    routeOrder(key, env.account).filter((r) => !!impl(familyOf(r))),
    plan.prefer,
  );
  if (!order.length) throw new ForbiddenError("No route can send this.");
  const tryList = liveRoutes(env.account, key, order);

  let first: unknown;
  let skipped: unknown;
  // Reddit's backend failed on it: it may have run, so that is what the
  // user hears, not that another route refused it.
  let failed: unknown;
  for (const seg of segments(tryList)) {
    if (plan.signal?.aborted) throw abortError();
    let answered: JsonHost | undefined;
    try {
      const res = await impl(seg.family)!({
        ...hostsOf(seg, (h) => {
          answered = h;
        }),
        signal: plan.signal,
      });
      const route: RouteId =
        seg.family === "json" ? (answered ?? seg.hosts[0]) : seg.family;
      if (seg.family !== "json") noteRouteOk(env.account, key, route);
      if (route !== tryList[0])
        reportRouteEvent({ op: key, route, outcome: "fallback_ok" });
      return res;
    } catch (e) {
      if (plan.signal?.aborted || (e as Error)?.name === "AbortError") throw e;
      if (isPreflight(e) || isHashDead(e)) {
        skipped ??= e;
        continue;
      }
      // The app API's "forbidden" is about this post or comment (an archived
      // one, say), from a route that works: the next vote starts there again.
      if (seg.family !== "json" && isRouteBlock(e) && codeOf(e) !== "forbidden")
        noteRouteBlocked(env.account, key, seg.family, codeOf(e));
      // The app API has a rate window of its own: www's may have room, and
      // a vote or a save that goes there too does no harm.
      const ownWindow =
        seg.family === "gql" && plan.idempotent && e instanceof RateLimitError;
      if (!ownWindow && !writeMayFallThrough(e, plan.idempotent, plan.signal))
        throw e;
      if (isUpstream(e)) failed ??= e;
      first ??= e;
    }
  }
  throw failed ?? first ?? skipped;
}

/**
 * The order minus the routes cooling down for this account and op, plus
 * one probe so a route that reopens is noticed:
 *  - everything cooling: the route that refused for the shortest time, else
 *    the order's first (routes.ts, probeRoute);
 *  - only the JSON hosts cooling: their first one, after the live routes,
 *    as routedTransport has always probed it. It is asked only when every
 *    live route failed, never ahead of one that works.
 */
function liveRoutes(
  account: string,
  op: HealthOp,
  order: readonly RouteId[],
): RouteId[] {
  const live = order.filter((r) => !isRouteCooling(account, op, r));
  if (!live.length) return probeRoute(account, op, order);
  const probe = order.find(isJsonHost);
  if (probe && !live.some(isJsonHost)) return [...live, probe];
  return live;
}

/** The order with a plan's preferred route in front. */
function preferred(order: RouteId[], prefer?: RouteFamily): RouteId[] {
  if (!prefer) return order;
  const first = (r: RouteId) => familyOf(r) === prefer;
  return [...order.filter(first), ...order.filter((r) => !first(r))];
}

type Segment =
  | { family: "json"; hosts: JsonHost[] }
  | { family: "gql" | "page" };

/** Consecutive JSON hosts are one attempt (one transport call). */
function segments(routes: readonly RouteId[]): Segment[] {
  const out: Segment[] = [];
  for (const r of routes) {
    const last = out[out.length - 1];
    if (!isJsonHost(r)) out.push({ family: r });
    else if (last?.family === "json") last.hosts.push(r);
    else out.push({ family: "json", hosts: [r] });
  }
  return out;
}

/** A json segment's hosts and the hook that hears which one answered. */
function hostsOf(
  seg: Segment,
  onRoute: (h: JsonHost) => void,
): Pick<RouteCall, "hosts" | "onRoute"> {
  return seg.family === "json" ? { hosts: seg.hosts, onRoute } : {};
}

/**
 * An answer that is only a failure (a 5xx, a 410): the network is fine and
 * this server isn't, which says nothing about another. A lost signal or a
 * timeout has no status.
 */
function serverFailed(e: unknown): boolean {
  return e instanceof NetworkError && e.status !== undefined;
}

/**
 * A 5xx, or the app API timing out (its 504). Not a 410, which is one host
 * closed for good, nor an answer that was only missing what was asked for.
 */
function isServerError(e: unknown): boolean {
  return e instanceof NetworkError && (e.status ?? 0) >= 500;
}

function isHashDead(e: unknown): boolean {
  return (e as { reason?: unknown } | null)?.reason === "hash_dead";
}

function codeOf(e: unknown): string {
  const err = e as { reason?: unknown; code?: unknown } | null;
  return String(err?.reason ?? err?.code ?? "BLOCKED");
}

function abortError(): Error {
  const e = new Error("Request aborted");
  e.name = "AbortError";
  return e;
}
