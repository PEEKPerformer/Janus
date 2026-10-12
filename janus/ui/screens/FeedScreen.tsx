import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import * as Clipboard from "expo-clipboard";
import { FlashList } from "@shopify/flash-list";
import { Ionicons } from "@expo/vector-icons";
import { GestureDetector } from "react-native-gesture-handler";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";

import type { RootStackParamList } from "../types";
import { useAdapters } from "../AdapterContext";
import { useFeed, useHintSeen, useOffline } from "../hooks";
import { isOffline } from "../../app/offline";
import { aiLensStatus } from "../../app/aiLensService";
import { aiQueue } from "../../app/aiLensQueue";
import { cachedVerdict, type AiVerdict } from "../../app/aiLens";
import { getAiLensPolicy } from "../../app/aiLensPolicy";
import { getPangramState } from "../../app/pangramModel";
import { resolveCommentSort } from "../../app/commentSortResolve";
import { createAiPrefetcher, MIN_BODY_CHARS } from "../aiPrefetch";
import {
  clearApprovalReminder,
  maybeCheckApproval,
} from "../../app/aiLensReminder";
import { enqueueVote, drainOutbox, outboxCount } from "../../app/outbox";
import { packedFeedPage } from "../../app/offlinePack";
import { hasSeenHint, markHintSeen } from "../../app/hints";
import { resolveCommunityRef, usePushCommunity } from "../communityNav";
import { useTheme } from "../theme";
import { PostCard } from "../components/PostCard";
import { PostScreen } from "./PostScreen";
import { GalleryGrid } from "../components/GalleryGrid";
import {
  ErrorView,
  EmptyView,
  ListSkeleton,
  SkeletonFeed,
} from "../components/StateViews";
import { InboxButton } from "../components/InboxButton";
import { IconButton } from "../components/IconButton";
import { Banner } from "../components/Banner";
import { showToast } from "../components/Toast";
import { createAggregateFeed, UNIFIED_FEED_SORTS } from "../unifiedFeed";
import {
  AggregateFeedError,
  describeAllFailed,
  describePartialFailures,
  failureSignature,
  isGuestRedditBlock,
  rateLimitInfo,
} from "../feedFailures";
import {
  createPostsChannel,
  registerReelSession,
  unregisterReelSession,
} from "../reelSession";
import { useOfferGalleryMode } from "../useOfferGalleryMode";
import { emitSubscriptionChanged } from "../../app/subscriptionEvents";
import { buildAggregateSpecs, type FeedMode } from "../feedSources";
import { createGroupFeed } from "../groupFeed";
import type { FeedGroup } from "../../app/feedGroups";
import {
  recordCommunityVisit,
  type CommunityVisit,
} from "../../app/communityAffinity";
import {
  getCommunitySort,
  getCommunityView,
  peekCommunityView,
  preloadCommunityPrefs,
  setCommunitySort,
  setCommunityView,
} from "../../app/communityPrefs";
import { initSeenPosts, isSeen, markSeen } from "../../app/seenPosts";
import { initThreadVisits } from "../../app/threadVisits";
import {
  initReadLater,
  isReadLater,
  toggleReadLater,
  readLaterCount,
} from "../../app/readLater";
import {
  initThreadSeries,
  isFollowedSeries,
  followSeries,
  unfollowSeries,
  seriesForCommunity,
  titleMatchesSeries,
  looksLikeRecurringTitle,
  type FollowedSeries,
} from "../../app/threadSeries";
import { topFlairs, filterByFlair } from "../flairFilter";
import { bumpUsage } from "../../app/usageStats";
import { track } from "../../app/analytics";
import {
  collapseCrossposts,
  type FeedEntry,
} from "../../app/crosspostCollapse";
import {
  CommunityDrawer,
  DRAWER_EDGE_WIDTH,
  useDrawerMotion,
} from "../components/CommunityDrawer";
import { SwipeableVoteRow } from "../components/SwipeableVoteRow";
import { ActionSheet, type ActionItem } from "../components/ActionSheet";
import { sortIcon } from "../sortIcons";
import { Chip } from "../components/Chip";
import { Button } from "../components/Button";
import { ScreenHeader } from "../components/ScreenHeader";
import { compactNumber } from "../format";
import { applyVote } from "../swipeVote";
import type { SwipeConfig } from "../../app/settingsStore";
import { useSettings } from "../SettingsContext";
import { filterPosts, matchingMuteIds } from "../postFilters";
import type { JanusId } from "../../core/ids";
import { postShareUrl } from "../links";
import { promptReport } from "../reportFlow";
import { Vote } from "../../core/vote";
import {
  GatedContentError,
  JanusError,
  isConnectivityError,
} from "../../core/errors";
import type { SourceAdapter } from "../../core/adapter";
import type { Post, Community, Multireddit } from "../../core/model";
import type { TimeWindow, SortOption } from "../../core/capabilities";
import { TIME_WINDOWS, TIME_WINDOW_LABELS } from "../../core/capabilities";

interface VoteOverlay {
  userVote: Vote;
  score: number;
  saved: boolean;
}

function recordCommunity(c: Community): void {
  void recordCommunityVisit(
    {
      id: c.id,
      source: c.source,
      instance: c.instance,
      name: c.name,
      handle: c.handle,
      icon: c.icon,
    },
    Date.now(),
  );
}

/** A community's canonical web URL (Reddit /r/…; Lemmy's federation actor id). */
function communityShareUrl(c: Community): string {
  if (c.source === "reddit") return `https://www.reddit.com/r/${c.name}`;
  const apId = c.ext?.source === "lemmy" ? c.ext.apId : undefined;
  return apId ?? `https://${c.instance}/c/${c.name}`;
}

const MODE_LABELS: Record<FeedMode, string> = {
  subscribed: "Subscribed",
  all: "All",
  local: "Local",
};

/** Compact window names for the header's sort button ("Top · Week"). */
const SHORT_WINDOW_LABELS: Record<TimeWindow, string> = {
  hour: "Hour",
  day: "Today",
  week: "Week",
  month: "Month",
  year: "Year",
  all: "All time",
};

/** The root feed ("Feed") and a pushed community ("Community") share this screen. */
type Props = NativeStackScreenProps<RootStackParamList, "Feed" | "Community">;
type ViewMode = "list" | "gallery";
type Density = "compact" | "comfortable";
type Layout = "cards" | "compact" | "gallery";

