import React, { useCallback, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useAdapters } from "../AdapterContext";
import { useOffline } from "../hooks";
import { useTheme } from "../theme";
import { Banner } from "../components/Banner";
import { PackingStrip } from "./feed/PackingStrip";
import { ActionSheet } from "../components/ActionSheet";
import { LemmyInstanceModal } from "../components/LemmyInstanceModal";
import { EmptyView } from "../components/StateViews";
import { useOfferGalleryMode } from "../useOfferGalleryMode";
import { hideFromFeeds, isHiddenFromFeeds } from "../postState";
import { useSettings } from "../SettingsContext";
import { PaneWidth, useLayout } from "../layout";
import { sourceCan } from "../../core/capabilities";
import { communityKey } from "../../core/ids";
import type { Post } from "../../core/model";

import type { FeedProps } from "./feed/types";
import { FEED_ROUTE_CAPS, feedRouteOf } from "./feed/feedRoute";
import { deriveFeedLabels } from "./feed/feedLabels";
import { buildFeedMoreItems } from "./feed/moreMenu";
import { useFeedSelection } from "./feed/useFeedSelection";
import { useFirstRun } from "./feed/useFirstRun";
import { useFeedSource } from "./feed/useFeedSource";
import { useFeedDrawer } from "./feed/useFeedDrawer";
import { useSplitDetail } from "./feed/useSplitDetail";
import { useFeedSidebar } from "./feed/useFeedSidebar";
import { useFeedSort } from "./feed/useFeedSort";
import { useFeedViewMode } from "./feed/useFeedViewMode";
import { useSwipeBack } from "./feed/useSwipeBack";
import { useFeedData } from "./feed/useFeedData";
import {
  useFeedCacheSync,
  useFeedReturn,
  useFeedSwapGate,
} from "./feed/useFeedCache";
import { useCommunityFollow } from "./feed/useCommunityFollow";
import { useDownvotePermissions } from "./feed/useDownvotePermissions";
import { useFeedLocalStores } from "./feed/useFeedLocalStores";
import { useFlairFilter } from "./feed/useFlairFilter";
import { useFollowedSeries } from "./feed/useFollowedSeries";
import { useVisibleEntries } from "./feed/useVisibleEntries";
import { useFeedAiLens } from "./feed/useFeedAiLens";
import { useVoteOverlay } from "./feed/useVoteOverlay";
import { useOutboxDrain } from "./feed/useOutboxDrain";
import { useApprovalReminder, usePromoSlot } from "./feed/usePromoSlot";
import { useMuteActions } from "./feed/useMuteActions";
import { useMultiredditPicker } from "./feed/useMultiredditPicker";
import { usePostMenu } from "./feed/usePostMenu";
import { useFeedRowActions } from "./feed/useFeedRowActions";
import { useReelBridge } from "./feed/useReelBridge";
import { useFailureBanner } from "./feed/useFailureBanner";
import { useRefreshFailure } from "./feed/useRefreshFailure";
import { useSteadyHeader } from "./feed/useSteadyHeader";
import { useHeldNews } from "./feed/useHeldNews";
import { FeedHeader } from "./feed/FeedHeader";
import { FailureStrip } from "./feed/FailureStrip";
import { PromoSlot } from "./feed/PromoSlot";
import { FlairChips, SeriesChips } from "./feed/FeedChips";
import { FeedFooter } from "./feed/FeedFooter";
import { FeedBody } from "./feed/FeedBody";
import { SplitDetailPane } from "./feed/SplitDetailPane";
import { ComposeA11yButton, ComposeFab } from "./feed/ComposeFab";
import { FeedDrawerHost, FeedEdgePan } from "./feed/FeedDrawerHost";
import { offlineStripMessage } from "../planeCopy";
import { filterByFlair } from "../flairFilter";
import { communityMuteIdsFor, isFiltered } from "../postFilters";
import { cardKey } from "../../app/crosspostCollapse";
import { isPostSeen } from "../../app/seenPosts";
import { useInboxDigest } from "../InboxPollerService";
import { InboxDigestCard } from "../components/InboxDigestCard";
import { hasHome } from "../../core/adapter";

