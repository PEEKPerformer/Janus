import { createSwrCache, type SwrCache } from "./swrCache";
import { communityIconKey } from "./communityIcons";
import { registerAccountCache } from "./accountCaches";
import type { SourceAdapter } from "../core/adapter";
import { runAtPriority } from "../core/requestBudget";
import type {
  Community,
  CommunityRule,
  Multireddit,
  PostFlairChoice,
  PostRequirements,
} from "../core/model";
import type { JanusId } from "../core/ids";

/**
 * Disk caches for the slow-changing community data used while WRITING:
 * community rules (compose rules row, report sheet, About), Reddit post flairs
 * (compose flair sheet), what a community asks of a new post, the signed-in user's multireddits (drawer section +
 * "Add to multireddit" picker), and the cross-instance community resolution
 * the composer does when posting to a remote Lemmy community from your home
 * account. All stale-while-revalidate:
 *
 *  - within the fresh window: served from disk, no network;
 *  - stale but younger than the max age: served instantly, ONE background
 *    refetch (de-duped per key) writes through and notifies `onRefresh`;
 *  - older / missing: a blocking fetch; on failure a stale value still wins.
 *
 * Keys that depend on WHO is asking (flairs: Reddit hides mod-only flair from
 * non-mods; multireddits) are scoped by account id, and
 * {@link invalidateCommunityExtrasForAccount} drops them on sign-out without
 * enumerating keys (a per-account epoch: older entries read as misses).
 */

export const COMMUNITY_EXTRAS_CACHE: SwrCache = createSwrCache(
  "janus.communityExtras.v1",
);

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export const RULES_FRESH_MS = DAY;
export const FLAIRS_FRESH_MS = DAY;
/**
 * "No flair" re-checks sooner: a community that turns flair on usually
 * insists on it too, and an empty list hides the row it's picked from.
 */
export const EMPTY_FLAIRS_FRESH_MS = 60 * MINUTE;
/** What a community asks of a post: mods change it, but rarely. */
export const REQUIREMENTS_FRESH_MS = 6 * 60 * MINUTE;
/**
 * Multireddits paint from cache for a day, but revalidate in the background
 * once older than this (edits made on reddit.com still show up quickly).
 */
export const MULTIS_FRESH_MS = 5 * MINUTE;
export const MULTIS_MAX_AGE_MS = DAY;
export const RESOLVED_FRESH_MS = DAY;
/** Anything older is ignored (not worth painting). */
export const EXTRAS_MAX_AGE_MS = 7 * DAY;

// --- Keys --------------------------------------------------------------------

export function rulesKey(communityId: string): string {
  return `rules:${communityIconKey(communityId)}`;
}
/** Account ids are compared case-insensitively (as accountCaches does). */
const acct = (accountId: string) => accountId.toLowerCase();

export function flairsKey(accountId: string, communityId: string): string {
  return `flairs:${acct(accountId)}:${communityIconKey(communityId)}`;
}
/** Per account: a moderator may be excused from what members must do. */
export function requirementsKey(
  accountId: string,
  communityId: string,
): string {
  return `requirements:${acct(accountId)}:${communityIconKey(communityId)}`;
}
export function multisKey(accountId: string): string {
  return `multis:${acct(accountId)}`;
}
/** A remote community as seen from `instance` (ids are per instance). */
export function resolvedCommunityKey(instance: string, dedup: string): string {
  return `resolved:${instance.toLowerCase()}:${dedup.toLowerCase()}`;
}
const epochKey = (accountId: string) => `epoch:${acct(accountId)}`;

// --- Generic SWR -------------------------------------------------------------

export interface ExtrasPeek<T> {
  value: T;
  /** No refetch needed yet. */
  fresh: boolean;
}

interface Spec<T> {
  key: string;
  /** Account the entry belongs to (epoch-checked), if account-scoped. */
  accountId?: string;
  freshMs: number | ((value: T) => number);
  maxAgeMs?: number;
}

const inflight = new Map<string, Promise<unknown>>();
/** Bumped by invalidation so a fetch started before it can't write back. */
const generation = new Map<string, number>();

