import { useMemo } from "react";
import {
  useFeed,
  type FeedPageCacheOptions,
  type FeedState,
} from "../../hooks";
import {
  FEED_CACHE,
  FEED_FRESH_MS,
  FEED_REVALIDATE_MIN_MS,
  communityFeedCacheKey,
  feedCacheKey,
  feedReturnMs,
} from "../../../app/feedCache";
import {
  offlineFeedPage,
  resolveOfflineFeed,
  type OfflineFeed,
} from "../../../app/offlineFeed";
import { createAggregateFeed } from "../../unifiedFeed";
import { buildAggregateSpecs, type FeedMode } from "../../feedSources";
import { createGroupFeed, membersKey } from "../../groupFeed";
import type { FeedScope } from "../../AdapterContext";
import { communityKey } from "../../../core/ids";
import type { FeedGroup } from "../../../app/feedGroups";
import type { JanusSettings } from "../../../app/settingsStore";
import type { SourceAdapter } from "../../../core/adapter";
import type { Community, Multireddit, Post } from "../../../core/model";
import type { TimeWindow } from "../../../core/capabilities";
import type { Page, PageRequest } from "../../../core/pagination";
import { noteServerPosts } from "../../../app/viewerPosts";
import { useUnhidden } from "../../postState";
import type { FeedAdapterContext } from "./types";

export interface FeedDataInput {
  offline: boolean;
  community: Community | null;
  /** Non-null whenever `community` is. */
  communityAdapter: SourceAdapter | null;
  multi: Multireddit | null;
  group: FeedGroup | null;
  /** A guest's starter Lemmy picks merged into a signed-in Subscribed feed. */
  starterExtra?: FeedGroup | null;
  activePool: SourceAdapter[];
  /** Hacker News, when its front page is mixed into this feed. */
  hnInFeed?: SourceAdapter | null;
  effectiveMode: FeedMode;
  mixed: boolean;
  sort: string;
  timeWindow: TimeWindow | undefined;
  feedScope: FeedScope;
  accountVersion: number;
  poolKey: string;
  feedMix: JanusSettings["feedMix"];
  manager: FeedAdapterContext["manager"];
  reddit: SourceAdapter;
  /**
   * Page-1 cache swap gate: may a fresh page replace the cached one right
   * now (the reader isn't engaged)? Omitted = always.
   */
  canSwap?: () => boolean;
  /** Do the reader's filters let this post through ("N new posts" counts)? */
  wouldShow?: (p: Post) => boolean;
  /** Posts that share a card share this key (counted as one there). */
  cardKeyOf?: (p: Post) => string;
}

export interface FeedData extends FeedState<Post> {
  /** This feed's page-1 disk-cache key (null offline: nothing is written). */
  cacheKey: string | null;
  /**
   * Offline only: where the list came from — the Plane-mode pack, the page-1
   * cache ("recent browsing"), or nothing — and how old it is. Null online.
   */
  offlineFrom: OfflineFeed | null;
}

/**
 * The paged feed for the current selection. Offline = the pack IS the feed:
 * same cards, same gallery mode, same repost collapse — just paged from disk.
 *
 * The deps array is the contract: `reddit` and `manager` are deliberately
 * absent (useFeed's fetchRef keeps the fetcher closure fresh), and a
 * Community screen still refetches when `feedScope`/`poolKey`/`effectiveMode`
 * change (preserved quirk). A group is keyed by its MEMBERS, not just its
 * id — an edited starter group keeps id "starter" but must refetch.
 *
 * The group fetcher is memoized: it resolves its Lemmy members once and must
 * survive re-renders, or every load-more would re-resolve every member.
 */
