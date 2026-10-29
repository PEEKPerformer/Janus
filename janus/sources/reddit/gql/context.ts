import type { AccountRef } from "../../../core/adapter";
import type { JanusId } from "../../../core/ids";
import type { Post } from "../../../core/model";
import type { GqlErrorItem } from "./errors";
import type { GqlHost, GqlOpName } from "./operations";

/**
 * What every app API read and write is written against. The reads and
 * writes are free functions over a GqlCtx: they never see the adapter, the
 * transport or the token, so each area tests them with a fake ctx
 * (testing/fakeCtx.ts) that answers from fixtures.
 */

/** A query's data, plus any errors Reddit sent alongside it. */
export interface GqlResult<T> {
  data: T;
  errors: GqlErrorItem[];
}

export interface GqlRunOptions {
  /**
   * The caller needs a signed-in token while the adapter's account may still
   * be the guest (restore, completeLogin).
   */
  expectUser?: boolean;
  timeoutMs?: number;
  /** Don't fall back to the op's backup document. */
  noBackup?: boolean;
  /**
   * Other calls may join this request (a lookup kept in the session cache).
   * It goes out at interactive priority and without this call's abort
   * signal, so one caller's cancel or low priority can't fail the rest; each
   * caller waits on it with its own signal ({@link joinShared}).
   */
  shared?: boolean;
}

function abortError(): Error {
  const e = new Error("Request aborted");
  e.name = "AbortError";
  return e;
}

/**
 * Wait on a request other callers share, until it settles or `signal`
 * aborts. Aborting ends this caller's wait only: the request goes on for
 * the others, and what it gets is still kept.
 */
export function joinShared<T>(
  shared: Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) return shared;
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal.addEventListener("abort", onAbort, { once: true });
    shared.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}

/** An AbortError when `signal` has already aborted. */
export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

/** What the app API route reports to telemetry (routes.ts maps it). */
export type GqlOpOutcome =
  | "hash_dead"
  | "schema_error"
  | "upstream_error"
  | "partial_data"
  | "ua_block"
  | "edge_block"
  | "backup_used";

export type GqlEvent =
  | { kind: "op"; op: string; outcome: GqlOpOutcome; code?: string }
  | {
      kind: "token";
      outcome:
        | "token_minted"
        | "token_failed"
        | "token_wrong_kind"
        | "token_refreshed";
      code?: string;
    };

export interface GqlCtx {
  /**
   * One persisted op through the adapter's current transport view (so a
   * background read stays background). Throws classified errors
   * (classify.ts).
   */
  run<T = any>(
    op: GqlOpName,
    variables: Record<string, unknown>,
    opts?: GqlRunOptions,
  ): Promise<GqlResult<T>>;
  /**
   * A write: the signed-in check first (a guest token answers some writes
   * `ok: true` while doing nothing), then run, then assertMutationOk.
   * Returns `data[root]`.
   */
  mutate<T = Record<string, unknown>>(
    op: GqlOpName,
    variables: Record<string, unknown>,
  ): Promise<T>;
  /**
   * mutate's signed-in check on its own, for a write that looks an id up
   * first (a t5 or t2): made before the lookup, a lapsed session spends no
   * request at all. Throws a preflight NotAuthenticatedError.
   */
  assertSignedIn(op: GqlOpName): Promise<void>;
  account(): AccountRef;
  readonly signal?: AbortSignal;
  /** Adapter memory (post → community + permalink). Every Post read goes through it. */
  remember(posts: Post[]): Post[];
  postMeta(id: JanusId): { sub: string; permalink?: string } | undefined;
  readonly cache: GqlSessionCache;
  /** The app API's window is below the background floor: skip optional work. */
  budgetLow(): boolean;
  now(): number;
  /** Area telemetry, e.g. a crafted comment cursor that stopped working. */
  event(e: GqlEvent): void;
}

/**
 * Lookups kept for the session (cleared on every account change). Each map
 * holds the request itself, so simultaneous lookups share one, and a failed
 * one is dropped rather than remembered.
 */
export interface GqlSessionCache {
  /**
   * Lowercased subreddit name → SubredditInfoByName's root (null: no such
   * sub) and when it was asked. Read back for 5 minutes (reads/lookup.ts).
   */
  subredditInfo: Map<
    string,
    { at: number; value: Promise<GqlSubredditInfo | null> }
  >;
  /** Lowercased username → UserProfile's root, kept 60 s. */
  userProfile: Map<
    string,
    { at: number; value: Promise<GqlRedditorNode | null> }
  >;
  /** Notification ids marked read this session (the inbox lags behind). */
  inboxRead: Set<string>;
  /** When "mark all read" last ran this session. */
  inboxAllReadAt?: number;
  clear(): void;
}

export function createSessionCache(): GqlSessionCache {
  const cache: GqlSessionCache = {
    subredditInfo: new Map(),
    userProfile: new Map(),
    inboxRead: new Set(),
    clear() {
      cache.subredditInfo.clear();
      cache.userProfile.clear();
      cache.inboxRead.clear();
      cache.inboxAllReadAt = undefined;
    },
  };
  return cache;
}

/** SubredditInfoByName's root. UnavailableSubreddit has no name. */
export type GqlSubredditInfo = {
  __typename: "Subreddit" | "UnavailableSubreddit";
  id: string;
  name?: string;
  forbiddenReason?: string;
  [k: string]: unknown;
};

/** UserProfile's root: Redditor, UnavailableRedditor or DeletedRedditor. */
export type GqlRedditorNode = {
  __typename: string;
  id?: string;
  name?: string;
  [k: string]: unknown;
};

/** Settings → About's view of the app API. Never carries the token. */
export interface GqlStatus {
  tokenKind?: "guest" | "user";
  tokenExpiresInSec?: number;
  mintFailures: number;
  lastError?: string;
  window: {
    host: GqlHost;
    limit?: number;
    remaining?: number;
    resetInSec?: number;
  }[];
  deadOps: { op: string; hash8: string }[];
  offOps: string[];
}