function epochOf(accountId: string, now: number): number {
  const hit = COMMUNITY_EXTRAS_CACHE.read<number>(
    epochKey(accountId),
    now,
    Number.MAX_SAFE_INTEGER,
  );
  return typeof hit?.value === "number" ? hit.value : 0;
}

/** Synchronous cache read (undefined when missing, too old or invalidated). */
export function peekExtras<T>(
  spec: Spec<T>,
  now: number = Date.now(),
): ExtrasPeek<T> | undefined {
  const hit = COMMUNITY_EXTRAS_CACHE.read<T>(
    spec.key,
    now,
    Number.MAX_SAFE_INTEGER,
  );
  if (!hit || hit.value === undefined || hit.value === null) return undefined;
  if (hit.ageMs > (spec.maxAgeMs ?? EXTRAS_MAX_AGE_MS)) return undefined;
  if (spec.accountId && now - hit.ageMs < epochOf(spec.accountId, now))
    return undefined;
  const freshMs =
    typeof spec.freshMs === "function" ? spec.freshMs(hit.value) : spec.freshMs;
  return { value: hit.value, fresh: hit.ageMs <= freshMs };
}

function fetchInto<T>(spec: Spec<T>, fetch: () => Promise<T>): Promise<T> {
  const running = inflight.get(spec.key) as Promise<T> | undefined;
  if (running) return running;
  const gen = generation.get(spec.key) ?? 0;
  const p = fetch()
    .then((value) => {
      if ((generation.get(spec.key) ?? 0) === gen)
        COMMUNITY_EXTRAS_CACHE.write(spec.key, value, Date.now());
      return value;
    })
    .finally(() => {
      if (inflight.get(spec.key) === p) inflight.delete(spec.key);
    });
  inflight.set(spec.key, p);
  return p;
}

/**
 * Load through the cache. Fresh → cached; stale → cached now + background
 * refetch (`onRefresh` gets the new value); miss → network (a stale value is
 * returned instead if the network fails).
 */
export async function loadExtras<T>(
  spec: Spec<T>,
  fetch: () => Promise<T>,
  opts: { onRefresh?: (value: T) => void; force?: boolean } = {},
): Promise<T> {
  const hit = peekExtras(spec);
  if (hit && !opts.force) {
    if (!hit.fresh) {
      // Behind a cached value: the request budget's background tier.
      fetchInto(spec, () => runAtPriority("background", fetch)).then(
        (v) => opts.onRefresh?.(v),
        () => {},
      );
    }
    return hit.value;
  }
  try {
    return await fetchInto(spec, fetch);
  } catch (e) {
    if (hit) return hit.value;
    throw e;
  }
}

/** Forget one entry (and orphan any fetch already in flight for it). */
export function invalidateExtras(key: string): void {
  generation.set(key, (generation.get(key) ?? 0) + 1);
  inflight.delete(key);
  COMMUNITY_EXTRAS_CACHE.remove(key);
}

/**
 * Drop every account-scoped entry (flairs, requirements, multireddits) for `accountId` —
 * call on sign-out / account removal. O(1): entries written before now read
 * as misses.
 */
export function invalidateCommunityExtrasForAccount(
  accountId: string,
  now: number = Date.now(),
): void {
  COMMUNITY_EXTRAS_CACHE.write(epochKey(accountId), now + 1, now);
  // Orphan this account's in-flight fetches so they can't write back.
  const mine = [
    `flairs:${acct(accountId)}:`,
    `requirements:${acct(accountId)}:`,
  ];
  for (const key of [...inflight.keys()]) {
    if (mine.some((prefix) => key.startsWith(prefix))) invalidateExtras(key);
  }
  invalidateExtras(multisKey(accountId));
}

// Swept with the feed/profile/inbox caches by contentCaches'
// invalidateAccountCaches (AccountManager calls it on logout/removal).
registerAccountCache({
  removeForAccount: (accountId: string) =>
    invalidateCommunityExtrasForAccount(accountId),
});

/** Test hook: forget in-flight/generation module state. */
export function __resetCommunityExtras(): void {
  inflight.clear();
  generation.clear();
}

// --- Typed helpers -----------------------------------------------------------