export function FeedScreen({ navigation, route }: Props) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { settings, set } = useSettings();
  // iPad/wide: feed list on the left, the selected post in a detail pane.
  const splitView = width >= 720 && settings.splitView;
  const [detailPost, setDetailPost] = useState<Post | null>(null);
  const {
    manager,
    adapters,
    feedScope,
    accountVersion,
    lemmyAdapters,
    adapterForEntity,
    groups,
    requestLogin,
  } = useAdapters();

  // X2: the Community route is this screen pushed for one community — a back
  // chevron instead of the drawer, so swipe-back returns to where you were.
  const isCommunityRoute = route.name === "Community";
  const routeCommunity = isCommunityRoute
    ? (route.params as RootStackParamList["Community"]).community
    : null;
  const [community, setCommunity] = useState<Community | null>(routeCommunity);
  useEffect(() => {
    if (routeCommunity) recordCommunity(routeCommunity);
  }, []);
  const [multi, setMulti] = useState<Multireddit | null>(null);
  const [group, setGroup] = useState<FeedGroup | null>(null);
  const [mode, setMode] = useState<FeedMode>(settings.defaultFeed);
  const [drawerOpen, setDrawerOpen] = useState(false);
  // Title tap opens the drawer with its "Jump to community…" field focused;
  // the hamburger and the edge swipe open it without (D30).
  const [drawerFocusSearch, setDrawerFocusSearch] = useState(false);
  const onDrawerOpenChange = useCallback((next: boolean) => {
    setDrawerOpen(next);
    if (!next) setDrawerFocusSearch(false);
  }, []);
  const openDrawer = useCallback(() => {
    setDrawerFocusSearch(false);
    setDrawerOpen(true);
  }, []);
  const openDrawerSearch = useCallback(() => {
    setDrawerFocusSearch(true);
    setDrawerOpen(true);
  }, []);
  // The edge swipe lives on the feed content itself (not the drawer's sibling
  // strip, which swallowed taps and scrolls starting in it): this hook owns the
  // drawer's motion and hands us the edge pan to wrap the list with.
  const drawerMotion = useDrawerMotion(drawerOpen, onDrawerOpenChange);
  // Card density is the live `postLayout` setting; the feed toggle writes it.
  const density: Density =
    settings.postLayout === "comfortable" ? "comfortable" : "compact";
  // Optimistic swipe-vote/save state, keyed by post id.
  const [voteOverlay, setVoteOverlay] = useState<Record<string, VoteOverlay>>(
    {},
  );
  // Per-instance downvote permission (Hexbear disables them); default allow.
  const [downvotesByKey, setDownvotesByKey] = useState<Record<string, boolean>>(
    {},
  );

  // A community pins the feed to its OWN instance's adapter — routed by origin,
  // so a hexbear community hits hexbear even while lemmy.ml is focused.
  const communityAdapter = community ? adapterForEntity(community) : null;

  // The adapter pool the current scope fans out over (when not community-scoped):
  // one Reddit + every Lemmy instance, or a single source.
  const pool: SourceAdapter[] = useMemo(() => {
    if (feedScope === "reddit") return [adapters.reddit];
    if (feedScope === "lemmy") return lemmyAdapters;
    return [adapters.reddit, ...lemmyAdapters];
  }, [feedScope, adapters.reddit, lemmyAdapters]);

  const hasLemmy = pool.some((a) => a.source === "lemmy");
  const signedIn = pool.filter((a) => !a.account.isGuest);
  // The account whose profile/saved the drawer opens — prefer one in the active
  // pool, falling back to any signed-in identity.
  const ownAccount = (signedIn[0] ?? manager.signedInAdapters()[0])?.account;
  // Subscribed needs an account; Local needs Lemmy. Fall back to "All" so the
  // feed is never inexplicably blank.
  const effectiveMode: FeedMode =
    mode === "subscribed" && signedIn.length === 0
      ? "all"
      : mode === "local" && !hasLemmy
        ? "all"
        : mode;
  const activePool = effectiveMode === "subscribed" ? signedIn : pool;
  const multiOrigin = activePool.length > 1;
  const mixed =
    activePool.some((a) => a.source === "reddit") &&
    activePool.some((a) => a.source === "lemmy");

  const feedSorts: readonly SortOption[] = community
    ? communityAdapter!.capabilities.sorts.feed
    : multi
      ? adapters.reddit.capabilities.sorts.feed
      : group || mixed || activePool.length === 0
        ? UNIFIED_FEED_SORTS
        : activePool[0].capabilities.sorts.feed;
  // Honour the user's default sort when the current context supports it, else
  // fall back to the first available — so "default sort = Top" applies to both
  // sources without forking.
  // Read through a ref: changing the default sort in Settings applies to the
  // NEXT feed you open, it doesn't reset the one you're reading (S5).
  const defaultSortRef = useRef(settings.defaultPostSort);
  defaultSortRef.current = settings.defaultPostSort;
  const resolveSort = (opts: readonly SortOption[]): string =>
    opts.find((s) => s.id === defaultSortRef.current)?.id ??
    opts[0]?.id ??
    "hot";
  const [sortChoice, setSort] = useState<string>(() => resolveSort(feedSorts));
  // Always a sort this context offers. The sort set can change with the
  // POOL's composition alone — in Subscribed with only Reddit signed in,
  // signing into Lemmy makes the pool mixed and the sorts unified — and a sort
  // that's no longer offered (Rising) must never be sent to Lemmy or shown as
  // a raw id, not even for the one render before the effect below syncs it.
  const sort = feedSorts.some((s) => s.id === sortChoice)
    ? sortChoice
    : resolveSort(feedSorts);

  // When the scope/mode/community changes, the available sorts change too. For a
  // community we honour its remembered sort (if enabled); otherwise snap back to
  // the user's default (or the first valid sort).
  useEffect(() => {
    let alive = true;
    if (community && settings.rememberCommunitySort) {
      void getCommunitySort(community.id, "post").then((saved) => {
        if (!alive) return;
        setSort(
          saved && feedSorts.some((s) => s.id === saved)
            ? saved
            : resolveSort(feedSorts),
        );
      });
    } else {
      setSort(resolveSort(feedSorts));
    }
    return () => {
      alive = false;
    };
  }, [
    feedScope,
    effectiveMode,
    community?.id,
    multi?.id,
    group?.id,
    settings.rememberCommunitySort,
  ]);
  // Persist the snap (see `sort` above) so the choice doesn't silently come
  // back if the pool changes back.
  const feedSortsKey = feedSorts.map((s) => s.id).join(",");
  useEffect(() => {
    setSort((cur) =>
      feedSorts.some((s) => s.id === cur) ? cur : resolveSort(feedSorts),
    );
  }, [feedSortsKey]);

  // List vs gallery (G10): a community's remembered view wins, else the global
  // `defaultFeedView`. Home keeps its own session choice, seeded from (and
  // following) the setting. Community choices persist via communityPrefs.
  const [homeView, setHomeView] = useState<ViewMode>(
    settings.defaultFeedView ?? "list",
  );
  useEffect(() => {
    setHomeView(settings.defaultFeedView ?? "list");
  }, [settings.defaultFeedView]);
  const [communityViews, setCommunityViews] = useState<
    Record<string, ViewMode>
  >({});
  // Re-render once the prefs cache is warm so the sync peek can answer.
  const [, setPrefsWarm] = useState(false);
  useEffect(() => {
    void preloadCommunityPrefs().then(() => setPrefsWarm(true));
  }, []);
  useEffect(() => {
    if (!community) return;
    let alive = true;
    const id = community.id;
    void getCommunityView(id).then((v) => {
      if (alive && v) setCommunityViews((m) => (m[id] ? m : { ...m, [id]: v }));
    });
    return () => {
      alive = false;
    };
  }, [community?.id]);
  const viewMode: ViewMode = community
    ? (communityViews[community.id] ??
      peekCommunityView(community.id) ??
      settings.defaultFeedView ??
      "list")
    : homeView;
  const applyView = useCallback(
    (next: ViewMode) => {
      if (community) {
        const id = community.id;
        setCommunityViews((m) => ({ ...m, [id]: next }));
        void setCommunityView(id, next);
      } else {
        setHomeView(next);
      }
    },
    [community?.id],
  );
  // One Layout choice in the ⋯ menu: Cards/Compact are the live `postLayout`
  // setting, Gallery is the view mode (remembered per community). G26: side
  // effects stay outside state updaters (StrictMode-safe).
  const layout: Layout =
    viewMode === "gallery"
      ? "gallery"
      : density === "compact"
        ? "compact"
        : "cards";
  const chooseLayout = (next: Layout) => {
    if (next === layout) return;
    if (next === "gallery") {
      applyView("gallery");
    } else {
      set({ postLayout: next === "compact" ? "compact" : "comfortable" });
      if (viewMode !== "list") applyView("list");
    }
    track("feed_layout", {
      layout: next === "gallery" ? "gallery" : "list",
      density: next === "gallery" ? undefined : next,
    });
  };
  const [sortSheetOpen, setSortSheetOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);

  // Persist a community sort choice so it sticks next time you open it.
  const chooseSort = (id: string) => {
    setSort(id);
    if (community && settings.rememberCommunitySort) {
      void setCommunitySort(community.id, "post", id);
    }
  };

  const sortMeta = feedSorts.find((s) => s.id === sort);
  // "Top"/"Controversial" compose with a window. We seed from the user's default
  // (Settings) but let them re-pick inline per view — Reddit sends it as ?t=,
  // Lemmy folds it into TopHour/TopWeek/… — both cover the same six buckets.
  const [topWindow, setTopWindow] = useState<TimeWindow>(
    settings.topTimeWindow,
  );
  const timeWindow: TimeWindow | undefined = sortMeta?.needsTimeWindow
    ? topWindow
    : undefined;
  const [windowPickerOpen, setWindowPickerOpen] = useState(false);
  // A windowed sort (Top/Controversial) picked in the sort sheet but not yet
  // applied: the feed reloads once, when its window is chosen — not first as
  // "Top · Today" and again after. Dismissing the window sheet keeps the old sort.
  const [pendingSort, setPendingSort] = useState<string | null>(null);
  const sortItems: ActionItem[] = feedSorts.map((s) => ({
    label: s.label,
    icon: sortIcon(s.id),
    selected: s.id === sort,
    subtitle: s.needsTimeWindow ? "Choose a time window next" : undefined,
    onPress: () => {
      if (s.needsTimeWindow) {
        // Runs after the sheet has closed, so the window sheet can open (X5).
        setPendingSort(s.id);
        setWindowPickerOpen(true);
      } else chooseSort(s.id);
    },
  }));
  const windowSortId = pendingSort ?? sort;
  const windowSortLabel =
    feedSorts.find((s) => s.id === windowSortId)?.label ?? "Top";

  // Pool identity in the deps so the feed rebuilds when accounts/instances change.
  const poolKey = activePool.map((a) => `${a.source}:${a.instance}`).join(",");
  // Offline = the pack IS the feed: same cards, same gallery mode, same repost
  // collapse — just paged from disk. Flipping back online refetches live.
  const offline = useOffline();
  // Feed-blend weights — only bites when the pool actually mixes Reddit + Lemmy.
  const mixWeight = (source: SourceAdapter["source"]): number => {
    if (settings.feedMix === "reddit") return source === "reddit" ? 3 : 1;
    if (settings.feedMix === "lemmy") return source === "lemmy" ? 3 : 1;
    return 1;
  };
  const feed = useFeed<Post>(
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
              adapters.reddit.getFeed(
                { multiId: multi.id, sort, timeWindow },
                page,
              )
          : group
            ? createGroupFeed(manager, group.members, { sort, timeWindow })
            : (() => {
                const specs = buildAggregateSpecs(activePool, effectiveMode, {
                  sort,
                  timeWindow,
                });
                const weights =
                  mixed && settings.feedMix !== "balanced"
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
      settings.feedMix,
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
  const sourceLabel = community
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
  const members =
    community && typeof community.subscriberCount === "number"
      ? ` · ${compactNumber(community.subscriberCount)} members`
      : "";
  const headerSubtitle = community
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

  // Follow state for the currently-viewed community (optimistic).
  const [following, setFollowing] = useState(false);
  const followBusy = useRef(false);
  useEffect(() => {
    setFollowing(community?.subscription === "subscribed");
  }, [community?.id, community?.subscription]);
  const canFollow = !!community && !communityAdapter!.account.isGuest;
  const toggleFollow = async () => {
    if (!community || followBusy.current) return;
    followBusy.current = true;
    const next = !following;
    setFollowing(next);
    track("subscribe", { source: community.source, on: next });
    try {
      await communityAdapter!.setSubscription(community.id, next);
      // D11: the drawer/picker patch their subscription lists from this.
      emitSubscriptionChanged({
        communityId: community.id,
        subscribed: next,
        community,
      });
      showToast({
        message: next
          ? `Following ${community.handle}`
          : `Unfollowed ${community.handle}`,
        icon: next ? "checkmark-circle" : undefined,
        tone: next ? "success" : "default",
      });
    } catch {
      setFollowing(!next);
      showToast({
        message: `Couldn't ${next ? "follow" : "unfollow"} ${community.handle}`,
        tone: "danger",
      });
    } finally {
      followBusy.current = false;
    }
  };

  // Probe each pooled adapter once for whether downvotes are enabled there.
  useEffect(() => {
    let cancelled = false;
    for (const a of activePool) {
      const key = `${a.source}:${a.instance}`;
      if (key in downvotesByKey) continue;
      if (a.getDownvotesEnabled) {
        a.getDownvotesEnabled()
          .then((v) => {
            if (!cancelled) setDownvotesByKey((d) => ({ ...d, [key]: v }));
          })
          .catch(() => {});
      } else {
        setDownvotesByKey((d) => ({ ...d, [key]: true }));
      }
    }
    return () => {
      cancelled = true;
    };
  }, [poolKey]);

  // Load the on-device "seen" set once, so hide-seen can filter synchronously,
  // and thread visits so cards can badge "+N new comments" synchronously too.
  const [seenReady, setSeenReady] = useState(false);
  useEffect(() => {
    void initSeenPosts().then(() => setSeenReady(true));
    void initThreadVisits();
    void initReadLater();
    void initThreadSeries().then(() => setSeriesVersion((v) => v + 1));
  }, []);

  // Flair browsing — chips appear on community feeds whose posts carry flair
  // (data-driven: Lemmy has none, so the row never shows there).
  const [activeFlair, setActiveFlair] = useState<string | null>(null);
  useEffect(() => setActiveFlair(null), [community?.id]);
  const flairChips = useMemo(
    () => (community ? topFlairs(feed.items) : []),
    [community?.id, feed.items],
  );

  // Followed thread series (megathread subs): the quick strip to today's
  // edition, shown when this community has followed series.
  const [seriesVersion, setSeriesVersion] = useState(0);
  const [openingSeries, setOpeningSeries] = useState<string | null>(null);
  const followedHere = useMemo(
    () => (community ? seriesForCommunity(community.id) : []),
    [community?.id, seriesVersion],
  );
  const openSeries = async (s: FollowedSeries) => {
    if (openingSeries) return;
    // Newest matching edition already in the loaded feed?
    const loaded = feed.items
      .filter((p) => titleMatchesSeries(p.title, s.seriesKey))
      .sort((a, b) => b.createdAt - a.createdAt)[0];
    if (loaded) {
      markSeen(loaded.id);
      openPost(loaded);
      return;
    }
    // Fall back to an in-community search, newest first — works on both
    // networks via the community's own adapter.
    setOpeningSeries(s.id);
    try {
      const adapter = communityAdapter ?? adapterForEntity(community!);
      const page = await adapter.search(s.label, "posts", {
        sort: adapter.source === "reddit" ? "new" : "New",
        communityId: community!.id,
      });
      const hit = (page.items as Post[])
        .filter((p) => "title" in p && titleMatchesSeries(p.title, s.seriesKey))
        .sort((a, b) => b.createdAt - a.createdAt)[0];
      if (hit) {
        markSeen(hit.id);
        openPost(hit);
      } else {
        Alert.alert(
          "Not found",
          "Couldn't find a recent edition of this series.",
        );
      }
    } catch {
      Alert.alert("Couldn't search", "Try again in a moment.");
    } finally {
      setOpeningSeries(null);
    }
  };

  // Apply the user's client-side filters (muted communities/users, keywords,
  // hide-NSFW, hide-seen) to the merged pool — one filter, both sources. Seen
  // posts are filtered only at (re)build time so a post you open doesn't vanish
  // mid-scroll; it's gone on the next refresh/load-more.
  const visibleItems = useMemo(() => {
    let filtered = filterPosts(feed.items, {
      filters: settings.filters,
      hideNsfw: settings.hideNsfw,
    });
    // Flair browsing: scope a community feed to one flair.
    if (community && activeFlair) {
      filtered = filterByFlair(filtered, activeFlair);
    }
    return settings.hideSeenPosts && seenReady
      ? filtered.filter((p) => !isSeen(p.id))
      : filtered;
  }, [
    feed.items,
    settings.filters,
    settings.hideNsfw,
    settings.hideSeenPosts,
    seenReady,
    community?.id,
    activeFlair,
  ]);

  // Fold same-content posts across communities/networks into one lead + its
  // companion discussions (the cross-network repost collapse).
  const feedEntries: FeedEntry[] = useMemo(
    () =>
      settings.collapseCrossNetwork
        ? collapseCrossposts(visibleItems)
        : visibleItems.map((post) => ({ post, companions: [] })),
    [visibleItems, settings.collapseCrossNetwork],
  );

  // AI Lens in the feed: judged posts wear a chip BEFORE you tap, and in
  // "ahead" mode each page is prefetched — post bodies plus the top comments
  // of the most-commented threads — so verdicts greet you from cache. All of
  // it rides the global inference queue at lowest priority; leaving the feed
  // sheds whatever hasn't run.
  const aiLensOn = aiLensStatus() === "ready";
  const aiPolicy = getAiLensPolicy();
  const aiAuto = aiPolicy.auto;
  const aiSha = getPangramState().sha;
  const [aiFeedTick, setAiFeedTick] = useState(0);
  // Identity token tagging this screen's prefetch jobs in the shared queue.
  const [aiPrefetchOwner] = useState(() => ({}));
  useEffect(() => {
    if (!aiLensOn) return undefined;
    return aiQueue.subscribe(() => setAiFeedTick((v) => v + 1));
  }, [aiLensOn]);
  const aiFeedVerdicts = useMemo(() => {
    const map = new Map<string, AiVerdict>();
    if (!aiLensOn) return map;
    void aiFeedTick;
    for (const e of feedEntries) {
      const text = e.post.body?.text?.trim();
      if (!text) continue;
      const hit = cachedVerdict(text, aiSha);
      if (hit) map.set(e.post.id, hit);
    }
    return map;
  }, [aiLensOn, aiFeedTick, feedEntries, aiSha]);
  const aiPrefetcher = useMemo(
    () =>
      createAiPrefetcher({
        adapterForEntity,
        resolveSort: (adapter, communityId) =>
          resolveCommentSort({
            sorts: adapter.capabilities.sorts.comment,
            preferred: settings.defaultCommentSort,
            communityId,
            rememberCommunitySort: settings.rememberCommunitySort,
          }),
        queue: aiQueue,
        owner: aiPrefetchOwner,
        isOffline: () => isOffline(),
        modelSha: aiSha,
      }),
    [
      adapterForEntity,
      settings.defaultCommentSort,
      settings.rememberCommunitySort,
      aiSha,
      aiPrefetchOwner,
    ],
  );
  useEffect(() => {
    if (!aiLensOn || aiAuto !== "ahead" || offline) return;
    void aiPrefetcher(feedEntries.map((e) => e.post));
  }, [aiLensOn, aiAuto, offline, feedEntries, aiPrefetcher]);
  // Shed only THIS screen's backlog: a pushed Community screen popping must
  // leave the root feed's queued prefetch alone.
  useEffect(
    () => () => aiQueue.shedPrefetch(aiPrefetchOwner),
    [aiPrefetchOwner],
  );

  const effectivePost = (p: Post): Post => {
    const o = voteOverlay[p.id];
    return o
      ? { ...p, userVote: o.userVote, score: o.score, saved: o.saved }
      : p;
  };

  const allowDownvote = (p: Post) =>
    downvotesByKey[`${p.source}:${p.instance}`] ?? true;

  // Plane mode: flush the outbox on reconnect.
  const wasOffline = useRef(false);
  useEffect(() => {
    if (wasOffline.current && !offline) void drainOutbox(adapterForEntity);
    wasOffline.current = offline;
  }, [offline, adapterForEntity]);
  // Safety net for queued actions that never saw an offline->online flip
  // (a vote queued on a transient failure in a garage): drain on mount and
  // whenever the feed regains focus while connected.
  useEffect(() => {
    const tryDrain = () => {
      if (!isOffline() && outboxCount() > 0) void drainOutbox(adapterForEntity);
    };
    tryDrain();
    return navigation.addListener("focus", tryDrain);
  }, [navigation, adapterForEntity]);

  const swipeVotePost = (post: Post, target: Vote) => {
    const cur = voteOverlay[post.id] ?? {
      userVote: post.userVote,
      score: post.score,
      saved: post.saved,
    };
    const voted = applyVote(
      { userVote: cur.userVote, score: cur.score },
      target,
    );
    setVoteOverlay((o) => ({
      ...o,
      [post.id]: { ...voted, saved: cur.saved },
    }));
    if (voted.userVote !== 0 && voted.userVote !== cur.userVote)
      track("vote", {
        source: post.source,
        target: "post",
        dir: voted.userVote,
      });
    // Offline: keep the optimistic state and queue the vote for landing.
    if (isOffline()) {
      enqueueVote(post.id, voted.userVote);
      return;
    }
    adapterForEntity(post)
      .vote(post.id, voted.userVote)
      .then((res) =>
        setVoteOverlay((o) => ({
          ...o,
          [post.id]: {
            userVote: res.userVote,
            score: res.score,
            saved: o[post.id]?.saved ?? post.saved,
          },
        })),
      )
      .catch((e) => {
        // Transient connectivity: keep the optimistic state, queue it.
        if (isConnectivityError(e)) {
          enqueueVote(post.id, voted.userVote);
          return;
        }
        setVoteOverlay((o) => {
          const next = { ...o };
          delete next[post.id];
          return next;
        });
      });
  };

  const swipeSavePost = (post: Post) => {
    const cur = voteOverlay[post.id];
    const wasSaved = cur?.saved ?? post.saved;
    const nextSaved = !wasSaved;
    setVoteOverlay((o) => ({
      ...o,
      [post.id]: {
        userVote: o[post.id]?.userVote ?? post.userVote,
        score: o[post.id]?.score ?? post.score,
        saved: nextSaved,
      },
    }));
    adapterForEntity(post)
      .save(post.id, nextSaved)
      .catch(() =>
        setVoteOverlay((o) => ({
          ...o,
          [post.id]: { ...o[post.id], saved: wasSaved },
        })),
      );
  };

  // Long-press context menu over a post.
  const [menuPost, setMenuPost] = useState<Post | null>(null);
  // One-time teach: the long-press menu gates Read Later, series following...
  // Live from the hints store: marking it on a pushed Community screen hides
  // the tip on the root feed underneath too.
  const longPressTipSeen = useHintSeen("feed.longPress");

  // AI Lens is the flagship — pitch it on first load, right in the feed,
  // until the user either sets it up or says no thanks. Auto-retires the
  // moment a model install exists in any phase.
  const [aiHeroSeen, setAiHeroSeen] = useState(() =>
    hasSeenHint("aiLens.hero"),
  );
  const showAiHero = !aiHeroSeen && getPangramState().phase === "none";

  // The approval-wait reminder: Pangram's gate takes days — when access
  // finally opens, say so right here instead of hoping they re-check.
  const [approvalReady, setApprovalReady] = useState(false);
  useEffect(() => {
    // Root feed only — a pushed community never shows the reminder.
    if (isCommunityRoute) return;
    void maybeCheckApproval((url, init) => fetch(url, init)).then(
      setApprovalReady,
    );
  }, []);
  useEffect(() => {
    if (menuPost && !longPressTipSeen) markHintSeen("feed.longPress");
  }, [menuPost, longPressTipSeen]);
  // Mutes save a readable label (S2) — also what lets a mute match the same
  // community/user across instances (S29). Functional form: built on the
  // latest settings, so a stale closure can't drop another mute.
  const mute = (
    list: "mutedCommunities" | "mutedUsers",
    id: string,
    label: string,
  ) => {
    // Undo must only take back THIS mute — never one that already existed.
    const wasMuted = (settings.filters[list] as readonly string[]).includes(id);
    set((s) => ({
      filters: {
        ...s.filters,
        [list]: Array.from(new Set([...s.filters[list], id])),
        mutedLabels: { ...(s.filters.mutedLabels ?? {}), [id]: label },
      },
    }));
    showToast({
      message: `Muted ${label}`,
      haptic: "warning",
      action: wasMuted
        ? undefined
        : {
            label: "Undo",
            onPress: () =>
              set((s) => {
                const labels = { ...(s.filters.mutedLabels ?? {}) };
                delete labels[id];
                return {
                  filters: {
                    ...s.filters,
                    [list]: s.filters[list].filter((x) => x !== id),
                    mutedLabels: labels,
                  },
                };
              }),
          },
    });
  };
  // Lift every stored mute that hides this community (incl. one made through
  // another instance), with an Undo that restores exactly those.
  const unmuteCommunity = (ids: JanusId[], label: string) => {
    const savedLabels = settings.filters.mutedLabels ?? {};
    const restore = Object.fromEntries(
      ids.filter((m) => savedLabels[m]).map((m) => [m, savedLabels[m]]),
    );
    set((s) => {
      const labels = { ...(s.filters.mutedLabels ?? {}) };
      for (const m of ids) delete labels[m];
      return {
        filters: {
          ...s.filters,
          mutedCommunities: s.filters.mutedCommunities.filter(
            (m) => !ids.includes(m),
          ),
          mutedLabels: labels,
        },
      };
    });
    showToast({
      message: `Unmuted ${label}`,
      action: {
        label: "Undo",
        onPress: () =>
          set((s) => ({
            filters: {
              ...s.filters,
              mutedCommunities: Array.from(
                new Set([...s.filters.mutedCommunities, ...ids]),
              ),
              mutedLabels: { ...(s.filters.mutedLabels ?? {}), ...restore },
            },
          })),
      },
    });
  };
  const muteCommunity = (p: Post) =>
    mute("mutedCommunities", p.community.id, p.community.handle);
  const muteUser = (p: Post) =>
    mute("mutedUsers", p.author.id, p.author.handle);
  const menuItems = (p: Post): ActionItem[] => {
    const url = postShareUrl(p);
    const adapter = adapterForEntity(p);
    const signedIn = !adapter.account.isGuest;
    const items: ActionItem[] = [
      {
        label: "Share",
        icon: "share-outline",
        onPress: () =>
          void Share.share({ url, message: `${p.title}\n${url}` }).catch(
            () => {},
          ),
      },
      {
        label: "Copy link",
        icon: "link-outline",
        onPress: () =>
          void Clipboard.setStringAsync(url).then(
            () =>
              showToast({
                message: "Link copied",
                icon: "checkmark-circle",
                tone: "success",
              }),
            () => showToast({ message: "Couldn't copy link", tone: "danger" }),
          ),
      },
      {
        label: isReadLater(p.id) ? "Remove from Read Later" : "Read later",
        icon: isReadLater(p.id) ? "time" : "time-outline",
        onPress: () => {
          const added = toggleReadLater(p);
          showToast({
            message: added ? "Added to Read Later" : "Removed from Read Later",
            icon: added ? "time" : undefined,
            tone: added ? "success" : "default",
            action: {
              label: "Undo",
              onPress: () => void toggleReadLater(p),
            },
          });
        },
      },
      // Megathread subs only: follow "Daily Question Thread"-style series.
      // Gated so one-off posts don't grow a meaningless follow action.
      ...(isFollowedSeries(p.community.id, p.title) ||
      looksLikeRecurringTitle(p.title)
        ? [
            {
              label: isFollowedSeries(p.community.id, p.title)
                ? "Unfollow thread series"
                : "Follow thread series",
              icon: "calendar-outline" as const,
              onPress: () => {
                if (isFollowedSeries(p.community.id, p.title)) {
                  unfollowSeries(p.community.id, p.title);
                } else {
                  followSeries(p);
                }
                setSeriesVersion((v) => v + 1);
              },
            },
          ]
        : []),
      {
        label: `Mute ${p.community.handle}`,
        icon: "eye-off-outline",
        onPress: () => muteCommunity(p),
      },
      {
        label: `Mute ${p.author.handle}`,
        icon: "person-remove-outline",
        onPress: () => muteUser(p),
      },
    ];
    if (
      p.source === "reddit" &&
      !adapters.reddit.account.isGuest &&
      adapters.reddit.addToMultireddit
    ) {
      items.push({
        label: "Add to multireddit",
        icon: "albums-outline",
        onPress: () => void openMultiPicker(p.community),
      });
    }
    if (signedIn && adapter.reportContent) {
      items.push({
        label: "Report",
        icon: "flag-outline",
        destructive: true,
        onPress: () =>
          promptReport("post", (reason) =>
            adapter.reportContent!(p.id, reason),
          ),
      });
    }
    return items;
  };

  // Second-stage sheet: pick which multireddit to add the post's community to.
  const [multiPick, setMultiPick] = useState<{
    title: string;
    items: ActionItem[];
  } | null>(null);
  const openMultiPicker = async (c: Pick<Community, "id" | "handle">) => {
    const reddit = adapters.reddit;
    const multis = (await reddit.getMultireddits?.()) ?? [];
    const items: ActionItem[] = multis.map((m) => ({
      label: m.name,
      icon: "albums-outline",
      onPress: () => {
        void reddit.addToMultireddit?.(m.id, c.id).then(
          () => showToast({ message: `Added ${c.handle} to ${m.name}` }),
          () =>
            showToast({
              message: `Couldn't add ${c.handle} to ${m.name}`,
              tone: "danger",
            }),
        );
      },
    }));
    setMultiPick({
      title: items.length
        ? `Add ${c.handle} to…`
        : "No multireddits yet — create one in the menu.",
      items,
    });
  };

  const openPost = (post: Post, companions = 0) => {
    // Pay attention to usage: every post you open counts toward its community.
    void recordCommunityVisit(
      {
        id: post.community.id,
        source: post.source,
        instance: post.instance,
        name: post.community.name,
        handle: post.community.handle,
        icon: post.community.icon,
      },
      Date.now(),
    );
    markSeen(post.id);
    void bumpUsage("postsOpened", Date.now());
    track("post_opened", {
      source: post.source,
      has_image: post.media.some(
        (m) => m.kind === "image" || m.kind === "gallery",
      ),
      has_video: post.media.some((m) => m.kind === "video"),
      has_link: !!post.externalLink,
      companions, // >0 = opened a repost-collapsed card
    });
    // In split view the post opens in the detail pane, not a pushed screen.
    if (splitView) setDetailPost(post);
    else navigation.navigate("Post", { post });
  };

  // Drawer callbacks are stable (D4): the drawer is React.memo'd, and inline
  // lambdas would re-render its whole list on every feed render.
  // Bumped by every feed selection, so a slow favorite hydration can tell
  // the user has picked something else since and drop its late result.
  const selectionSeq = useRef(0);
  const selectCommunity = useCallback(
    (sel: Community | null | "subscribed") => {
      selectionSeq.current += 1;
      setGroup(null); // community/subscribed selection clears any active group
      setMulti(null);
      if (sel === "subscribed") {
        setCommunity(null);
        setMode("subscribed");
      } else {
        if (sel) recordCommunity(sel);
        setCommunity(sel);
      }
    },
    [],
  );

  const selectMulti = useCallback((m: Multireddit) => {
    selectionSeq.current += 1;
    setCommunity(null);
    setGroup(null);
    setMulti(m);
  }, []);

  // A pinned/frequent community you don't follow: hydrate the snapshot into a
  // full Community (capabilities, subscription state) on its own instance
  // (D10). Offline or on failure, fall back to the snapshot so it still opens.
  const selectFavorite = useCallback(
    (f: CommunityVisit) => {
      const snapshot = {
        id: f.id,
        source: f.source,
        instance: f.instance,
        name: f.name,
        handle: f.handle,
        icon: f.icon,
      } as unknown as Community;
      if (isOffline()) {
        selectCommunity(snapshot);
        return;
      }
      const seq = ++selectionSeq.current;
      void resolveCommunityRef(adapterForEntity, snapshot).then((full) => {
        // Picked another feed meanwhile? Don't yank them back here.
        if (selectionSeq.current !== seq) return;
        selectCommunity(full ?? snapshot);
      });
    },
    [adapterForEntity, selectCommunity],
  );

  const selectGroup = useCallback((g: FeedGroup) => {
    selectionSeq.current += 1;
    setCommunity(null);
    setMulti(null);
    setGroup(g);
  }, []);

  const selectScope = useCallback((m: FeedMode) => {
    selectionSeq.current += 1;
    setCommunity(null);
    setGroup(null);
    setMulti(null);
    setMode(m);
  }, []);

  const ownAccountId = ownAccount?.id;
  const ownAccountRef = useRef(ownAccount);
  ownAccountRef.current = ownAccount;
  const openOwnProfile = useMemo(
    () =>
      ownAccountId
        ? () => {
            const a = ownAccountRef.current;
            if (!a) return;
            navigation.navigate("Profile", {
              userId: a.id,
              source: a.source,
              handle: a.source === "reddit" ? `u/${a.username}` : a.username,
            });
          }
        : undefined,
    [ownAccountId, navigation],
  );
  const drawerNav = useMemo(
    () => ({
      settings: () => navigation.navigate("Settings"),
      readLater: () => navigation.navigate("ReadLater"),
      watches: () => navigation.navigate("Watches"),
      briefing: () => navigation.navigate("Briefing"),
      planeMode: () => navigation.navigate("PlaneMode"),
      searchScreen: (q: string) => navigation.navigate("Search", { query: q }),
      about: (c: Community) =>
        navigation.navigate("CommunityAbout", { community: c }),
    }),
    [navigation],
  );

  const pushCommunity = usePushCommunity(navigation, adapterForEntity);

  // ── Row + reel wiring ────────────────────────────────────────────────────
  // Everything the rows and the reel call goes through `latest`, so the
  // handler objects below are created once and memo'd rows/cards hold (X7).
  const latest = useRef({
    swipeVotePost,
    swipeSavePost,
    openPost,
    allowDownvote,
    adapterForEntity,
    pushCommunity,
    community,
  });
  latest.current = {
    swipeVotePost,
    swipeSavePost,
    openPost,
    allowDownvote,
    adapterForEntity,
    pushCommunity,
    community,
  };
  const rowActions: FeedRowActions = useMemo(
    () => ({
      open: (post, companions) => latest.current.openPost(post, companions),
      menu: (post) => setMenuPost(post),
      vote: (post, dir) => latest.current.swipeVotePost(post, dir),
      save: (post) => latest.current.swipeSavePost(post),
      openCommunity: (c) => {
        const l = latest.current;
        // Already showing it? A second tap is a no-op.
        if (l.community?.id === c.id) return;
        // X2: push the community on top, so back returns to this feed
        // (guarded against double taps and a focus change mid-resolve).
        l.pushCommunity(c);
      },
      openMerged: (post, companions) => {
        track("merged_discussion_opened", {
          source: post.source,
          companions: companions.length,
          cross_network: companions.some((c) => c.source !== post.source),
        });
        navigation.navigate("MergedDiscussion", {
          posts: [post, ...companions],
        });
      },
      openLinkedPost: (p) => navigation.navigate("Post", { post: p }),
      openImage: (images, index, placeholders) =>
        navigation.navigate("ImageViewer", { images, index, placeholders }),
    }),
    [navigation],
  );

  // What the grid and the reel show: the collapsed feed with optimistic
  // vote/save state applied (G6).
  const galleryPosts = useMemo(
    () => feedEntries.map((e) => effectivePost(e.post)),
    [feedEntries, voteOverlay],
  );
  // The reel follows the LIVE feed: it reads posts through this channel, asks
  // for more pages, marks what you view as seen and reports votes back (G8/G22).
  const reelChannel = useRef(createPostsChannel()).current;
  useEffect(() => reelChannel.set(galleryPosts), [galleryPosts]);
  const reelSessionId = useRef<string | undefined>(undefined);
  useEffect(() => () => unregisterReelSession(reelSessionId.current), []);
  const loadMore = feed.loadMore;
  // This feed's grid follows only the Reel this feed opened.
  const followsReelSession = useCallback(
    (id: string | undefined) =>
      id !== undefined && id === reelSessionId.current,
    [],
  );
  const openReel = useCallback(
    (post: Post, mediaIndex?: number) => {
      markSeen(post.id);
      // One live session per feed: re-opening replaces this feed's previous
      // one (another mounted feed's session is left alone).
      unregisterReelSession(reelSessionId.current);
      const sessionId = registerReelSession({
        getPosts: reelChannel.get,
        subscribe: reelChannel.subscribe,
        loadMore,
        onActive: (id) => markSeen(id),
        onVote: (id, s) => setVoteOverlay((o) => ({ ...o, [id]: s })),
        allowDownvote: (p) => latest.current.allowDownvote(p),
        isGuest: (p) => latest.current.adapterForEntity(p).account.isGuest,
      });
      reelSessionId.current = sessionId;
      track("reel_opened", { source: post.source });
      navigation.navigate("Reel", { postId: post.id, mediaIndex, sessionId });
    },
    [loadMore, navigation, reelChannel],
  );

  // "Mostly images here" → offer the gallery once per community (G12).
  const acceptGalleryOffer = useCallback(
    () => applyView("gallery"),
    [applyView],
  );
  const galleryOffer = useOfferGalleryMode({
    communityId: community?.id,
    viewMode,
    posts: galleryPosts,
    onAccept: acceptGalleryOffer,
  });

  // Sources that failed while the rest of the feed loaded: a quiet banner,
  // never a full-screen error. For a guest, Reddit's 403 is the expected case.
  const failures = feed.partialFailures;
  const failureSig = failureSignature(failures);
  const [dismissedFailures, setDismissedFailures] = useState("");
  const showFailureBanner =
    !offline && failures.length > 0 && failureSig !== dismissedFailures;
  const redditGuestBlocked = failures.some(isGuestRedditBlock);
  const failureMessage = showFailureBanner
    ? describePartialFailures(
        failures,
        Array.from(new Set(feed.items.map((p) => p.source))),
      )
    : "";

  // ── ⋯ menu (X3/X6) ───────────────────────────────────────────────────────
  // Community actions (when scoped to one), the Layout choice, hide-read, and
  // on the root feed the way home and Settings.
  const leaveMutedCommunity = () => {
    if (isCommunityRoute) navigation.goBack();
    else setCommunity(null);
  };
  const communityMuteIds = community
    ? matchingMuteIds(
        settings.filters,
        "community",
        community.id,
        community.handle,
      )
    : [];
  const moreItems: ActionItem[] = [];
  if (community) {
    const c = community;
    moreItems.push({
      label: "About",
      icon: "information-circle-outline",
      onPress: () => navigation.navigate("CommunityAbout", { community: c }),
    });
    if (
      communityAdapter!.capabilities.supportsWiki &&
      communityAdapter!.getWikiPage
    ) {
      moreItems.push({
        label: "Wiki",
        icon: "book-outline",
        onPress: () => navigation.navigate("Wiki", { community: c }),
      });
    }
    if (canFollow && following) {
      moreItems.push({
        label: `Unfollow ${c.handle}`,
        icon: "remove-circle-outline",
        onPress: () => void toggleFollow(),
      });
    }
    moreItems.push({
      label: "Share",
      icon: "share-outline",
      onPress: () => {
        const url = communityShareUrl(c);
        void Share.share({ url, message: url }).catch(() => {});
      },
    });
    if (
      c.source === "reddit" &&
      !adapters.reddit.account.isGuest &&
      adapters.reddit.addToMultireddit
    ) {
      moreItems.push({
        label: "Add to multireddit",
        icon: "albums-outline",
        onPress: () => void openMultiPicker(c),
      });
    }
  }
  moreItems.push(
    {
      label: "Cards",
      icon: "reorder-two-outline",
      selected: layout === "cards",
      onPress: () => chooseLayout("cards"),
    },
    {
      label: "Compact",
      icon: "reorder-four-outline",
      selected: layout === "compact",
      onPress: () => chooseLayout("compact"),
    },
    {
      label: "Gallery",
      icon: "grid-outline",
      selected: layout === "gallery",
      onPress: () => chooseLayout("gallery"),
    },
    {
      label: "Hide read posts",
      icon: "checkmark-done-outline",
      selected: settings.hideSeenPosts,
      onPress: () => set((s) => ({ hideSeenPosts: !s.hideSeenPosts })),
    },
  );
  if (!isCommunityRoute && (community || group || multi)) {
    moreItems.push({
      label: `Back to ${MODE_LABELS[effectiveMode]}`,
      icon: "home-outline",
      onPress: () => selectScope(mode),
    });
  }
  if (!isCommunityRoute) {
    moreItems.push({
      label: "Settings",
      icon: "settings-outline",
      onPress: () => navigation.navigate("Settings"),
    });
  }
  if (community) {
    const c = community;
    // Reachable for an already-muted community (via Search or a link): offer
    // Unmute rather than a second Mute whose Undo would drop the original.
    if (communityMuteIds.length) {
      const ids = communityMuteIds;
      moreItems.push({
        label: `Unmute ${targetLabel}`,
        icon: "eye-outline",
        onPress: () => unmuteCommunity(ids, c.handle),
      });
    } else {
      moreItems.push({
        label: `Mute ${targetLabel}`,
        icon: "eye-off-outline",
        destructive: true,
        onPress: () => {
          mute("mutedCommunities", c.id, c.handle);
          leaveMutedCommunity();
        },
      });
    }
  }

  // ── List header (X3) ─────────────────────────────────────────────────────
  // Everything that used to stack above the list now scrolls away with it:
  // the partial-failure strip, ONE promo card, then the series/flair chips.
  const failureStrip = showFailureBanner ? (
    <Banner
      compact
      tone="warning"
      icon="cloud-offline-outline"
      message={
        redditGuestBlocked && failures.length === 1
          ? "Reddit needs sign-in — tap to include it"
          : failureMessage
      }
      onPress={
        redditGuestBlocked
          ? () => requestLogin("reddit")
          : () => Alert.alert("Some sources didn't load", failureMessage)
      }
      onDismiss={() => setDismissedFailures(failureSig)}
      dismissLabel="Dismiss source warning"
      testID="feed-partial-failure"
    />
  ) : null;

  // The promo slot shows at most one card, in priority order: the approval
  // reminder, the "Mostly images here" offer, the AI Lens pitch, the tip.
  const dismissHero = () => {
    markHintSeen("aiLens.hero");
    setAiHeroSeen(true);
  };
  let promo: React.ReactElement | null = null;
  if (approvalReady && !isCommunityRoute) {
    promo = (
      <Banner
        tone="success"
        icon="checkmark-circle-outline"
        title="AI Lens access approved"
        message="Finish setup to start labeling AI in your feed."
        primaryAction={{
          label: "Finish setup",
          onPress: () => navigation.navigate("AiLens"),
        }}
        onDismiss={() => {
          clearApprovalReminder();
          setApprovalReady(false);
        }}
        dismissLabel="Dismiss approval reminder"
        testID="promo-approval"
      />
    );
  } else if (galleryOffer.visible) {
    promo = (
      <Banner
        tone="promo"
        icon="images-outline"
        message="Mostly images here"
        primaryAction={{
          label: "View as gallery",
          onPress: galleryOffer.accept,
        }}
        onDismiss={galleryOffer.dismiss}
        testID="gallery-offer"
      />
    );
  } else if (showAiHero && !isCommunityRoute) {
    // AI Lens is the flagship: pitched until set up or waved off. Credits
    // the detector (Open Pangram, by Pangram Labs) and that it runs on-device.
    promo = (
      <Banner
        tone="promo"
        icon="scan-outline"
        title="Know what's AI — before you tap"
        message="AI Lens labels AI-written posts on-device with Open Pangram by Pangram Labs."
        primaryAction={{
          label: "Set up",
          onPress: () => {
            dismissHero();
            navigation.navigate("AiLens");
          },
        }}
        secondaryAction={{ label: "Not now", onPress: dismissHero }}
        testID="promo-ai-lens"
      />
    );
  } else if (!longPressTipSeen && !isCommunityRoute) {
    promo = (
      <Banner
        tone="info"
        icon="bulb-outline"
        message="Long-press any post for Read Later, follow series, mute and more."
        onDismiss={() => markHintSeen("feed.longPress")}
        dismissLabel="Dismiss tip"
        testID="promo-tip"
      />
    );
  }

  const seriesRow =
    followedHere.length > 0 ? (
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={[
          styles.chipRow,
          { paddingHorizontal: t.spacing.md, gap: t.spacing.sm },
        ]}
      >
        {followedHere.map((s) => (
          <Chip
            key={s.id}
            label={s.label}
            icon="calendar-outline"
            loading={openingSeries === s.id}
            onPress={() => void openSeries(s)}
            accessibilityLabel={`Open the latest ${s.label}`}
            style={styles.seriesChip}
          />
        ))}
      </ScrollView>
    ) : null;
  const flairRow =
    flairChips.length > 0 ? (
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={[
          styles.chipRow,
          { paddingHorizontal: t.spacing.md, gap: t.spacing.sm },
        ]}
      >
        {flairChips.map((f) => {
          const active = activeFlair === f.text;
          return (
            <Chip
              key={f.text}
              label={f.text}
              count={f.count}
              selected={active}
              onPress={() => setActiveFlair(active ? null : f.text)}
              accessibilityLabel={`Filter by flair ${f.text}`}
            />
          );
        })}
      </ScrollView>
    ) : null;

  const listHeader =
    failureStrip || promo || seriesRow || flairRow ? (
      // The grid's tiles would butt against a strip; the list's cards carry
      // their own top margin.
      <View
        style={
          viewMode === "gallery" ? { marginBottom: t.spacing.sm } : undefined
        }
      >
        {failureStrip}
        {promo}
        {seriesRow}
        {flairRow}
      </View>
    ) : null;

  // ── Header (X3/X5/X22) ───────────────────────────────────────────────────
  // One pinned 44pt bar. Root: [≡] title/scope … [Sort ▾] [🔍] [🔔] [⋯].
  // Community route: [‹] handle/members … [Follow] [Sort ▾] [🔍] [⋯].
  const sortLabel = sortMeta
    ? timeWindow
      ? `${sortMeta.label} · ${SHORT_WINDOW_LABELS[timeWindow]}`
      : sortMeta.label
    : sort;
  const sortButton = (
    <Chip
      label={sortLabel}
      trailingIcon="chevron-down"
      onPress={() => setSortSheetOpen(true)}
      accessibilityLabel={`Sort: ${sortMeta?.label ?? sort}${
        timeWindow ? `, ${TIME_WINDOW_LABELS[timeWindow]}` : ""
      }`}
      hint="Changes the sort order"
      testID="feed-sort"
      style={{ marginHorizontal: t.spacing.xs }}
    />
  );
  const headerTrailing = (
    <View style={styles.headerTrailing}>
      {canFollow && !following ? (
        <Button
          title="Follow"
          size="sm"
          haptic="light"
          onPress={() => void toggleFollow()}
          accessibilityLabel={`Follow ${community!.handle}`}
          testID="feed-follow"
          style={{ marginRight: t.spacing.xs }}
        />
      ) : null}
      {sortButton}
      <IconButton
        icon="search"
        label={community ? `Search in ${community.handle}` : "Search"}
        glyphSize={22}
        onPress={() =>
          navigation.navigate("Search", community ? { community } : undefined)
        }
      />
      {!community && manager.signedInAdapters().length > 0 ? (
        <InboxButton onPress={() => navigation.navigate("Inbox")} />
      ) : null}
      <IconButton
        icon="ellipsis-horizontal"
        label="More options"
        glyphSize={22}
        onPress={() => setMoreOpen(true)}
        testID="feed-more"
      />
    </View>
  );
  const header = (
    <ScreenHeader
      testID="feed-header"
      title={targetLabel}
      subtitle={headerSubtitle}
      // "programming.dev · 34k members" beside the sort pill and actions:
      // wrap rather than truncate the member count.
      subtitleLines={community ? 2 : 1}
      back={isCommunityRoute ? () => navigation.goBack() : false}
      leading={
        isCommunityRoute ? undefined : (
          <IconButton
            icon="menu"
            label="Open menu"
            glyphSize={26}
            onPress={openDrawer}
          />
        )
      }
      // D30: on the root feed the title is the community jumper (drawer with
      // its search focused); on a pushed community it opens the About page.
      onTitlePress={
        isCommunityRoute && community
          ? () => navigation.navigate("CommunityAbout", { community })
          : openDrawerSearch
      }
      titleAccessibilityLabel={`${targetLabel}, ${headerSubtitle}. ${
        isCommunityRoute ? "About this community" : "Jump to community"
      }`}
      trailing={headerTrailing}
    />
  );
  const offlineStrip = offline ? (
    <Banner
      compact
      tone="info"
      icon="airplane"
      message="Offline — reading from your pack"
      onPress={() => navigation.navigate("PlaneMode")}
      testID="feed-offline"
    />
  ) : null;

  // An element, not an inline component (a fresh component type per render
  // would remount the footer every time).
  const renderFooter = (): React.ReactElement => {
    if (feed.loadingMore)
      return (
        <ActivityIndicator
          color={t.colors.accentText}
          style={{ marginVertical: 24 }}
        />
      );
    if (feed.loadMoreError) {
      // A lone source's 429, or every source of an aggregate page throttled.
      const rateLimit = rateLimitInfo(feed.loadMoreError);
      const rateLimited = rateLimit !== null;
      const retryAfter = rateLimit?.retryAfterSeconds;
      return (
        <Pressable
          onPress={feed.loadMore}
          accessibilityRole="button"
          accessibilityLabel="Retry loading more"
          style={styles.footerRetry}
        >
          <Ionicons
            name={rateLimited ? "hourglass-outline" : "refresh"}
            size={15}
            color={t.colors.accentText}
          />
          <Text
            style={[t.type.meta, { color: t.colors.accentText, marginLeft: 6 }]}
          >
            {rateLimited
              ? retryAfter
                ? `Rate-limited by the server — try again in ~${Math.ceil(retryAfter / 60)} min`
                : "Rate-limited by the server — give it a minute"
              : "Couldn't load more — tap to retry"}
          </Text>
        </Pressable>
      );
    }
    if (feed.atEnd && feed.items.length > 0)
      return (
        <Text
          style={[
            t.type.meta,
            styles.caughtUp,
            { color: t.colors.textTertiary },
          ]}
        >
          You&apos;re all caught up
        </Text>
      );
    return <View style={{ height: 24 }} />;
  };

  // A quarantined/gated community returns a warning instead of a feed; the user
  // must accept before we can load it. Opt in, then refetch.
  const gatedError =
    feed.error instanceof GatedContentError ? feed.error : null;
  const acceptGated = async () => {
    if (!community || !communityAdapter?.optInToCommunity || !gatedError)
      return;
    try {
      await communityAdapter.optInToCommunity(
        community.id,
        gatedError.optInKind,
      );
      feed.refresh();
    } catch {
      /* a failed opt-in just re-surfaces as the same gated error on refresh */
    }
  };

  // Full-screen error copy. Every source failed → each one with its own reason;
  // a lone guest Reddit refused → say it's the sign-in, not an outage.
  const singleAdapter: SourceAdapter | null = community
    ? communityAdapter
    : multi
      ? adapters.reddit
      : !group && activePool.length === 1
        ? activePool[0]
        : null;
  const isRedditGuestRefusal = (e: Error) =>
    !!singleAdapter &&
    singleAdapter.source === "reddit" &&
    singleAdapter.account.isGuest &&
    e instanceof JanusError &&
    (e.code === "FORBIDDEN" || e.code === "NOT_AUTHENTICATED");
  const feedErrorCopy = (e: Error): { title?: string; detail?: string } => {
    if (e instanceof AggregateFeedError) return describeAllFailed(e.failures);
    if (isRedditGuestRefusal(e))
      return {
        title: "Reddit needs sign-in",
        detail:
          "Reddit refused the request without an account. Sign in to Reddit to load it.",
      };
    return {};
  };
  const errorWantsRedditSignIn = (e: Error) =>
    e instanceof AggregateFeedError
      ? e.failures.some(isGuestRedditBlock)
      : isRedditGuestRefusal(e);

  // Rows re-render when these change (votes, AI verdicts); the memo'd rows
  // skip everything else.
  const rowExtra = useMemo(
    () => ({ voteOverlay, aiFeedVerdicts, aiFeedTick }),
    [voteOverlay, aiFeedVerdicts, aiFeedTick],
  );

  // Compose is available when signed in to at least one source. A community-
  // scoped feed preselects that community (if the user can post there).
  const canCompose =
    adapters.reddit.account.isGuest === false ||
    lemmyAdapters.some((a) => !a.account.isGuest);
  const composePreset =
    community && !communityAdapter!.account.isGuest ? community : undefined;
  // X22: room under the last card for the compose FAB (56pt + 20pt offset).
  const bottomInset = insets.bottom + (canCompose ? 96 : 24);

  const footer = renderFooter();
  let body: React.ReactNode;
  if (feed.loading) {
    // G17: the skeleton matches the layout that's about to appear.
    body =
      viewMode === "gallery" ? (
        <ListSkeleton variant="grid" />
      ) : (
        <SkeletonFeed />
      );
  } else if (gatedError && feed.items.length === 0) {
    body = (
      <View style={styles.gated}>
        <Ionicons
          name="warning-outline"
          size={40}
          color={t.colors.accentText}
        />
        <Text
          style={[
            t.type.title,
            { color: t.colors.text, marginTop: 14, textAlign: "center" },
          ]}
        >
          {gatedError.optInKind === "quarantine"
            ? "Quarantined community"
            : "Sensitive community"}
        </Text>
        <Text
          style={[
            t.type.body,
            {
              color: t.colors.textSecondary,
              marginTop: 8,
              textAlign: "center",
            },
          ]}
        >
          {gatedError.warning}
        </Text>
        <Button
          title="Continue"
          onPress={() => void acceptGated()}
          accessibilityLabel="Continue to community"
          style={styles.gatedBtn}
        />
      </View>
    );
  } else if (feed.error && feed.items.length === 0) {
    body = (
      <ErrorView
        error={feed.error}
        onRetry={feed.refresh}
        sourceLabel={sourceLabel}
        {...feedErrorCopy(feed.error)}
        action={
          errorWantsRedditSignIn(feed.error)
            ? {
                label: "Sign in to Reddit",
                onPress: () => requestLogin("reddit"),
              }
            : undefined
        }
      />
    );
  } else if (viewMode === "gallery") {
    body = (
      <GalleryGrid
        posts={galleryPosts}
        onPressPost={openPost}
        onOpenReel={openReel}
        followsReelSession={followsReelSession}
        onLongPressPost={setMenuPost}
        onSwitchToList={() => applyView("list")}
        onEndReached={feed.loadMore}
        loadingMore={feed.loadingMore}
        atEnd={feed.atEnd}
        showSource={multiOrigin || !!group}
        refreshing={feed.refreshing}
        onRefresh={feed.refresh}
        ListHeaderComponent={listHeader}
        ListFooterComponent={footer}
        contentBottomInset={bottomInset}
      />
    );
  } else {
    body = (
      <FlashList
        data={feedEntries}
        keyExtractor={(e) => e.post.id}
        renderItem={({ item, index }) => {
          const post = item.post;
          const shown = galleryPosts[index] ?? effectivePost(post);
          const guest = adapterForEntity(post).account.isGuest;
          return (
            <FeedRow
              entry={item}
              shown={shown}
              guest={guest}
              allowDownvote={allowDownvote(post)}
              swipe={settings.swipe}
              haptics={settings.haptics}
              compact={density === "compact"}
              showSource={multiOrigin || !!group}
              aiVerdict={aiFeedVerdicts.get(post.id)}
              showHumanChip={aiPolicy.showHuman}
              aiPending={
                aiLensOn &&
                aiAuto === "ahead" &&
                aiPolicy.showActivity &&
                !aiFeedVerdicts.has(post.id) &&
                (post.body?.text?.trim().length ?? 0) >= MIN_BODY_CHARS
              }
              actions={rowActions}
            />
          );
        }}
        extraData={rowExtra}
        // FlashList v2 keeps the visible content anchored by default (a
        // chat-list behavior). In a feed it can strand a phantom offset
        // between rows when an early card grows during mount (image/companion
        // strip arriving), leaving a blank band until the user scrolls.
        maintainVisibleContentPosition={{ disabled: true }}
        ListHeaderComponent={listHeader}
        ListEmptyComponent={
          communityMuteIds.length && community ? (
            <EmptyView
              icon="eye-off-outline"
              title={`You muted ${targetLabel}`}
              detail="Its posts are hidden everywhere, including here."
              action={{
                label: "Unmute",
                onPress: () =>
                  unmuteCommunity(communityMuteIds, community.handle),
              }}
            />
          ) : (
            <EmptyView
              title="Nothing here yet"
              detail="This feed has no posts."
            />
          )
        }
        onEndReached={feed.loadMore}
        onEndReachedThreshold={0.6}
        refreshing={feed.refreshing}
        onRefresh={feed.refresh}
        contentContainerStyle={{
          paddingTop: t.spacing.xs,
          paddingBottom: bottomInset,
        }}
        ListFooterComponent={footer}
      />
    );
  }

  // The drawer and its edge-swipe belong to the root feed only; a pushed
  // community leaves the left edge to the native swipe-back (X2).
  const withEdgePan = (node: React.ReactElement) =>
    isCommunityRoute ? (
      node
    ) : (
      <GestureDetector gesture={drawerMotion.edgePan}>{node}</GestureDetector>
    );

  return (
    <View style={[styles.fill, { backgroundColor: t.colors.bg }]}>
      {header}
      {offlineStrip}
      {splitView ? (
        <View style={styles.splitRow}>
          {withEdgePan(
            <View
              style={[styles.splitFeed, { borderRightColor: t.colors.border }]}
            >
              {body}
            </View>,
          )}
          <View style={styles.fill}>
            {detailPost ? (
              <PostScreen
                key={detailPost.id}
                {...({
                  navigation,
                  route: {
                    key: `detail-${detailPost.id}`,
                    name: "Post",
                    params: { post: detailPost },
                  },
                } as unknown as React.ComponentProps<typeof PostScreen>)}
              />
            ) : (
              <View style={[styles.fill, styles.splitEmpty]}>
                <Ionicons
                  name="reader-outline"
                  size={40}
                  color={t.colors.textTertiary}
                />
                <Text
                  style={[
                    t.type.body,
                    { color: t.colors.textTertiary, marginTop: 12 },
                  ]}
                >
                  Select a post to read it here
                </Text>
              </View>
            )}
          </View>
        </View>
      ) : (
        withEdgePan(<View style={styles.fill}>{body}</View>)
      )}
      {canCompose ? (
        <Pressable
          onPress={() =>
            navigation.navigate(
              "Compose",
              composePreset ? { presetCommunity: composePreset } : undefined,
            )
          }
          accessibilityRole="button"
          accessibilityLabel="Create a new post"
          style={[
            styles.fab,
            {
              backgroundColor: t.colors.accentActive,
              bottom: insets.bottom + 20,
            },
          ]}
        >
          <Ionicons name="create-outline" size={26} color={t.colors.onAccent} />
        </Pressable>
      ) : null}
      <ActionSheet
        visible={!!menuPost}
        title={menuPost?.title}
        items={menuPost ? menuItems(menuPost) : []}
        onClose={() => setMenuPost(null)}
      />
      <ActionSheet
        visible={!!multiPick}
        title={multiPick?.title}
        items={multiPick?.items ?? []}
        onClose={() => setMultiPick(null)}
      />
      <ActionSheet
        visible={sortSheetOpen}
        title="Sort by"
        items={sortItems}
        onClose={() => setSortSheetOpen(false)}
      />
      <ActionSheet
        visible={windowPickerOpen}
        title={`${windowSortLabel} of…`}
        items={TIME_WINDOWS.map(
          (w): ActionItem => ({
            label: TIME_WINDOW_LABELS[w],
            icon: "time-outline",
            // Only check the live window when re-picking the live sort's.
            selected: pendingSort == null && w === topWindow,
            onPress: () => {
              // Sort + window land in one render → one reload.
              if (pendingSort) chooseSort(pendingSort);
              setTopWindow(w);
              setPendingSort(null);
            },
          }),
        )}
        onClose={() => setWindowPickerOpen(false)}
        onDismissed={() => setPendingSort(null)}
      />
      <ActionSheet
        visible={moreOpen}
        title={targetLabel}
        items={moreItems}
        onClose={() => setMoreOpen(false)}
      />
      {isCommunityRoute ? null : (
        <CommunityDrawer
          open={drawerOpen}
          onOpenChange={onDrawerOpenChange}
          motion={drawerMotion}
          edgeSwipeEnabled={false}
          focusSearch={drawerFocusSearch}
          groups={groups}
          currentMode={effectiveMode}
          currentGroupId={group?.id}
          currentCommunityId={community?.id ?? multi?.id}
          hasActiveSelection={!!community || !!group || !!multi}
          onSelectScope={selectScope}
          onSelectGroup={selectGroup}
          onSelectCommunity={selectCommunity}
          onSelectMulti={selectMulti}
          onSelectFavorite={selectFavorite}
          onOpenSettings={drawerNav.settings}
          onOpenReadLater={drawerNav.readLater}
          readLaterCount={drawerOpen ? readLaterCount() : 0}
          onOpenWatches={drawerNav.watches}
          onOpenBriefing={drawerNav.briefing}
          onOpenPlaneMode={drawerNav.planeMode}
          onOpenSearchScreen={drawerNav.searchScreen}
          onOpenAbout={drawerNav.about}
          onOpenProfile={openOwnProfile}
        />
      )}
    </View>
  );
}

/** Stable (created-once) handlers every feed row shares. */
interface FeedRowActions {
  open: (post: Post, companions: number) => void;
  menu: (post: Post) => void;
  vote: (post: Post, dir: Vote) => void;
  save: (post: Post) => void;
  openCommunity: (c: Post["community"]) => void;
  openMerged: (post: Post, companions: Post[]) => void;
  openLinkedPost: (post: Post) => void;
  openImage: (images: string[], index: number, placeholders?: string[]) => void;
}

interface FeedRowProps {
  entry: FeedEntry;
  /** The post with optimistic vote/save state applied. */
  shown: Post;
  guest: boolean;
  allowDownvote: boolean;
  swipe: SwipeConfig;
  haptics: boolean;
  compact: boolean;
  showSource: boolean;
  aiVerdict?: AiVerdict;
  showHumanChip: boolean;
  aiPending: boolean;
  actions: FeedRowActions;
}

/**
 * One list row: swipe-to-vote around a PostCard. Memo'd, with per-row stable
 * callbacks, so a vote or an AI verdict re-renders only the row it touches
 * (and PostCard's own memo holds).
 */
const FeedRow = React.memo(function FeedRow({
  entry,
  shown,
  guest,
  allowDownvote,
  swipe,
  haptics,
  compact,
  showSource,
  aiVerdict,
  showHumanChip,
  aiPending,
  actions,
}: FeedRowProps) {
  const post = entry.post;
  const companions = entry.companions;
  const onPress = useCallback(
    () => actions.open(post, companions.length),
    [actions, post, companions.length],
  );
  const onMenu = useCallback(() => actions.menu(post), [actions, post]);
  const onUpvote = useCallback(
    () => actions.vote(post, Vote.Up),
    [actions, post],
  );
  const onDownvote = useCallback(
    () => actions.vote(post, Vote.Down),
    [actions, post],
  );
  const onSave = useCallback(() => actions.save(post), [actions, post]);
  const onOpenMerged = useCallback(
    () => actions.openMerged(post, companions),
    [actions, post, companions],
  );
  return (
    <SwipeableVoteRow
      enabled={!guest}
      allowDownvote={allowDownvote}
      userVote={shown.userVote}
      saved={shown.saved}
      config={swipe}
      haptics={haptics}
      // D2: leave the left edge to the drawer's edge-open swipe.
      edgeBackInset={DRAWER_EDGE_WIDTH}
      onUpvote={onUpvote}
      onDownvote={onDownvote}
      onSave={onSave}
    >
      <PostCard
        post={shown}
        companions={companions}
        onPress={onPress}
        onLongPress={onMenu}
        onMore={onMenu}
        onOpenCommunity={actions.openCommunity}
        onOpenMerged={onOpenMerged}
        onOpenPost={actions.openLinkedPost}
        onOpenImage={actions.openImage}
        // Guests can't vote or save; instances without downvotes don't get one.
        onUpvote={guest ? undefined : onUpvote}
        onDownvote={guest || !allowDownvote ? undefined : onDownvote}
        onSave={guest ? undefined : onSave}
        compact={compact}
        showSource={showSource}
        aiVerdict={aiVerdict}
        showHumanChip={showHumanChip}
        aiPending={aiPending}
      />
    </SwipeableVoteRow>
  );
});

const styles = StyleSheet.create({
  fill: { flex: 1 },
  fab: {
    position: "absolute",
    right: 20,
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#000",
    shadowOpacity: 0.3,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 3 },
    elevation: 6,
  },
  headerTrailing: { flexDirection: "row", alignItems: "center" },
  chipRow: { paddingVertical: 6, alignItems: "center" },
  seriesChip: { maxWidth: 280 },
  footerRetry: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 18,
  },
  caughtUp: { textAlign: "center", paddingVertical: 24 },
  splitRow: { flex: 1, flexDirection: "row" },
  splitFeed: {
    width: 400,
    borderRightWidth: StyleSheet.hairlineWidth,
  },
  splitEmpty: { alignItems: "center", justifyContent: "center" },
  gated: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 32,
  },
  gatedBtn: { marginTop: 22 },
});
