import { useMemo } from "react";
import { useFeed, type FeedState } from "../../hooks";
import { packedFeedPage } from "../../../app/offlinePack";
import { createAggregateFeed } from "../../unifiedFeed";
import { buildAggregateSpecs, type FeedMode } from "../../feedSources";
import { createGroupFeed, membersKey } from "../../groupFeed";
import type { FeedScope } from "../../AdapterContext";
import type { FeedGroup } from "../../../app/feedGroups";
import type { JanusSettings } from "../../../app/settingsStore";
import type { SourceAdapter } from "../../../core/adapter";
import type { Community, Multireddit, Post } from "../../../core/model";
import type { TimeWindow } from "../../../core/capabilities";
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
}: FeedDataInput): FeedState<Post> {
  // Feed-blend weights — only bites when the pool actually mixes Reddit + Lemmy.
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
        ? createGroupFeed(manager, group.members, { sort, timeWindow })
        : null,
    [groupKey, sort, timeWindow, accountVersion, manager],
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
  return useFeed<Post>(
    offline
      ? (page) => Promise.resolve(packedFeedPage(page, community?.id))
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
      community?.id,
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
  );
}
