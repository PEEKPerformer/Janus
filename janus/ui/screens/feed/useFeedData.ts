import { useFeed, type FeedState } from "../../hooks";
import { packedFeedPage } from "../../../app/offlinePack";
import { createAggregateFeed } from "../../unifiedFeed";
import { buildAggregateSpecs, type FeedMode } from "../../feedSources";
import { createGroupFeed } from "../../groupFeed";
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
 * change (preserved quirk). Don't edit it.
 */
export function useFeedData({
  offline,
  community,
  communityAdapter,
  multi,
  group,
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
          : group
            ? createGroupFeed(manager, group.members, { sort, timeWindow })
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
      group?.id,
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