type Adapter = Pick<SourceAdapter, "account"> &
  Partial<
    Pick<
      SourceAdapter,
      | "getCommunityRules"
      | "getPostFlairs"
      | "getPostRequirements"
      | "getMultireddits"
    >
  >;

export function rulesSpec(communityId: string): Spec<CommunityRule[]> {
  return { key: rulesKey(communityId), freshMs: RULES_FRESH_MS };
}

/** Rules are public — keyed by community only. */
export function loadCommunityRules(
  adapter: Adapter,
  communityId: JanusId,
  opts?: { onRefresh?: (v: CommunityRule[]) => void; force?: boolean },
): Promise<CommunityRule[]> {
  if (!adapter.getCommunityRules) return Promise.resolve([]);
  return loadExtras(
    rulesSpec(communityId),
    () => adapter.getCommunityRules!(communityId),
    opts,
  );
}

export function peekCommunityRules(
  communityId: string,
): ExtrasPeek<CommunityRule[]> | undefined {
  return peekExtras(rulesSpec(communityId));
}

export function flairsSpec(
  accountId: string,
  communityId: string,
): Spec<PostFlairChoice[]> {
  return {
    key: flairsKey(accountId, communityId),
    accountId,
    freshMs: (v) => (v.length ? FLAIRS_FRESH_MS : EMPTY_FLAIRS_FRESH_MS),
  };
}

export function peekPostFlairs(
  adapter: Adapter,
  communityId: string,
): ExtrasPeek<PostFlairChoice[]> | undefined {
  return peekExtras(flairsSpec(adapter.account.id, communityId));
}

export function loadPostFlairs(
  adapter: Adapter,
  communityId: JanusId,
  opts?: { onRefresh?: (v: PostFlairChoice[]) => void },
): Promise<PostFlairChoice[]> {
  if (!adapter.getPostFlairs) return Promise.resolve([]);
  return loadExtras(
    flairsSpec(adapter.account.id, communityId),
    () => adapter.getPostFlairs!(communityId),
    opts,
  );
}

export function requirementsSpec(
  accountId: string,
  communityId: string,
): Spec<PostRequirements | null> {
  return {
    key: requirementsKey(accountId, communityId),
    accountId,
    freshMs: REQUIREMENTS_FRESH_MS,
  };
}

export function peekPostRequirements(
  adapter: Adapter,
  communityId: string,
): PostRequirements | undefined {
  const hit = peekExtras(requirementsSpec(adapter.account.id, communityId));
  return hit?.value ?? undefined;
}

/** Null when the source asks nothing of a post, or didn't say. */
export function loadPostRequirements(
  adapter: Adapter,
  communityId: JanusId,
  opts?: { onRefresh?: (v: PostRequirements | null) => void },
): Promise<PostRequirements | null> {
  if (!adapter.getPostRequirements) return Promise.resolve(null);
  return loadExtras(
    requirementsSpec(adapter.account.id, communityId),
    () => adapter.getPostRequirements!(communityId),
    opts,
  );
}

export function multisSpec(accountId: string): Spec<Multireddit[]> {
  return {
    key: multisKey(accountId),
    accountId,
    freshMs: MULTIS_FRESH_MS,
    maxAgeMs: MULTIS_MAX_AGE_MS,
  };
}

export function loadMultireddits(
  adapter: Adapter,
  opts?: { onRefresh?: (v: Multireddit[]) => void; force?: boolean },
): Promise<Multireddit[]> {
  if (!adapter.getMultireddits) return Promise.resolve([]);
  // Nothing account-scoped to cache for a guest: pass straight through.
  if (adapter.account.isGuest) return adapter.getMultireddits();
  return loadExtras(
    multisSpec(adapter.account.id),
    () => adapter.getMultireddits!(),
    opts,
  );
}

/** After a create/delete/add/remove: the next load refetches. */
export function invalidateMultireddits(
  adapter: Pick<Adapter, "account">,
): void {
  invalidateExtras(multisKey(adapter.account.id));
}

/** Remote community resolution for the composer (per writing instance). */
export function resolvedCommunitySpec(
  instance: string,
  dedup: string,
): Spec<Community> {
  return {
    key: resolvedCommunityKey(instance, dedup),
    freshMs: RESOLVED_FRESH_MS,
  };
}
