import { useMemo } from "react";

import { UNIFIED_FEED_SORTS } from "../../unifiedFeed";
import {
  feedPoolFor,
  starterHomeFor,
  starterLemmyExtraFor,
} from "../../../app/firstRunFeed";
import type { FirstRunState } from "../../../app/firstRun";
import type { FeedMode } from "../../feedSources";
import type { FeedGroup } from "../../../app/feedGroups";
import type { SourceAdapter } from "../../../core/adapter";
import type { Community, Multireddit } from "../../../core/model";
import type { SortOption } from "../../../core/capabilities";
import type { FeedAdapterContext } from "./types";

export interface FeedSource {
  /** The community's OWN instance adapter (non-null whenever `community` is). */
  communityAdapter: SourceAdapter | null;
  /** What the current scope fans out over (when not community-scoped). */
  pool: SourceAdapter[];
  signedIn: SourceAdapter[];
  /** The account whose profile/saved the drawer opens. */
  ownAccount: SourceAdapter["account"] | undefined;
  effectiveMode: FeedMode;
  /** What the feed fans out over, Hacker News included when it's mixed in. */
  activePool: SourceAdapter[];
  /** Hacker News, when this feed has its front page mixed in. */
  hnInFeed: SourceAdapter | null;
  multiOrigin: boolean;
  mixed: boolean;
  /** Pool identity ("source:instance,…") — rebuilds the feed on change. */
  poolKey: string;
  feedSorts: readonly SortOption[];
  /** The one adapter the feed reads from, if exactly one (error copy). */
  singleAdapter: SourceAdapter | null;
  /**
   * A signed-out user's "Your communities" home (their onboarding picks),
   * shown when nothing is selected and the mode is Subscribed.
   */
  starterHome: FeedGroup | null;
  /** The group the feed actually reads: the selected one, else the starter. */
  feedGroup: FeedGroup | null;
  /**
   * Reddit signed in, Lemmy a guest: the starter's Lemmy picks, merged into
   * the root All feed's Subscribed mode next to the Reddit subscriptions.
   */
  starterExtra: FeedGroup | null;
}

/**
 * The adapter pool a feed selection reads from, and everything derived from
 * it. Derived only — no state, no effects. `pool` comes from `feedPoolFor`
 * (a signed-out Reddit leaves the merged All pool; the Reddit scope still
 * tries it) and is memoized on `[feedScope, adapters.reddit, lemmyAdapters]`
 * plus Reddit's guest flag, which decides membership.
 *
 * With nothing selected, Subscribed mode and no account anywhere, the feed
 * reads the starter home (`starterHomeFor`) and stays "Subscribed" rather
 * than falling back to All.
 */
