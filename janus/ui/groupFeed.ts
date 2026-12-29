/**
 * Group feed — fans a cross-source {@link FeedGroup} out into the same N-way
 * aggregate feed everything else uses. Each member is resolved to a concrete
 * community on its OWN instance, then merged round-robin.
 *
 * Reddit communities resolve offline (the subreddit name IS the routing id),
 * and so do Hacker News sections.
 * Lemmy needs a real numeric id, so `https://instance/c/name` is looked up:
 * through an account of yours when one can read it (you can vote and reply from
 * the feed then), else on its own instance as a guest. The lookups are cached
 * (app/communityVia.ts). A member that fails (instance down, gone) is left out,
 * never fatal, and tried again when the feed next starts over.
 */
import { buildId, type JanusId } from "../core/ids";
import type { SourceAdapter } from "../core/adapter";
import { JanusError } from "../core/errors";
import type { AccountManager } from "../app/AccountManager";
import { communityIdOn, communityVia } from "../app/communityVia";
import type { CommunityAddress } from "../app/feedGroups";
import {
  createAggregateFeed,
  type AggregatePage,
  type FeedSourceSpec,
} from "./unifiedFeed";
import type { SourceFailure } from "./feedFailures";
import type { PageRequest } from "../core/pagination";
import type { TimeWindow } from "../core/capabilities";
import { hnId } from "../sources/hn/ids";

interface GroupOpts {
  sort?: string;
  timeWindow?: TimeWindow;
}

/**
 * How long a group waits for your accounts' instances to say whether they
 * carry a member: one that doesn't know it asks its home first, which can
 * take many seconds. The answer is kept for the next time.
 */
const VIA_MS = 4000;

function within<T>(ms: number, work: Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  return Promise.race([work.catch(() => null), late]).finally(() =>
    clearTimeout(timer),
  );
}

/** The account of yours to read `url` through: one that follows it first. */
async function throughAccount(
  manager: AccountManager,
  url: string,
): Promise<{ adapter: SourceAdapter; communityId: JanusId } | null> {
  const accounts = manager
    .signedInAdapters()
    .filter((a) => a.source === "lemmy");
  const found = await Promise.all(
    accounts.map((a) => within(VIA_MS, communityVia(a, url))),
  );
  let best: number | null = null;
  found.forEach((via, i) => {
    if (via?.id && (best === null || (via.followed && !found[best]!.followed)))
      best = i;
  });
  if (best === null) return null;
  return { adapter: accounts[best], communityId: found[best]!.id! };
}

const memberKeyOf = (m: CommunityAddress, instance: string) =>
  `lemmy:${instance}:${m.name.toLowerCase()}`;

async function resolveMember(
  manager: AccountManager,
  m: CommunityAddress,
  opts: GroupOpts,
): Promise<FeedSourceSpec> {
  if (m.source === "reddit") {
    const adapter = manager.reddit();
    const communityId = buildId({
      source: "reddit",
      instance: adapter.instance,
      kind: "community",
      nativeId: m.name,
    });
    return {
      key: `reddit:${m.name.toLowerCase()}`,
      adapter,
      query: { communityId, sort: opts.sort, timeWindow: opts.timeWindow },
    };
  }

  if (m.source === "hn") {
    const adapter = manager.hn();
    if (!adapter) throw new Error("Hacker News isn't set up");
    // A section has the one order, whatever the feed is sorted by.
    return {
      key: `hn:${m.name}`,
      adapter,
      query: { communityId: hnId("community", m.name) },
    };
  }

  const instance = (m.instance ?? manager.defaultLemmy).toLowerCase();
  const url = `https://${instance}/c/${m.name}`;
  const home = manager.adapterForEntity({ source: "lemmy", instance });
  const via = home.account.isGuest ? await throughAccount(manager, url) : null;
  const key = memberKeyOf(m, instance);
  return {
    // A cursor only means something to the instance that gave it, and the
    // feed's first page is kept on disk with its cursors.
    key: via ? `${key}@${via.adapter.instance}` : key,
    adapter: via?.adapter ?? home,
    query: {
      communityId: via?.communityId ?? (await communityIdOn(home, url)),
      sort: opts.sort,
      timeWindow: opts.timeWindow,
    },
  };
}

/**
 * The paged feed for a group. Members resolve once per returned fetcher, so
 * the caller must keep the fetcher across pages (useFeedData memoizes it on
 * the group's members/sort/window/accounts) — a fresh fetcher per render
 * re-resolves every Lemmy member on every load-more.
 *
 * `extra.base` merges ready-made specs in front of the members (a signed-in
 * Subscribed feed plus a guest's starter picks); `extra.weightFor` gives the
 * per-spec interleave weight (createAggregateFeed's `weights`).
 */
export function createGroupFeed(
  manager: AccountManager,
  members: CommunityAddress[],
  opts: GroupOpts,
  extra: {
    base?: FeedSourceSpec[];
    weightFor?: (spec: FeedSourceSpec) => number;
  } = {},
): (page: PageRequest) => Promise<AggregatePage> {
  const base = extra.base ?? [];
  let failed: { member: CommunityAddress; error: Error }[] = [];
  const resolveAll = async (): Promise<FeedSourceSpec[]> => {
    const settled = await Promise.allSettled(
      members.map((m) => resolveMember(manager, m, opts)),
    );
    failed = settled.flatMap((r, i) =>
      r.status === "rejected"
        ? [{ member: members[i], error: r.reason as Error }]
        : [],
    );
    return settled.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
  };
  let specsPromise: Promise<FeedSourceSpec[]> | null = null;
  return async function fetchPage(page: PageRequest): Promise<AggregatePage> {
    const first = page.cursor === undefined;
    if (!specsPromise || (first && failed.length > 0))
      specsPromise = resolveAll();
    const resolved = await specsPromise;
    const specs = [...base, ...resolved];
    if (specs.length === 0) {
      // Nobody could be looked up: that's a failure, not an empty feed.
      if (failed.length > 0) throw failed[0].error;
      return { items: [] };
    }
    const weightFor = extra.weightFor;
    const out = await createAggregateFeed(
      specs,
      weightFor ? specs.map((s) => weightFor(s)) : undefined,
    )(page);
    // Say who's missing when it may come back; a community that's gone for
    // good would have the feed complain about its instance forever.
    const unreachable = first
      ? failed.flatMap(({ member, error }): SourceFailure[] => {
          if (member.source !== "lemmy") return []; // nothing to look up
          if (!(error instanceof JanusError) || error.code !== "NETWORK")
            return [];
          const instance = (
            member.instance ?? manager.defaultLemmy
          ).toLowerCase();
          return [
            {
              key: memberKeyOf(member, instance),
              source: "lemmy",
              instance,
              guest: true,
              error,
            },
          ];
        })
      : [];
    if (unreachable.length > 0)
      out.partialFailures = [...(out.partialFailures ?? []), ...unreachable];
    return out;
  };
}

/** A stable signature of a group's members (feed rebuild key). */
export function membersKey(members: readonly CommunityAddress[]): string {
  return members
    .map(
      (m) =>
        `${m.source}:${(m.instance ?? "").toLowerCase()}:${m.name.toLowerCase()}`,
    )
    .join(",");
}
