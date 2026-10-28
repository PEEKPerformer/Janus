import {
  DEFAULT_ROUTES,
  type RouteOp,
  type SearchRoute,
} from "../sources/reddit/routes";

/**
 * Settings → About → Network: which Reddit host each kind of read uses now
 * (sources/reddit/routes.ts). Pure formatting, so it's tested without
 * rendering.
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

const HOST_LABEL: Record<SearchRoute, string> = {
  www: "www",
  oauth: "oauth",
  old: "old",
  page: "web pages",
};

type Snapshot = { op: RouteOp; first: SearchRoute; cooling: SearchRoute[] }[];

/** "All normal" or "2 rerouted · 1 host cooling". */
export function routeValueLabel(snap: Snapshot): string {
  const moved = snap.filter((s) => s.first !== DEFAULT_ROUTES[s.op][0]);
  const cooling = snap.reduce((n, s) => n + s.cooling.length, 0);
  if (!moved.length && !cooling) return "All normal";
  return [
    moved.length ? `${moved.length} rerouted` : "",
    cooling ? `${cooling} host${cooling === 1 ? "" : "s"} cooling` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** "search via oauth · feeds via www · …" — only the ones off www. */
export function routeDetailLabel(snap: Snapshot): string {
  const off = snap.filter((s) => s.first !== "www");
  if (!off.length) return "Every read goes to www.reddit.com.";
  return off
    .map((s) => `${OP_LABEL[s.op]} via ${HOST_LABEL[s.first]}`)
    .join(" · ");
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
