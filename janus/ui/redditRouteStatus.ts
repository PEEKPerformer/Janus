import type { GqlStatus } from "../sources/reddit/gql/context";
import type { RouteId, RouteOp } from "../sources/reddit/routes";

/**
 * Settings → About → "Reddit hosts": which Reddit route each kind of read
 * uses now (sources/reddit/routes.ts), and how Reddit's app API stands
 * (sources/reddit/gql/). Pure formatting, so it's tested without rendering.
 */

const OP_LABEL: Record<RouteOp, string> = {
  search: "search",
  info: "icons",
  listing: "feeds",
  comments: "threads",
  user: "profiles",
  inbox: "inbox",
  subreddits: "communities",
  multi: "custom feeds",
  community: "community pages",
  other: "other",
  write: "actions",
};

const HOST_LABEL: Record<RouteId, string> = {
  www: "www",
  oauth: "oauth",
  old: "old",
  gql: "app API",
  page: "web pages",
};

/**
 * routes.routeSnapshot: per op, the route tried first now, the first route
 * of the session's built-in order, that order's first with the user's read
 * preference applied, and the routes cooling down.
 */
type Snapshot = {
  op: RouteOp;
  first: RouteId;
  usual: RouteId;
  preferred: RouteId;
  cooling: RouteId[];
}[];

/**
 * "All normal" or "2 rerouted · 1 host cooling". A reroute is an op off its
 * session's own built-in order with the user's read preference applied: a
 * guest's usual route isn't one, and neither is a route the user picked.
 */
export function routeValueLabel(snap: Snapshot): string {
  const moved = snap.filter((s) => s.first !== s.preferred);
  const cooling = snap.reduce((n, s) => n + s.cooling.length, 0);
  if (!moved.length && !cooling) return "All normal";
  return [
    moved.length ? `${moved.length} rerouted` : "",
    cooling ? `${cooling} host${cooling === 1 ? "" : "s"} cooling` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * "search and icons via oauth · feeds via app API". Signed in, every op off
 * www is listed, its built-in ones included (search and feeds go to oauth).
 * Signed out, app API first is the built-in order, so only an op moved off
 * it is listed.
 */
export function routeDetailLabel(snap: Snapshot, guest = false): string {
  const off = snap.filter((s) =>
    guest ? s.first !== s.usual : s.first !== "www",
  );
  if (!off.length)
    return guest
      ? "Signed out: reads go through Reddit's app API"
      : "Every read goes to www.reddit.com.";
  // One phrase per route, in the order the routes first appear.
  const byRoute = new Map<RouteId, string[]>();
  for (const s of off)
    byRoute.set(s.first, [...(byRoute.get(s.first) ?? []), OP_LABEL[s.op]]);
  return [...byRoute]
    .map(([route, ops]) => `${andList(ops)} via ${HOST_LABEL[route]}`)
    .join(" · ");
}

/** "a", "a and b", "a, b and c". */
function andList(items: string[]): string {
  return items.length > 1
    ? `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`
    : items[0];
}

/** One line for the clipboard (bug reports). */
export function routeDiagnostics(snap: Snapshot): string {
  return snap
    .map(
      (s) =>
        `${s.op}:${s.first}${s.cooling.length ? ` (cooling ${s.cooling.join("+")})` : ""}`,
    )
    .join(", ");
}

// --- Reddit's app API ---------------------------------------------------------

/**
 * Anything shaped like a token, and anything after one's start: the row and
 * the copied line must never carry a token, whatever an error message held.
 * Op names and hash prefixes never contain "eyJ".
 */
const TOKENISH = /eyJ[\w.-]*/g;

/**
 * The row's value: which kind of token the app API has. "Off" when the
 * build has no app API route (the demo, tests).
 */
export function gqlValueLabel(status: GqlStatus | undefined): string {
  if (!status) return "Off";
  if (status.tokenKind === "user") return "Signed in";
  if (status.tokenKind === "guest") return "Signed out";
  return "No token";
}

/** The window the app API has spent most of, when Reddit has said. */
function tightestWindow(status: GqlStatus) {
  const known = status.window.filter(
    (w) => w.limit !== undefined && w.remaining !== undefined && w.limit > 0,
  );
  return known.sort(
    (a, b) => a.remaining! / a.limit! - b.remaining! / b.limit!,
  )[0];
}

/** "4 min", "30 s", "23 h". */
function span(sec: number): string {
  if (sec >= 3600) return `${Math.floor(sec / 3600)} h`;
  if (sec >= 60) return `${Math.ceil(sec / 60)} min`;
  return `${Math.max(0, Math.round(sec))} s`;
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * "512 of 600 requests left · resets in 4 min · 1 retired query · token in
 * 23 h". Retired queries are ones Reddit no longer answers; switched-off
 * ones are the remote file's kill switch.
 */
export function gqlDetailLabel(status: GqlStatus | undefined): string {
  if (!status) return "Not used in this build.";
  const parts: string[] = [];
  const w = tightestWindow(status);
  if (w) {
    parts.push(`${w.remaining} of ${w.limit} requests left`);
    if (w.resetInSec !== undefined)
      parts.push(`resets in ${span(w.resetInSec)}`);
  }
  if (status.deadOps.length)
    parts.push(
      plural(status.deadOps.length, "retired query", "retired queries"),
    );
  if (status.offOps.length)
    parts.push(
      plural(
        status.offOps.length,
        "query switched off",
        "queries switched off",
      ),
    );
  if (status.tokenKind && status.tokenExpiresInSec !== undefined)
    parts.push(
      status.tokenExpiresInSec > 0
        ? `token in ${span(status.tokenExpiresInSec)}`
        : "token expired",
    );
  if (!status.tokenKind && status.mintFailures)
    parts.push(
      plural(
        status.mintFailures,
        "failed token request",
        "failed token requests",
      ),
    );
  return parts.length ? parts.join(" · ") : "No requests yet";
}

/**
 * One line for the clipboard (bug reports), e.g. `token:user exp:82800s
 * window:cf 512/600 reset:240s dead:SearchPosts(c3d31b88) mint_failures:0`.
 * Never the token itself.
 */
export function gqlDiagnostics(status: GqlStatus | undefined): string {
  if (!status) return "gql:off";
  const parts = [
    `token:${status.tokenKind ?? "none"}`,
    status.tokenExpiresInSec !== undefined
      ? `exp:${Math.round(status.tokenExpiresInSec)}s`
      : "",
    ...status.window.map(
      (w) =>
        `window:${w.host} ${w.remaining ?? "?"}/${w.limit ?? "?"}` +
        (w.resetInSec !== undefined
          ? ` reset:${Math.round(w.resetInSec)}s`
          : ""),
    ),
    status.deadOps.length
      ? `dead:${status.deadOps.map((d) => `${d.op}(${d.hash8})`).join(",")}`
      : "",
    status.offOps.length ? `off:${status.offOps.join(",")}` : "",
    `mint_failures:${status.mintFailures}`,
    status.lastError ? `last_error:${status.lastError}` : "",
  ];
  return parts.filter(Boolean).join(" ").replace(TOKENISH, "<token>");
}
