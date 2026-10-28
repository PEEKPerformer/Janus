import { createMMKV } from "react-native-mmkv";

import type { RouteStore } from "../routes";
import type { GqlOperationDef } from "./opTypes";
import { COMMENT_OPS } from "./ops/comments";
import { COMMUNITY_OPS } from "./ops/community";
import { FEED_OPS } from "./ops/feeds";
import { SIGNED_IN_OPS } from "./ops/signedIn";
import { USER_OPS } from "./ops/users";
import { WRITE_OPS } from "./ops/writes";

/**
 * Every persisted query Janus may send to Reddit's app GraphQL, and what
 * keeps that list working as Reddit retires documents.
 *
 * Reddit drops an old app version's documents without notice. A dead hash
 * answers "persisted query not found", and then:
 *  - It is remembered, by hash, for 6 h (persisted), so the op costs no
 *    request until then. Keyed by the hash, not the op, so a new hash from
 *    the remote file is live at once.
 *  - Ops with a `backup` (another app version's document for the same
 *    variables) try that once instead.
 *  - The remote routes file (config/reddit-routes.json `gql`) can swap a
 *    known op's hash, switch an op off (a kill switch: its backup stays
 *    off too), or reorder the two hosts. It can never add an op, a variable
 *    or query text.
 */

type Merged<T extends readonly object[]> = T extends readonly [
  infer H,
  ...infer R extends readonly object[],
]
  ? H & Merged<R>
  : unknown;

/** One registry from the area files. A key in two of them throws at load. */
export function mergeOps<T extends Record<string, GqlOperationDef>[]>(
  ...parts: T
): Merged<T> {
  const out: Record<string, GqlOperationDef> = {};
  for (const part of parts)
    for (const [name, def] of Object.entries(part)) {
      if (Object.prototype.hasOwnProperty.call(out, name))
        throw new Error(`gql operation ${name} is registered twice.`);
      out[name] = def;
    }
  return out as Merged<T>;
}

export const GQL_OPERATIONS = mergeOps(
  FEED_OPS,
  COMMENT_OPS,
  COMMUNITY_OPS,
  USER_OPS,
  SIGNED_IN_OPS,
  WRITE_OPS,
);

export type GqlOpName = keyof typeof GQL_OPERATIONS;
export const GQL_OP_NAMES: readonly GqlOpName[] = Object.keys(
  GQL_OPERATIONS,
) as GqlOpName[];

/** cf = Cloudflare (Hydra's choice), fastly = gql-fed's other edge. */
export type GqlHost = "cf" | "fastly";
export const GQL_HOST_URLS: Record<GqlHost, string> = {
  cf: "https://cf.gql-fed.reddit.com/",
  fastly: "https://gql-fed.reddit.com/",
};
const DEFAULT_HOSTS: readonly GqlHost[] = ["cf", "fastly"];

export interface ResolvedGqlOp extends GqlOperationDef {
  name: GqlOpName;
  /** What goes on the wire. */
  operationName: string;
  /** The hash came from the remote file. */
  overridden: boolean;
}

export const DEAD_HASH_MS = 6 * 60 * 60 * 1000;
export const MAX_HASH_OVERRIDES = 200;
const HASH = /^[0-9a-f]{64}$/;

interface Overrides {
  hashes: Partial<Record<GqlOpName, string>>;
  off: Set<GqlOpName>;
  hosts?: GqlHost[];
}

const noOverrides = (): Overrides => ({ hashes: {}, off: new Set() });

let overrides: Overrides = noOverrides();
let store: RouteStore | null = null;
let now: () => number = Date.now;

function mmkvStore(): RouteStore {
  const s = createMMKV({ id: "janus.redditGql.v1" });
  return {
    get: (k) => s.getString(k),
    set: (k, v) => s.set(k, v),
    clear: () => s.clearAll(),
  };
}
const getStore = () => (store ??= mmkvStore());

function isOpName(name: unknown): name is GqlOpName {
  return (
    typeof name === "string" &&
    Object.prototype.hasOwnProperty.call(GQL_OPERATIONS, name)
  );
}

