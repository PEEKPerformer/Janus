import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAdapters } from "./AdapterContext";
import { useCachedAsync } from "./hooks";
import {
  SUBSCRIPTIONS_CACHE,
  SUBSCRIPTIONS_TTL_MS,
  subscriptionsCacheKey,
} from "../app/contentCaches";
import {
  onSubscriptionChanged,
  type SubscriptionChange,
} from "../app/subscriptionEvents";
import { dedupeCommunities, mergeSubscriptionResults } from "./drawerData";
import { seedCommunityIcons } from "../app/communityIcons";
import { SWR_REVALIDATE_FLOOR_MS } from "../app/swrCache";
import type { Community } from "../core/model";
import type { SourceKind } from "../core/ids";

const EMPTY_FAILED: SubscriptionsState["failed"] = [];

// How long an optimistic follow/unfollow overrides the fetched list.
const OVERLAY_TTL_MS = 2 * 60 * 1000;

export interface SubscriptionsState {
  /** Merged, de-duplicated subscriptions across every signed-in account. */
  subscriptions: Community[];
  /** No list to show yet (cold cache, first fetch in flight). */
  loading: boolean;
  /** A background refetch is running over a painted list. */
  revalidating: boolean;
  /** Every account failed and nothing was cached. */
  error?: Error;
  /** Accounts whose last fetch failed (their cached rows were kept). */
  failed: { source: SourceKind; instance: string }[];
  /** Number of signed-in accounts (0 = guest). */
  signedInCount: number;
  reload: () => void;
  /** Optimistically apply a follow/unfollow to this list (no network). */
  patch: (change: SubscriptionChange) => void;
}

/**
 * The user's subscriptions across EVERY signed-in account (Reddit + each Lemmy
 * instance), shared by the drawer and the community picker.
 *
 *  - One disk cache: `SUBSCRIPTIONS_CACHE` keyed by `subscriptionsCacheKey`
 *    (the picker and drawer used to keep two drifting copies — D12).
 *  - A partial failure never wipes the cache: a failed account keeps its
 *    cached rows, and an all-failed fetch throws so the last good list stays
 *    (D1). `failed` lists the accounts to offer a retry for.
 *  - Follow/unfollow anywhere (subscriptionEvents) patches the list instantly
 *    and triggers a background refetch (D11).
 *  - `active` (e.g. the drawer is open): flipping it on refetches when the last
 *    fetch is older than the TTL, so a long-lived drawer doesn't go stale.
 *
 * `enabled: false` idles everything (no key, no fetch) until first needed;
 * `peek` then still reads the stored list, for a drawer drawn before anyone
 * has opened it.
 */
