import { compactNumber, spokenQuantity } from "../../format";
import type { FeedScope } from "../../AdapterContext";
import type { FeedMode } from "../../feedSources";
import type { FeedGroup } from "../../../app/feedGroups";
import type { SourceAdapter } from "../../../core/adapter";
import type { Community, Multireddit } from "../../../core/model";
import type { SortOption, TimeWindow } from "../../../core/capabilities";
import { TIME_WINDOW_LABELS } from "../../../core/capabilities";
import { MODE_LABELS, SHORT_WINDOW_LABELS } from "./constants";

export interface FeedLabelsInput {
  community: Community | null;
  /** Non-null whenever `community` is. */
  communityAdapter: SourceAdapter | null;
  multi: Multireddit | null;
  group: FeedGroup | null;
  effectiveMode: FeedMode;
  mixed: boolean;
  multiOrigin: boolean;
  activePool: SourceAdapter[];
  feedScope: FeedScope;
  /** The guest starter home, when the feed reads it (nothing selected). */
  starterHome?: FeedGroup | null;
}

export interface FeedLabels {
  /** The header title (and ⋯ sheet title / mute label). */
  targetLabel: string;
  /** Which sources the feed draws from (ErrorView's source label). */
  sourceLabel: string;
  /** The header's small second line. */
  headerSubtitle: string;
  /**
   * The subtitle as VoiceOver should read it: member counts spelled out
   * ("24 thousand members", not "24k members").
   */
  headerSubtitleSpoken: string;
}

/** Header title/subtitle and the error view's source label for a feed. */
export function deriveFeedLabels({
  community,
  communityAdapter,
  multi,
  group,
  effectiveMode,
  mixed,
  multiOrigin,
  activePool,
  feedScope,
  starterHome,
}: FeedLabelsInput): FeedLabels {
  // A remote Lemmy handle ("workreform@lemmy.world") is titled by its name;
  // the home instance moves to the subtitle so neither truncates.
  const atAt =
    community?.source === "lemmy" ? community.handle.indexOf("@") : -1;
  const communityHome =
    community && atAt > 0
      ? community.handle.slice(atAt + 1)
      : (community?.instance ?? "");
  const targetLabel = community
    ? atAt > 0
      ? community.handle.slice(0, atAt)
      : community.handle
    : multi
      ? multi.name
      : group
        ? group.name
        : MODE_LABELS[effectiveMode];
  // The starter home keeps the mode as its title ("Subscribed") and names
  // itself below: "Your communities · 12 communities".
  const starterLabel =
    !community && !multi && !group && starterHome
      ? `${starterHome.name} · ${starterHome.members.length} communities`
      : null;
  const sourceLabel = starterLabel
    ? starterLabel
    : community
      ? community.source === "reddit"
        ? "Reddit"
        : communityAdapter!.instance
      : multi
        ? `Multireddit · ${multi.communities.length} subs`
        : group
          ? `${group.members.length} communities`
          : mixed
            ? "Reddit + Lemmy"
            : multiOrigin
              ? `${activePool.length} Lemmy instances`
              : (activePool[0]?.instance ?? "Feed");
  // The header's small second line: which sources this feed draws from, or
  // for a community its network and size ("Reddit · 1.2M members").
  const memberCount =
    community && typeof community.subscriberCount === "number"
      ? community.subscriberCount
      : null;
  const members =
    memberCount !== null ? ` · ${compactNumber(memberCount)} members` : "";
  const headerSubtitle = starterLabel
    ? starterLabel
    : community
      ? community.source === "reddit"
        ? `Reddit${members}`
        : `${communityHome}${members}`
      : multi || group
        ? sourceLabel
        : mixed
          ? "Reddit + Lemmy"
          : activePool.length === 0
            ? feedScope === "reddit"
              ? "Reddit"
              : "Lemmy"
            : activePool[0].source === "reddit"
              ? "Reddit"
              : multiOrigin
                ? "Lemmy"
                : activePool[0].instance;
  const headerSubtitleSpoken =
    memberCount !== null && members && headerSubtitle.endsWith(members)
      ? headerSubtitle.slice(0, -members.length) +
        `, ${spokenQuantity(memberCount, "member")}`
      : headerSubtitle;
  return { targetLabel, sourceLabel, headerSubtitle, headerSubtitleSpoken };
}

/** The header sort chip's text ("Top · Week") and its spoken label. */
export function sortLabels(
  sortMeta: SortOption | undefined,
  sort: string,
  timeWindow?: TimeWindow,
): { label: string; a11yLabel: string } {
  const label = sortMeta
    ? timeWindow
      ? `${sortMeta.label} · ${SHORT_WINDOW_LABELS[timeWindow]}`
      : sortMeta.label
    : sort;
  const a11yLabel = `Sort: ${sortMeta?.label ?? sort}${
    timeWindow ? `, ${TIME_WINDOW_LABELS[timeWindow]}` : ""
  }`;
  return { label, a11yLabel };
}