/** The effective op: built in, with a remote hash override applied. */
export function gqlOperation(name: GqlOpName): ResolvedGqlOp {
  if (!isOpName(name)) throw new Error(`Unknown gql operation ${name}.`);
  const def: GqlOperationDef = GQL_OPERATIONS[name];
  const override = overrides.hashes[name];
  return {
    ...def,
    name,
    operationName: def.operationName ?? name,
    hash: override ?? def.hash,
    overridden: override !== undefined && override !== def.hash,
  };
}

function isDead(hash: string): boolean {
  try {
    const raw = getStore().get(`dead:${hash}`);
    const until = raw ? (JSON.parse(raw) as { until?: unknown }).until : 0;
    return typeof until === "number" && until > now();
  } catch {
    return false;
  }
}

/** Whether the app API can serve this op now: not switched off, hash alive. */
export function gqlOpUsable(name: GqlOpName): boolean {
  return !overrides.off.has(name) && !isDead(gqlOperation(name).hash);
}

/**
 * Whether the remote file switched this op off. Off means off: its backup
 * document doesn't run in its place either (only a retired hash hands over
 * to the backup).
 */
export function gqlOpOff(name: GqlOpName): boolean {
  return overrides.off.has(name);
}

/** Host order: the remote file's, else cf then fastly. The client uses [0]. */
export function gqlHosts(): readonly GqlHost[] {
  return overrides.hosts?.length ? overrides.hosts : DEFAULT_HOSTS;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * Install the remote file's `gql` block. Each bad entry is dropped on its
 * own and the rest apply; anything that isn't an object (or `{}`) means the
 * built-ins. Hashes must be 64 lowercase hex: an uppercase one is a typo,
 * not a hash. Never throws.
 */
export function setGqlOverrides(raw: unknown): void {
  const next = noOverrides();
  try {
    if (isPlainObject(raw)) {
      if (Array.isArray(raw.hosts)) {
        const hosts = raw.hosts.filter(
          (h): h is GqlHost => h === "cf" || h === "fastly",
        );
        if (hosts.length) next.hosts = [...new Set(hosts)];
      }
      if (isPlainObject(raw.hashes)) {
        const entries = Object.entries(raw.hashes).slice(0, MAX_HASH_OVERRIDES);
        for (const [name, hash] of entries)
          if (isOpName(name) && typeof hash === "string" && HASH.test(hash))
            next.hashes[name] = hash;
      }
      if (Array.isArray(raw.off))
        for (const name of raw.off) if (isOpName(name)) next.off.add(name);
    }
  } catch {
    /* a malformed file keeps whatever validated before the failure */
  }
  overrides = next;
}

/** Reddit answered "persisted query not found" for this hash. */
export function markHashDead(name: GqlOpName, hash: string): void {
  try {
    getStore().set(
      `dead:${hash}`,
      JSON.stringify({ op: name, until: now() + DEAD_HASH_MS }),
    );
  } catch {
    /* best-effort: the next call just asks again */
  }
}

/** Forget every dead hash (Settings → About: "Retry all hosts"). */
export function clearDeadHashes(): void {
  try {
    getStore().clear();
  } catch {
    /* best-effort */
  }
}

/** For Settings → About: what the registry is doing differently now. */
export function gqlRegistryStatus(): {
  deadOps: { op: GqlOpName; hash8: string }[];
  offOps: GqlOpName[];
  overridden: GqlOpName[];
} {
  const deadOps: { op: GqlOpName; hash8: string }[] = [];
  const overridden: GqlOpName[] = [];
  for (const name of GQL_OP_NAMES) {
    const op = gqlOperation(name);
    if (isDead(op.hash)) deadOps.push({ op: name, hash8: op.hash.slice(0, 8) });
    if (op.overridden) overridden.push(name);
  }
  return { deadOps, offOps: [...overrides.off], overridden };
}

/** Test seam: a store, a clock, no overrides and no dead hashes. */
export function __resetGqlRegistryForTests(
  opts: { store?: RouteStore; now?: () => number } = {},
): void {
  store = opts.store ?? null;
  now = opts.now ?? Date.now;
  overrides = noOverrides();
  clearDeadHashes();
}
