import { useEffect, useMemo, useState } from "react";
import {
  probeLemmyInstance,
  type InstanceProbe,
} from "../../../app/AccountManager";
import { createSwrCache } from "../../../app/swrCache";

/**
 * Live monthly-active-user counts for the instance picker's rows, from each
 * instance's NodeInfo (~400 bytes; see probeLemmyInstance), cached on disk
 * for 24 h. Only the hosts passed in are fetched — the rows on screen — and
 * each host at most once per session. A host with no live number yet maps to
 * undefined, so rows fall back to the bundled snapshot.
 */
const cache = createSwrCache("janus.instanceStats.v1");
const TTL_MS = 24 * 60 * 60 * 1000;
const inFlight = new Map<string, Promise<number | undefined>>();

type Probe = (host: string) => Promise<InstanceProbe>;

export function fetchInstanceMau(
  host: string,
  probe: Probe = (h) => probeLemmyInstance(h),
  now = Date.now(),
): Promise<number | undefined> {
  const hit = cache.read<number>(host, now, TTL_MS);
  if (hit?.fresh) return Promise.resolve(hit.value);
  let p = inFlight.get(host);
  if (!p) {
    p = probe(host)
      .then((r) => {
        const mau = r.ok ? r.stats.mau : undefined;
        if (mau !== undefined) cache.write(host, mau, Date.now());
        return mau ?? hit?.value;
      })
      .catch(() => hit?.value)
      .finally(() => inFlight.delete(host));
    inFlight.set(host, p);
  }
  return p;
}

/** Cached-only read (no network) — for seeding a row synchronously. */
export function cachedInstanceMau(host: string): number | undefined {
  return cache.read<number>(host, Date.now(), Number.POSITIVE_INFINITY)?.value;
}

export function useInstanceStats(
  hosts: readonly string[],
  opts: { enabled?: boolean; probe?: Probe } = {},
): Record<string, number | undefined> {
  const enabled = opts.enabled ?? true;
  const probe = opts.probe;
  const key = hosts.join(",");
  const [live, setLive] = useState<Record<string, number | undefined>>(() => {
    const seed: Record<string, number | undefined> = {};
    for (const h of hosts) seed[h] = cachedInstanceMau(h);
    return seed;
  });
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    for (const h of key ? key.split(",") : []) {
      void fetchInstanceMau(h, probe).then((mau) => {
        if (!alive || mau === undefined) return;
        setLive((cur) => (cur[h] === mau ? cur : { ...cur, [h]: mau }));
      });
    }
    return () => {
      alive = false;
    };
  }, [key, enabled, probe]);
  return useMemo(() => live, [live]);
}