export function useSubscriptions({
  enabled = true,
  active = true,
  peek = false,
}: {
  enabled?: boolean;
  active?: boolean;
  peek?: boolean;
} = {}): SubscriptionsState {
  const { manager, accountVersion } = useAdapters();
  const signedIn = useMemo(
    () => manager.signedInAdapters(),
    // accountVersion changes when an account is added/removed.
    [manager, accountVersion],
  );
  const storedKey =
    signedIn.length > 0
      ? subscriptionsCacheKey(signedIn.map((a) => a.account.id))
      : null;
  const cacheKey = enabled ? storedKey : null;
  const peeking = peek && !enabled;
  const stored = useMemo(
    () =>
      peeking && storedKey
        ? SUBSCRIPTIONS_CACHE.read<Community[]>(
            storedKey,
            Date.now(),
            Number.MAX_SAFE_INTEGER,
          )?.value
        : undefined,
    [peeking, storedKey],
  );

  // Keyed by the account set it was fetched for: a fetch that resolves after
  // an account was added/removed must not name accounts that are gone (or
  // overwrite the new set's outcome).
  const [failed, setFailed] = useState<{
    key: string | null;
    list: SubscriptionsState["failed"];
  }>({ key: null, list: [] });
  const fetchedAt = useRef(0);

  const state = useCachedAsync<Community[]>(
    SUBSCRIPTIONS_CACHE,
    cacheKey,
    SUBSCRIPTIONS_TTL_MS,
    async () => {
      const key = cacheKey;
      fetchedAt.current = Date.now();
      const adapters = manager.signedInAdapters();
      // Promise.resolve().then(...) turns a synchronous throw into a rejection,
      // so one broken adapter can't escape allSettled.
      const settled = await Promise.allSettled(
        adapters.map((a) => Promise.resolve().then(() => a.getSubscriptions())),
      );
      const results = adapters.map((a, i) => {
        const r = settled[i];
        return {
          source: a.source,
          instance: a.instance,
          ok: r.status === "fulfilled",
          value: r.status === "fulfilled" ? r.value : undefined,
        };
      });
      setFailed({
        key,
        list: results
          .filter((r) => !r.ok)
          .map((r) => ({ source: r.source, instance: r.instance })),
      });
      const previous = cacheKey
        ? SUBSCRIPTIONS_CACHE.read<Community[]>(
            cacheKey,
            Date.now(),
            Number.MAX_SAFE_INTEGER,
          )?.value
        : undefined;
      const merged = mergeSubscriptionResults(results, previous).communities;
      seedCommunityIcons(merged);
      return merged;
    },
    [],
    // Every drawer/picker mount used to page the whole subscription list.
    { revalidateAfterMs: SWR_REVALIDATE_FLOOR_MS },
  );
  const { reload } = state;

  // Optimistic follow/unfollow overlay. Entries outlive a refetch for a short
  // while (Reddit's subscription listing can lag a just-made change), then
  // lapse so the server's list is the truth again. Keyed like `failed`: what
  // one account followed isn't followed by the next.
  const [overlay, setOverlay] = useState<{
    key: string | null;
    removed: ReadonlyMap<string, number>;
    added: ReadonlyMap<string, { c: Community; ts: number }>;
  }>({ key: null, removed: new Map(), added: new Map() });
  const currentKey = useRef(storedKey);
  currentKey.current = storedKey;

  const patch = useCallback((change: SubscriptionChange) => {
    const key = currentKey.current;
    setOverlay((prev) => {
      const mine = prev.key === key;
      const removed = new Map(mine ? prev.removed : undefined);
      const added = new Map(mine ? prev.added : undefined);
      const now = Date.now();
      if (change.subscribed) {
        removed.delete(change.communityId);
        if (change.community)
          added.set(change.communityId, { c: change.community, ts: now });
      } else {
        removed.set(change.communityId, now);
        added.delete(change.communityId);
      }
      return { key, removed, added };
    });
  }, []);

  useEffect(
    () =>
      onSubscriptionChanged((change) => {
        patch(change);
        reload();
      }),
    [patch, reload],
  );

  // Revalidate on (re)activation once the last fetch has gone stale.
  useEffect(() => {
    if (!active || !cacheKey || !fetchedAt.current) return;
    if (Date.now() - fetchedAt.current > SUBSCRIPTIONS_TTL_MS) reload();
  }, [active, cacheKey, reload]);

  const subscriptions = useMemo(() => {
    const base = (cacheKey ? state.data : stored) ?? [];
    if (overlay.key !== storedKey) return base;
    if (overlay.removed.size === 0 && overlay.added.size === 0) return base;
    const now = Date.now();
    const live = (ts: number) => now - ts < OVERLAY_TTL_MS;
    const extra = Array.from(overlay.added.values())
      .filter((a) => live(a.ts))
      .map((a) => a.c);
    return dedupeCommunities([...base, ...extra]).filter((c) => {
      const ts = overlay.removed.get(c.id);
      return ts === undefined || !live(ts);
    });
  }, [cacheKey, storedKey, state.data, stored, overlay]);

  return {
    subscriptions,
    loading: peeking
      ? !!storedKey && !stored
      : !!cacheKey && state.loading && !state.data,
    revalidating: state.revalidating,
    error: state.data ? undefined : state.error,
    failed: cacheKey && failed.key === cacheKey ? failed.list : EMPTY_FAILED,
    signedInCount: signedIn.length,
    reload,
    patch,
  };
}