export function useFeedData({
  offline,
  community,
  communityAdapter,
  multi,
  group,
  starterExtra = null,
  activePool,
  hnInFeed = null,
  effectiveMode,
  mixed,
  sort,
  timeWindow,
  feedScope,
  accountVersion,
  poolKey,
  feedMix,
  manager,
  reddit,
  canSwap,
  wouldShow,
  cardKeyOf,
}: FeedDataInput): FeedData {
  // Feed-blend weights — only bites when the pool actually mixes networks.
  const mixWeight = (source: SourceAdapter["source"]): number => {
    if (feedMix === "reddit") return source === "reddit" ? 3 : 1;
    if (feedMix === "lemmy") return source === "lemmy" ? 3 : 1;
    return 1;
  };
  const groupKey = group ? `${group.id}|${membersKey(group.members)}` : "";
  const extraKey = starterExtra ? membersKey(starterExtra.members) : "";
  // One fetcher per (members, sort, window, accounts): resolution is cached
  // inside it. Only the inputs in the key matter; the rest are read fresh.
  const groupFetch = useMemo(
    () =>
      group
        ? createGroupFeed(
            manager,
            group.members,
            { sort, timeWindow },
            // Only a guest's starter home has any: it stands in for a
            // Subscribed feed, which would carry Hacker News too.
            {
              base: buildAggregateSpecs(
                hnInFeed ? [hnInFeed] : [],
                effectiveMode,
                { sort, timeWindow },
              ),
            },
          )
        : null,
    [groupKey, sort, timeWindow, accountVersion, manager, !!hnInFeed],
  );
  const extraFetch = useMemo(() => {
    if (!starterExtra) return null;
    const base = buildAggregateSpecs(activePool, effectiveMode, {
      sort,
      timeWindow,
    });
    return createGroupFeed(
      manager,
      starterExtra.members,
      { sort, timeWindow },
      {
        base,
        weightFor:
          feedMix !== "balanced"
            ? (spec) => mixWeight(spec.adapter.source)
            : undefined,
      },
    );
  }, [
    extraKey,
    poolKey,
    effectiveMode,
    sort,
    timeWindow,
    accountVersion,
    feedMix,
    manager,
  ]);
  // Page 1 on disk, keyed by everything the deps below select on PLUS who's
  // signed in (votes/subscriptions are per account). A community feed uses a
  // canonical key (its posts don't depend on scope/pool), which the Plane-mode
  // packer seeds too.
  const accountIds = manager.signedInAdapters().map((a) => a.account.id);
  const feedKey = community
    ? communityFeedCacheKey({
        accountIds,
        communityId: community.id,
        sort,
        timeWindow,
      })
    : feedCacheKey({
        accountIds,
        scope: feedScope,
        mode: effectiveMode,
        poolKey,
        communityId: undefined,
        multiId: multi?.id,
        groupKey,
        extraKey,
        sort,
        timeWindow,
        feedMix,
      });
  // Offline nothing is written; the pack wins where it has the feed, else the
  // cached page 1 at any age ("recent browsing") — see offlineFeed.ts.
  const cacheKey = offline ? null : feedKey;
  const offlineFrom = useMemo(
    () =>
      offline
        ? resolveOfflineFeed({
            kind: community
              ? "community"
              : multi || group || starterExtra
                ? "other"
                : "home",
            communityId: community?.id,
            cacheKey: feedKey,
            now: Date.now(),
          })
        : null,
    [offline, feedKey],
  );
  const feed = usePostFeed(
    !offline,
    offline
      ? (page) =>
          Promise.resolve(
            offlineFeedPage(
              offlineFrom ?? { source: "pack" },
              page,
              community?.id,
            ),
          )
      : community
        ? (page) =>
            communityAdapter!.getFeed(
              { communityId: community.id, sort, timeWindow },
              page,
            )
        : multi
          ? (page) =>
              reddit.getFeed({ multiId: multi.id, sort, timeWindow }, page)
          : groupFetch
            ? groupFetch
            : extraFetch
              ? extraFetch
              : (() => {
                  const specs = buildAggregateSpecs(activePool, effectiveMode, {
                    sort,
                    timeWindow,
                  });
                  const weights =
                    mixed && feedMix !== "balanced"
                      ? specs.map((s) => mixWeight(s.adapter.source))
                      : undefined;
                  return createAggregateFeed(specs, weights);
                })(),
    [
      feedScope,
      effectiveMode,
      sort,
      timeWindow,
      accountVersion,
      // Not the bare id: a typed "r/askreddit" turning out to be r/AskReddit
      // is the feed already on screen.
      community && communityKey(community.id),
      multi?.id,
      groupKey,
      extraKey,
      poolKey,
      feedMix,
      offline,
    ],
    // Analytics label only — no community/multi names leave the device.
    offline
      ? "offline"
      : community
        ? "community"
        : multi
          ? "multi"
          : group
            ? "group"
            : "home",
    {
      cache: FEED_CACHE,
      key: cacheKey,
      freshMs: FEED_FRESH_MS,
      revalidateAfterMs: FEED_REVALIDATE_MIN_MS,
      catchUpAfterMs: feedReturnMs(),
      keyOf: postKey,
      wouldShow,
      rowKeyOf: cardKeyOf,
      canSwap,
    },
  );
  // Posts you hid from their menu are gone from every feed.
  const items = useUnhidden(feed.items);
  return { ...feed, items, cacheKey, offlineFrom };
}

/**
 * {@link useFeed}, telling the votes store what each page from a server said,
 * so one you changed on the website catches up. Not for pages off the disk
 * (`fromServer` false): a pack's votes are as old as the pack.
 */
function usePostFeed(
  fromServer: boolean,
  fetchPage: (page: PageRequest) => Promise<Page<Post>>,
  ...rest: [deps: unknown[], surface: string, cache: FeedPageCacheOptions<Post>]
): FeedState<Post> {
  return useFeed<Post>(
    async (req) => {
      const requestedAt = Date.now();
      const page = await fetchPage(req);
      if (fromServer) noteServerPosts(page.items, requestedAt);
      return page;
    },
    ...rest,
  );
}

const postKey = (p: Post) => p.id;