export function useFeedSource(
  sel: {
    community: Community | null;
    multi: Multireddit | null;
    group: FeedGroup | null;
    mode: FeedMode;
  },
  {
    feedScope,
    adapters,
    lemmyAdapters,
    adapterForEntity,
    manager,
    groups,
    groupsLoaded,
  }: Pick<
    FeedAdapterContext,
    | "feedScope"
    | "adapters"
    | "lemmyAdapters"
    | "adapterForEntity"
    | "manager"
    | "groups"
    | "groupsLoaded"
  >,
  /** Onboarding's saved guest picks (the starter home's seed). */
  starterPicks: FirstRunState["choices"]["picks"],
  /** Settings: mix the Hacker News front page into the merged feed. */
  mixHackerNews = false,
): FeedSource {
  const { community, multi, group, mode } = sel;
  // A community pins the feed to its OWN instance's adapter — routed by origin,
  // so a hexbear community hits hexbear even while lemmy.ml is focused.
  const communityAdapter = community ? adapterForEntity(community) : null;

  // The adapter pool the current scope fans out over (when not community-scoped):
  // one Reddit + every Lemmy instance, or a single source.
  const redditIsGuest = adapters.reddit.account.isGuest;
  const pool: SourceAdapter[] = useMemo(
    () => feedPoolFor(feedScope, adapters.reddit, lemmyAdapters),
    [feedScope, adapters.reddit, lemmyAdapters, redditIsGuest],
  );

  const hasLemmy = pool.some((a) => a.source === "lemmy");
  const signedIn = pool.filter((a) => !a.account.isGuest);
  // The account whose profile/saved the drawer opens — prefer one in the active
  // pool, falling back to any signed-in identity.
  const signedInAnywhere = manager.signedInAdapters();
  const ownAccount = (signedIn[0] ?? signedInAnywhere[0])?.account;
  // A guest's onboarding picks as their home (only with nothing selected).
  // The Lemmy scope only asks about Lemmy accounts: a signed-in Reddit
  // doesn't give a Lemmy guest a Subscribed feed.
  const nothingSelected = !community && !multi && !group;
  const starterAny = nothingSelected
    ? starterHomeFor({
        mode,
        signedInAnywhere:
          feedScope === "lemmy"
            ? signedIn.length > 0
            : signedInAnywhere.length > 0,
        picks: starterPicks,
        groups,
        groupsLoaded,
      })
    : null;
  // The Lemmy scope reads only the starter's Lemmy members.
  const starterHome =
    starterAny && feedScope === "lemmy"
      ? lemmyMembersOnly(starterAny)
      : starterAny;
  const starterExtra =
    nothingSelected && !starterHome
      ? starterLemmyExtraFor({
          mode,
          scope: feedScope,
          redditSignedIn: !redditIsGuest,
          lemmySignedIn: lemmyAdapters.some((a) => !a.account.isGuest),
          picks: starterPicks,
          groups,
          groupsLoaded,
        })
      : null;
  const feedGroup = group ?? starterHome;
  // Subscribed needs an account (or a starter home); Local needs Lemmy. Fall
  // back to "All" so the feed is never inexplicably blank.
  const effectiveMode: FeedMode =
    mode === "subscribed" && signedIn.length === 0 && !starterHome
      ? "all"
      : mode === "local" && !hasLemmy
        ? "all"
        : mode;
  // Hacker News joins the merged home feed, never a feed picked by name, and
  // has no "Local" to offer.
  const hnInFeed =
    mixHackerNews &&
    nothingSelected &&
    feedScope === "all" &&
    effectiveMode !== "local"
      ? (adapters.hn ?? null)
      : null;
  const accountPool = effectiveMode === "subscribed" ? signedIn : pool;
  const activePool = hnInFeed ? [...accountPool, hnInFeed] : accountPool;
  const multiOrigin = activePool.length > 1 || !!starterExtra;
  const kinds = new Set(activePool.map((a) => a.source));
  if (starterExtra) kinds.add("lemmy");
  const mixed = kinds.size > 1;

  const feedSorts: readonly SortOption[] = community
    ? communityAdapter!.capabilities.sorts.feed
    : multi
      ? adapters.reddit.capabilities.sorts.feed
      : feedGroup || mixed || activePool.length === 0
        ? UNIFIED_FEED_SORTS
        : activePool[0].capabilities.sorts.feed;

  // Pool identity in the deps so the feed rebuilds when accounts/instances change.
  const poolKey = activePool.map((a) => `${a.source}:${a.instance}`).join(",");

  // Full-screen error copy: the lone adapter behind this feed, if any.
  const singleAdapter: SourceAdapter | null = community
    ? communityAdapter
    : multi
      ? adapters.reddit
      : !feedGroup && !starterExtra && activePool.length === 1
        ? activePool[0]
        : null;

  return {
    communityAdapter,
    pool,
    signedIn,
    ownAccount,
    effectiveMode,
    activePool,
    hnInFeed,
    multiOrigin,
    mixed,
    poolKey,
    feedSorts,
    singleAdapter,
    starterHome,
    feedGroup,
    starterExtra: effectiveMode === "subscribed" ? starterExtra : null,
  };
}

function lemmyMembersOnly(g: FeedGroup): FeedGroup | null {
  if (g.members.every((m) => m.source === "lemmy")) return g;
  const members = g.members.filter((m) => m.source === "lemmy");
  return members.length > 0 ? { ...g, members } : null;
}