/**
 * The feed: the root "Feed" route (drawer, scopes, promos) and a pushed
 * "Community" route (back chevron, one community) share this screen. Every
 * route difference lives in `FEED_ROUTE_CAPS`; the concerns live in
 * `./feed/*`. This component only wires them together.
 *
 * Hook ORDER is deliberate: it keeps every effect in its historical mount
 * order — selection (records the visit), drawer motion, sort reset → snap,
 * view mode, the feed fetch, follow, downvote probe, local stores, flair, AI
 * Lens, outbox, approval check, post-menu tip, Reel channel/session, gallery
 * offer. Two FeedScreens are often mounted at once (root + a pushed
 * Community); each hook documents what it keeps per instance vs shares.
 *
 * Layout by window class (`../layout`):
 * - compact (phones, narrow iPad windows): one column, overlay drawer.
 * - medium: [feed column | post pane]; the overlay drawer.
 * - expanded: [sidebar | feed column | post pane] (the sidebar can be hidden).
 * The header, offline strip and compose FAB live in the feed column (I2/I3).
 */
export function FeedScreen({ navigation, route }: FeedProps) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { settings, set } = useSettings();
  const layout = useLayout();
  const ctx = useAdapters();
  const { manager, adapters, feedScope, adapterForEntity, requestLogin } = ctx;
  // Onboarding's state: the guest starter home and the promo gating.
  const firstRun = useFirstRun();

  // X2: root feed vs a pushed Community screen — every difference in caps.
  const { kind: routeKind, community: routeCommunity } = feedRouteOf(route);
  const caps = FEED_ROUTE_CAPS[routeKind];
  const sel = useFeedSelection({
    routeCommunity,
    defaultFeed: settings.defaultFeed,
    adapterForEntity,
    groups: ctx.groupsLoaded ? ctx.groups : undefined,
  });
  const { community, multi } = sel;
  // The adapter pool this selection reads from, and what derives from it
  // (incl. a guest's starter home: `feedGroup` is what the feed reads).
  const src = useFeedSource(
    sel,
    ctx,
    firstRun.choices.picks,
    settings.hackerNews && settings.hackerNewsInAll,
  );
  const { communityAdapter, effectiveMode, activePool, poolKey } = src;
  // The root feed's drawer. Called on both routes (identical hook structure).
  const drawer = useFeedDrawer({ navigation, ownAccount: src.ownAccount });

  // Sort + time window and their sheets; its reset runs before view mode's.
  const sort = useFeedSort({
    feedSorts: src.feedSorts,
    community,
    resetKeys: {
      feedScope,
      effectiveMode,
      communityId: community ? communityKey(community.id) : undefined,
      multiId: multi?.id,
      groupId: src.feedGroup?.id,
    },
    settings,
  });
  // List vs gallery (G10) + card density; the ⋯ Layout choice writes them.
  const view = useFeedViewMode({
    community,
    // The selected group, not a guest's starter home (that one IS home).
    feedKey: multi
      ? `multi:${multi.id}`
      : sel.group
        ? `group:${sel.group.id}`
        : undefined,
    postLayout: settings.postLayout,
    defaultFeedView: settings.defaultFeedView,
    homeFeedView: settings.homeFeedView,
    set,
  });
  useSwipeBack({
    navigation,
    hasBack: caps.hasBack,
    viewMode: view.viewMode,
    communityAdapter,
    swipe: settings.swipe,
  });
  // Opening a post: the iPad detail pane, or a pushed Post screen. The grid
  // takes the whole width, so gallery mode pushes (I13).
  const { splitView, detailPost, detailCompanions, openPost } = useSplitDetail({
    navigation,
    splitViewSetting: settings.splitView,
    routeKey: route.key,
    paneHidden: view.viewMode === "gallery",
  });
  // iPad expanded: the drawer as a persistent sidebar (I17).
  const sidebar = useFeedSidebar({
    caps,
    layoutClass: layout.cls,
    hidden: settings.sidebarHidden,
    set,
    drawerOpen: drawer.open,
    closeDrawer: drawer.onOpenChange,
  });
  const [moreOpen, setMoreOpen] = useState(false);
  // "Try another instance" from the can't-reach state.
  const [instancePickerOpen, setInstancePickerOpen] = useState(false);

  // Offline = the pack IS the feed: same cards, same gallery mode, same repost
  // collapse — just paged from disk. Flipping back online refetches live.
  const offline = useOffline();
  // Page 1 paints from disk; a fresh page swaps in only while nobody's
  // reading (at the top, focused) — else it waits behind "N new posts".
  const swapGate = useFeedSwapGate(navigation, view.viewMode);
  const feed = useFeedData({
    ...sel,
    ...src,
    group: src.feedGroup,
    offline,
    sort: sort.sort,
    timeWindow: sort.timeWindow,
    feedScope,
    accountVersion: ctx.accountVersion,
    feedMix: settings.feedMix,
    manager,
    reddit: adapters.reddit,
    canSwap: swapGate.canSwap,
    // Called when a page lands, so `flair` (below) is there by then.
    wouldShow: (p) =>
      !isHiddenFromFeeds(p) &&
      !isFiltered(p, settings) &&
      !(settings.hideSeenPosts && isPostSeen(p)) &&
      filterByFlair([p], flair.activeFlair).length > 0,
    cardKeyOf: (p) => cardKey(p, settings.collapseCrossNetwork),
  });
  useFeedReturn({ navigation, rearm: swapGate.rearm, catchUp: feed.catchUp });
  const labels = deriveFeedLabels({ ...sel, ...src, feedScope });

  const follow = useCommunityFollow(community, communityAdapter);
  const allowDownvote = useDownvotePermissions(activePool, poolKey);
  const { seenReady } = useFeedLocalStores();
  const flair = useFlairFilter(community, feed.items);
  const series = useFollowedSeries({
    community,
    communityAdapter,
    adapterForEntity,
    items: feed.items,
    openPost,
  });
  // Client-side filters (mutes, keywords, NSFW, hide-seen, flair), then the
  // cross-network repost collapse.
  const { feedEntries, hiddenBy } = useVisibleEntries({
    items: feed.items,
    generation: feed.firstPageGen,
    lemmyAccounts: manager
      .signedInAdapters()
      .flatMap((a) => (a.source === "lemmy" ? [a.instance] : []))
      .join(","),
    filters: settings.filters,
    hideNsfw: settings.hideNsfw,
    hideSeenPosts: settings.hideSeenPosts,
    collapseCrossNetwork: settings.collapseCrossNetwork,
    seenReady,
    community,
    activeFlair: flair.activeFlair,
  });
  // AI Lens in the feed: verdict chips + "ahead" prefetch, owner-scoped.
  const ai = useFeedAiLens({
    feedEntries,
    offline,
    adapterForEntity,
    defaultCommentSort: settings.defaultCommentSort,
    rememberCommunitySort: settings.rememberCommunitySort,
    navigation,
  });
  // Your votes and saves, wherever you made them (rows, grid and Reel).
  const votes = useVoteOverlay(adapterForEntity);
  // Plane mode: flush the outbox on reconnect (and on mount/focus).
  useOutboxDrain({ offline, adapterForEntity, navigation });
  // The AI Lens approval reminder (root only; checked once on mount).
  const approval = useApprovalReminder(caps);
  const mutes = useMuteActions({ filters: settings.filters, set });
  // Second-stage sheet: pick which multireddit to add a community to.
  const multiPicker = useMultiredditPicker(adapters.reddit);
  // A post, and the copies folded into its card.
  const cardOf = (p: Post): Post[] => [
    p,
    ...(feedEntries.find((e) => e.post.id === p.id)?.companions ?? []),
  ];
  // Long-press context menu over a post (retires the shared long-press tip).
  const menu = usePostMenu({
    adapterForEntity,
    reddit: adapters.reddit,
    muteCommunity: mutes.muteCommunity,
    muteUser: mutes.muteUser,
    openMultiPicker: multiPicker.openMultiPicker,
    allowDownvote,
    openAuthor: (p) =>
      navigation.navigate("Profile", {
        userId: p.author.id,
        source: p.source,
        handle: p.author.handle,
      }),
    cardOf,
    hidePost: (p) => hideFromFeeds(cardOf(p)),
    showsVotes: view.viewMode === "list",
  });

  // ── Row + reel wiring ────────────────────────────────────────────────────
  // One handler object for every row, created once (memo'd rows hold, X7).
  const rowActions = useFeedRowActions({
    navigation,
    community,
    openPost,
    swipeVotePost: votes.swipeVotePost,
    swipeSavePost: votes.swipeSavePost,
    openMenu: menu.openMenu,
  });
  // What the grid and the reel show: the collapsed feed with your votes and
  // saves applied (G6).
  const galleryPosts = useMemo(
    () => feedEntries.map((e) => votes.effectivePost(e.post)),
    [feedEntries, votes.version],
  );
  // This feed's own live Reel session (per instance).
  const reel = useReelBridge({
    galleryPosts,
    loadMore: feed.loadMore,
    allowDownvote,
    adapterForEntity,
    cardOf,
    navigation,
  });
  // "Mostly images here" → offer the gallery once per community (G12).
  const { applyView } = view;
  const acceptGalleryOffer = useCallback(
    () => applyView("gallery"),
    [applyView],
  );
  const galleryOffer = useOfferGalleryMode({
    communityId: community?.id,
    viewMode: view.viewMode,
    posts: galleryPosts,
    onAccept: acceptGalleryOffer,
  });
  // Sources that failed while the rest loaded: a quiet, dismissible strip.
  const failureBanner = useFailureBanner({
    failures: feed.partialFailures,
    offline,
    items: feed.items,
  });
  // A refresh that failed outright, over posts that are still there: a toast.
  useRefreshFailure({
    error: feed.refreshError,
    // Quietly: a pull-to-refresh spinner started from here would shove a
    // scrolled list down, then cut it back to page 1.
    retry: () => {
      swapGate.rearm();
      return feed.refreshQuietly?.();
    },
    navigation,
  });
  // At most one promo card (root-only, except the gallery offer).
  const promo = usePromoSlot({
    caps,
    scope: feedScope,
    oneCommunity: !!community || !!multi,
    approvalReady: approval.approvalReady,
    galleryOfferVisible: galleryOffer.visible,
    redditIsGuest: adapters.reddit.account.isGuest,
    longPressTipSeen: menu.longPressTipSeen,
    firstRun,
  });
  // Re-arm the swap gate per list; write votes into the cached page.
  useFeedCacheSync({
    cacheKey: feed.cacheKey,
    listGen: feed.listGen,
    loading: feed.loading,
    gate: swapGate,
    viewerVersion: votes.version,
  });

  // ── ⋯ menu (X3/X6) ───────────────────────────────────────────────────────
  const communityMuteIds = communityMuteIdsFor(settings.filters, community);
  const moreItems = buildFeedMoreItems({
    ...sel,
    ...src,
    ...follow,
    ...mutes,
    caps,
    reddit: adapters.reddit,
    openMultiPicker: multiPicker.openMultiPicker,
    layout: view.layout,
    chooseLayout: view.chooseLayout,
    hideSeenPosts: settings.hideSeenPosts,
    toggleHideSeen: () => set((s) => ({ hideSeenPosts: !s.hideSeenPosts })),
    targetLabel: labels.targetLabel,
    communityMuteIds,
    navigation,
  });

  // ── List header (X3) ─────────────────────────────────────────────────────
  // Everything above the list scrolls away with it: the partial-failure
  // strip, ONE promo card, then the series/flair chips. `null` when empty.
  // None of it may move the list while it's being read (useSteadyHeader).
  const failureStrip = failureBanner.visible ? (
    <FailureStrip
      message={failureBanner.message}
      redditGuestBlocked={failureBanner.redditGuestBlocked}
      count={failureBanner.count}
      onSignIn={() => requestLogin("reddit")}
      onRetry={feed.refresh}
      onDismiss={failureBanner.dismiss}
    />
  ) : null;
  // "While you were away" (InboxPollerService): root feed only; it takes the
  // promo slot while it shows, so there's still one card at most.
  const inboxDigest = useInboxDigest();
  const openDigest = (target: "inbox" | "messages") => {
    inboxDigest?.dismissDigest();
    navigation.navigate(target === "messages" ? "Messages" : "Inbox");
  };
  const digestCard =
    caps.rootPromos && inboxDigest?.digest ? (
      <InboxDigestCard
        digest={inboxDigest.digest}
        onOpen={openDigest}
        onDismiss={inboxDigest.dismissDigest}
      />
    ) : null;
  const promoCard = digestCard ? null : promo.kind ? (
    <PromoSlot
      kind={promo.kind}
      navigation={navigation}
      onDismissApproval={approval.dismissApproval}
      galleryOffer={galleryOffer}
      onDismissHero={promo.dismissHero}
      onSignInReddit={() => requestLogin("reddit")}
    />
  ) : null;
  const seriesRow =
    series.followedHere.length > 0 ? (
      <SeriesChips
        series={series.followedHere}
        openingId={series.openingSeries}
        onOpen={series.openSeries}
      />
    ) : null;
  const flairRow =
    flair.flairChips.length > 0 ? (
      <FlairChips
        chips={flair.flairChips}
        active={flair.activeFlair}
        onSelect={flair.setActiveFlair}
      />
    ) : null;
  const part = (key: string, node: React.ReactElement | null) =>
    node && { key, node };
  const header = useSteadyHeader(swapGate, [
    part("failures", failureStrip),
    part("digest", digestCard),
    part(`promo-${promo.kind}`, promoCard),
    part("series", seriesRow),
    part("flair", flairRow),
  ]);
  // News that has to wait for the top is told in a toast meanwhile.
  useHeldNews({
    held: header.held,
    failureMessage: failureBanner.message,
    digest: inboxDigest?.digest ?? null,
    openDigest,
    listKey: feed.firstPageGen,
    offset: swapGate.offset,
  });
  const listHeader =
    header.parts.length > 0 ? (
      // The grid's tiles would butt against a strip; the list's cards carry
      // their own top margin.
      <View
        testID="feed-list-header"
        onLayout={header.onLayout}
        style={
          view.viewMode === "gallery"
            ? { marginBottom: t.spacing.sm }
            : undefined
        }
      >
        {header.parts.map((p) => (
          <React.Fragment key={p.key}>{p.node}</React.Fragment>
        ))}
      </View>
    ) : null;

  // Rows re-render when these change (votes, AI verdicts); the memo'd rows
  // skip everything else.
  const { aiFeedVerdicts, aiFeedTick } = ai;
  // I4: the row whose post fills the detail pane is marked.
  const selectedId = splitView ? detailPost?.id : undefined;
  const rowExtra = useMemo(
    () => ({
      viewerVersion: votes.version,
      aiFeedVerdicts,
      aiFeedTick,
      selectedId,
    }),
    [votes.version, aiFeedVerdicts, aiFeedTick, selectedId],
  );

  // Compose is available when signed in to at least one source. A community-
  // scoped feed preselects that community (if the user can post there).
  // In a Hacker News section it would post anywhere but there, so it's not.
  const canCompose =
    (adapters.reddit.account.isGuest === false ||
      ctx.lemmyAdapters.some((a) => !a.account.isGuest)) &&
    (!communityAdapter || sourceCan(communityAdapter.capabilities, "post"));
  const composePreset =
    community && hasHome(communityAdapter!) ? community : undefined;
  // X22: room under the last card for the compose FAB (56pt + 20pt offset).
  const bottomInset = insets.bottom + (canCompose ? 96 : 24);

  const body = (
    <FeedBody
      feed={feed}
      viewMode={view.viewMode}
      community={community}
      communityAdapter={communityAdapter}
      sourceLabel={labels.sourceLabel}
      singleAdapter={src.singleAdapter}
      onRedditSignIn={() => requestLogin("reddit")}
      offline={offline}
      homeInstance={
        !community &&
        !multi &&
        !src.feedGroup &&
        activePool.length > 0 &&
        activePool.every((a) => a.source === "lemmy")
          ? manager.defaultLemmy
          : undefined
      }
      lemmyPoolSize={activePool.length}
      onTryAnotherInstance={() => setInstancePickerOpen(true)}
      listHeader={listHeader}
      // An element of a stable type, never an inline component (a fresh
      // component type per render would remount the footer every time).
      footer={
        <FeedFooter
          loadingMore={feed.loadingMore}
          loadMoreError={feed.loadMoreError}
          atEnd={feed.atEnd}
          hasItems={feedEntries.length > 0}
          onRetry={feed.loadMoreNow ?? feed.loadMore}
        />
      }
      bottomInset={bottomInset}
      showSource={src.multiOrigin || !!src.feedGroup}
      gallery={{
        onPressPost: openPost,
        onOpenReel: reel.openReel,
        followsReelSession: reel.followsReelSession,
        onLongPressPost: menu.openMenu,
        onSwitchToList: () => applyView("list"),
      }}
      rows={{
        entries: feedEntries,
        galleryPosts,
        effectivePost: votes.effectivePost,
        adapterForEntity,
        allowDownvote,
        swipe: settings.swipe,
        haptics: settings.haptics,
        compact: view.density === "compact",
        aiFeedVerdicts,
        showHumanChip: ai.aiPolicy.showHuman,
        isAiPending: ai.isPending,
        actions: rowActions,
        extraData: rowExtra,
        selectedId,
      }}
      muted={{
        ids: communityMuteIds,
        label: labels.targetLabel,
        unmute: mutes.unmuteCommunity,
      }}
      hidden={{
        by: hiddenBy,
        flair: flair.activeFlair,
        showRead: () => set({ hideSeenPosts: false }),
        clearFlair: () => flair.setActiveFlair(null),
        editFilters: () =>
          navigation.navigate("SettingsPage", { page: "filters" }),
        editNsfw: () =>
          navigation.navigate("SettingsPage", {
            page: "sensitive",
            highlight: "Hide NSFW posts",
          }),
      }}
      engagement={swapGate}
    />
  );

  // A custom feed with nobody in it has nothing to load, or to say but this.
  const emptyGroup = sel.group?.members.length === 0 ? sel.group : undefined;

  // ── Layout ───────────────────────────────────────────────────────────────
  // [sidebar?] [feed column: header, offline strip, body, compose FAB]
  // [post pane?], then the sheets and — root only, unless the sidebar shows —
  // the overlay drawer, last.
  const openCompose = () =>
    navigation.navigate(
      "Compose",
      composePreset ? { presetCommunity: composePreset } : undefined,
    );
  // The column's width, for what renders inside it (readable insets, images).
  const columnW = splitView
    ? layout.feedW
    : sidebar.shown
      ? layout.width - layout.sidebarW
      : undefined;
  // A1: the overlay drawer is modal, but `accessibilityViewIsModal` only hides
  // its own siblings — hide the feed underneath from VoiceOver explicitly.
  const coveredByDrawer = caps.hasDrawer && !sidebar.shown && drawer.open;
  return (
    <View style={[styles.fill, { backgroundColor: t.colors.bg }]}>
      <View
        style={styles.row}
        accessibilityElementsHidden={coveredByDrawer}
        importantForAccessibility={
          coveredByDrawer ? "no-hide-descendants" : "auto"
        }
        testID="feed-layout"
      >
        {sidebar.shown ? (
          <FeedDrawerHost
            variant="sidebar"
            width={layout.sidebarW}
            focusSearchNonce={sidebar.searchNonce}
            drawer={drawer}
            selection={sel}
            groups={ctx.groups}
            effectiveMode={effectiveMode}
          />
        ) : null}
        <PaneWidth width={columnW}>
          <View
            style={
              splitView
                ? [
                    styles.splitFeed,
                    { width: layout.feedW, borderRightColor: t.colors.border },
                  ]
                : styles.fill
            }
            testID="feed-column"
          >
            <FeedHeader
              caps={caps}
              navigation={navigation}
              community={community}
              multi={multi}
              title={labels.targetLabel}
              subtitle={labels.headerSubtitle}
              subtitleA11y={labels.headerSubtitleSpoken}
              sortLabel={sort.label}
              sortA11yLabel={sort.a11yLabel}
              onOpenSort={
                src.feedSorts.length > 1 ? sort.sortSheet.open : undefined
              }
              showFollow={follow.canFollow && !follow.following}
              onFollow={() => void follow.toggleFollow()}
              showInbox={!community && manager.signedInAdapters().length > 0}
              onMore={() => setMoreOpen(true)}
              onOpenDrawer={drawer.openDrawer}
              onOpenDrawerSearch={
                sidebar.shown ? sidebar.focusSearch : drawer.openDrawerSearch
              }
              sidebar={
                sidebar.available
                  ? { shown: sidebar.shown, onToggle: sidebar.toggle }
                  : undefined
              }
              titleRef={drawer.returnFocusRef}
            />
            {offline ? (
              <Banner
                compact
                tone="info"
                icon="airplane"
                message={offlineStripMessage(feed.offlineFrom)}
                onPress={() => navigation.navigate("PlaneMode")}
                testID="feed-offline"
              />
            ) : (
              <PackingStrip onPress={() => navigation.navigate("PlaneMode")} />
            )}
            {/* A27: VoiceOver reaches Compose before the endless list. */}
            {canCompose ? <ComposeA11yButton onPress={openCompose} /> : null}
            <FeedEdgePan
              enabled={caps.hasDrawer && !sidebar.shown}
              gesture={drawer.motion.edgePan}
            >
              <View style={styles.fill}>
                {emptyGroup ? (
                  <EmptyView
                    title="No communities yet"
                    detail="Add some from Reddit and any Lemmy instance."
                    icon="albums-outline"
                    action={{
                      label: "Add communities",
                      onPress: () => drawer.nav.editGroup(emptyGroup.id),
                    }}
                  />
                ) : (
                  body
                )}
              </View>
            </FeedEdgePan>
            {canCompose ? (
              <ComposeFab
                bottom={insets.bottom + 20}
                onPress={openCompose}
                hiddenFromAccessibility
              />
            ) : null}
          </View>
        </PaneWidth>
        {splitView ? (
          <SplitDetailPane
            navigation={navigation}
            detailPost={detailPost}
            companions={detailCompanions}
          />
        ) : null}
      </View>
      <ActionSheet
        visible={!!menu.menuPost}
        title={menu.menuPost?.title}
        items={menu.items}
        onClose={menu.closeMenu}
      />
      <ActionSheet
        visible={!!multiPicker.multiPick}
        title={multiPicker.multiPick?.title}
        items={multiPicker.multiPick?.items ?? []}
        onClose={multiPicker.closeMultiPicker}
      />
      <ActionSheet
        visible={sort.sortSheet.visible}
        title="Sort by"
        items={sort.sortSheet.items}
        onClose={sort.sortSheet.close}
      />
      <ActionSheet
        visible={sort.windowSheet.visible}
        title={sort.windowSheet.title}
        items={sort.windowSheet.items}
        onClose={sort.windowSheet.close}
        onDismissed={sort.windowSheet.onDismissed}
      />
      <ActionSheet
        visible={moreOpen}
        title={labels.targetLabel}
        items={moreItems}
        onClose={() => setMoreOpen(false)}
      />
      {instancePickerOpen ? (
        <LemmyInstanceModal
          current={ctx.lemmyInstance}
          onSelect={(instance) => {
            setInstancePickerOpen(false);
            ctx.changeLemmyInstance(instance);
          }}
          onClose={() => setInstancePickerOpen(false)}
        />
      ) : null}
      {!caps.hasDrawer || sidebar.shown ? null : (
        <FeedDrawerHost
          drawer={drawer}
          selection={sel}
          groups={ctx.groups}
          effectiveMode={effectiveMode}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  row: { flex: 1, flexDirection: "row" },
  splitFeed: { borderRightWidth: StyleSheet.hairlineWidth },
});
