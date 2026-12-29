import React, { useEffect, useRef, useState } from "react";
import {
  StyleSheet,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { FlashList, type FlashListRef } from "@shopify/flash-list";

import { useTheme } from "../../theme";
import { useReadableInsets } from "../../layout";
import { useSettings } from "../../SettingsContext";
import { announce } from "../../a11y";
import { useListStage } from "../../mediaStage";
import { GalleryGrid } from "../../components/GalleryGrid";
import { Reveal } from "../../components/Reveal";
import {
  EmptyView,
  ErrorView,
  ListSkeleton,
  SkeletonFeed,
} from "../../components/StateViews";
import type { FeedState } from "../../hooks";
import type { AiVerdict } from "../../../app/aiLens";
import type { FeedEntry } from "../../../app/crosspostCollapse";
import type { SwipeConfig } from "../../../app/settingsStore";
import { GatedContentError } from "../../../core/errors";
import type { SourceAdapter } from "../../../core/adapter";
import { originName, type JanusId } from "../../../core/ids";
import type { Community, Post } from "../../../core/model";
import { errorWantsRedditSignIn, feedErrorCopy } from "./feedErrors";
import { FeedRow, type FeedRowActions } from "./FeedRow";
import { useMarkReadOnScroll } from "./useMarkReadOnScroll";
import { GatedCommunityView } from "./GatedCommunityView";
import { ConnectivityEmptyView } from "./ConnectivityEmptyView";
import { isFeedConnectivityError } from "../../feedFailures";
import { connectivityEmptyCopy } from "../../../app/firstRunFeed";
import { FilteredEmptyView, type HiddenPosts } from "./FilteredEmptyView";
import { NewPostsPill } from "./NewPostsPill";
import { feedRowType, useImageLookahead } from "./useImageLookahead";
import { useScrollOdometer, useViewableCounter } from "../../useScrollOdometer";
import { useStatusBarReturn } from "../../useStatusBarReturn";
import { notePostsSeen } from "../../../app/usageStats";
import type { AdapterForEntity, ViewMode } from "./types";
import { hasHome } from "../../../core/adapter";
import { sourceCan } from "../../../core/capabilities";
import { isJobAd } from "../../../sources/hn/ids";

/** What each list row needs; read fresh every render (the rows are memo'd). */
export interface FeedListRows {
  entries: FeedEntry[];
  /** Optimistic posts, index-aligned with `entries` (also the grid's data). */
  galleryPosts: Post[];
  effectivePost: (p: Post) => Post;
  adapterForEntity: AdapterForEntity;
  allowDownvote: (p: Post) => boolean;
  swipe: SwipeConfig;
  haptics: boolean;
  compact: boolean;
  aiFeedVerdicts: Map<string, AiVerdict>;
  showHumanChip: boolean;
  isAiPending: (p: Post) => boolean;
  /** The stable, created-once row handlers. */
  actions: FeedRowActions;
  /** Rows re-render when this changes (votes, AI verdicts, selection). */
  extraData: unknown;
  /** The post open in the split view's detail pane (I4). */
  selectedId?: string;
}

export interface FeedBodyProps {
  feed: FeedState<Post>;
  viewMode: ViewMode;
  community: Community | null;
  communityAdapter: SourceAdapter | null;
  /** Full-screen error: the source label and the feed's lone adapter, if any. */
  sourceLabel: string;
  singleAdapter: SourceAdapter | null;
  onRedditSignIn: () => void;
  /** Hides the "can't reach" state (the offline path has its own). */
  offline: boolean;
  /** The Lemmy home, when the feed is Lemmy-only (guest All / Lemmy scope). */
  homeInstance?: string;
  /** How many Lemmy instances that Lemmy-only pool spans. */
  lemmyPoolSize?: number;
  /** "Try another instance" (opens the instance picker). */
  onTryAnotherInstance: () => void;
  /** Header/footer ELEMENTS shared by the grid and the list (never components). */
  listHeader: React.ReactElement | null;
  footer: React.ReactElement;
  bottomInset: number;
  showSource: boolean;
  gallery: {
    onPressPost: (post: Post) => void;
    onOpenReel: (post: Post, mediaIndex?: number) => void;
    followsReelSession: (id: string | undefined) => boolean;
    onLongPressPost: (post: Post) => void;
    onSwitchToList: () => void;
  };
  rows: FeedListRows;
  /** "You muted X": the empty list explains itself and offers Unmute. */
  muted: {
    ids: JanusId[];
    label: string;
    unmute: (ids: JanusId[], label: string) => void;
  };
  /** Posts loaded but a filter hid them all: why, and the way out. */
  hidden?: HiddenPosts;
  /**
   * The page-1 cache's swap gate: how far the list is scrolled, and whether
   * it was touched (see useFeedSwapGate).
   */
  engagement?: {
    onScroll: (e: NativeSyntheticEvent<NativeScrollEvent>) => void;
    onTouchStart: () => void;
  };
}

/**
 * The feed's body: the skeleton (matching the layout about to appear, G17),
 * the gated-community opt-in, the full-screen error, the gallery grid, or the
 * list.
 */
export function FeedBody({
  feed,
  viewMode,
  community,
  communityAdapter,
  sourceLabel,
  singleAdapter,
  onRedditSignIn,
  offline,
  homeInstance,
  lemmyPoolSize,
  onTryAnotherInstance,
  listHeader,
  footer,
  bottomInset,
  showSource,
  gallery,
  rows,
  muted,
  hidden,
  engagement,
}: FeedBodyProps): React.ReactElement {
  const t = useTheme();
  // A29: the skeleton turning into posts is silent for VoiceOver — say how
  // many arrived (once per load; refreshes keep the list on screen).
  const wasLoading = useRef(feed.loading);
  const loadedCount = rows.entries.length;
  useEffect(() => {
    const was = wasLoading.current;
    wasLoading.current = feed.loading;
    if (!was || feed.loading || loadedCount === 0) return;
    announce(`${loadedCount} ${loadedCount === 1 ? "post" : "posts"} loaded`);
  }, [feed.loading, loadedCount]);

  // Every loaded post is hidden: look a few pages further before saying so.
  // The list can't do it — FlashList never fires onEndReached for a list that
  // mounted empty — and useFeed's guard bounds the run (Reddit 429s). A muted
  // community has nothing to find.
  const isMuted = muted.ids.length > 0 && !!community;
  const allHidden = !!hidden?.by && !isMuted;
  const searching =
    allHidden && !feed.atEnd && !feed.morePaused && !feed.loadMoreError;
  const idle = !feed.loading && !feed.loadingMore && !feed.refreshing;
  const { items, loadMore } = feed;
  useEffect(() => {
    if (searching && idle) loadMore();
    // `items`: a page that loads and lands within one render never shows as
    // "not idle", but it always makes a new list.
  }, [searching, idle, items, loadMore]);

  // A quarantined/gated community returns a warning instead of a feed; the
  // user must accept before we can load it. Opt in, then refetch.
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

  // Retrying from the error screen is a refresh with nothing to keep on
  // screen: the skeleton, not "Nothing here yet".
  const waiting = feed.loading || (feed.refreshing && feed.items.length === 0);
  // Posts fade in over the skeleton, which stays under them until they're all
  // there: without it, the fade starts from an empty screen. The ones on disk
  // are there as the screen opens, with nothing to take over from.
  const [skeleton, setSkeleton] = useState(waiting);
  if (waiting && !skeleton) setSkeleton(true);
  const under = skeleton ? (
    <View
      style={StyleSheet.absoluteFill}
      pointerEvents="none"
      accessibilityElementsHidden={!waiting}
      importantForAccessibility={waiting ? "auto" : "no-hide-descendants"}
    >
      {/* G17: it matches the layout that's about to appear. */}
      {viewMode === "gallery" ? (
        <ListSkeleton variant="grid" />
      ) : (
        <SkeletonFeed />
      )}
    </View>
  ) : null;
  // First in a fragment here and below, so it's the same skeleton, mid-pulse.
  if (waiting) return <>{under}</>;
  const reveal = {
    // The page's own colour: they cover the skeleton, gaps and all.
    style: [styles.fill, { backgroundColor: t.colors.bg }],
    still: !skeleton,
    onShown: () => setSkeleton(false),
    onTouchStart: engagement?.onTouchStart,
  };
  if (gatedError && feed.items.length === 0) {
    return (
      <GatedCommunityView
        error={gatedError}
        onContinue={() => void acceptGated()}
      />
    );
  }
  if (feed.error && feed.items.length === 0) {
    // Simply unreachable (not refused, not broken): a neutral state with
    // Retry, and another instance for a Lemmy-only feed.
    const unreachable = connectivityEmptyCopy({
      isConnectivityError: isFeedConnectivityError(feed.error),
      offline,
      homeInstance,
      lemmyPoolSize,
      communityHost: community
        ? originName(communityAdapter ?? community)
        : undefined,
    });
    if (unreachable)
      return (
        <ConnectivityEmptyView
          copy={unreachable}
          onRetry={feed.refresh}
          onSwitchInstance={onTryAnotherInstance}
        />
      );
    return (
      <ErrorView
        error={feed.error}
        onRetry={feed.refresh}
        sourceLabel={sourceLabel}
        {...feedErrorCopy(feed.error, singleAdapter)}
        action={
          errorWantsRedditSignIn(feed.error, singleAdapter)
            ? {
                label: "Sign in to Reddit",
                onPress: onRedditSignIn,
              }
            : undefined
        }
      />
    );
  }
  // A fresh page 1 held over the cached one (the reader had scrolled):
  // "N new posts" floats over the list until tapped. `listGen` remounts the
  // list at the top whenever its content is replaced wholesale.
  const pending = feed.pendingCount ?? 0;
  const pill =
    pending > 0 && feed.applyPending ? (
      <NewPostsPill count={pending} onPress={feed.applyPending} />
    ) : null;
  // Why the list is empty, when it isn't simply an empty feed.
  const emptyReason = isMuted ? (
    <EmptyView
      icon="eye-off-outline"
      title={`You muted ${muted.label}`}
      detail="Its posts are hidden everywhere, including here."
      action={{
        label: "Unmute",
        onPress: () => muted.unmute(muted.ids, community.handle),
      }}
    />
  ) : allHidden && hidden?.by ? (
    <FilteredEmptyView
      hidden={{ ...hidden, by: hidden.by }}
      atEnd={feed.atEnd}
    />
  ) : null;
  if (viewMode === "gallery") {
    return (
      <>
        {under}
        <Reveal {...reveal}>
          <GalleryGrid
            key={`gen-${feed.listGen ?? 0}`}
            posts={rows.galleryPosts}
            onPressPost={gallery.onPressPost}
            onOpenReel={gallery.onOpenReel}
            followsReelSession={gallery.followsReelSession}
            onLongPressPost={gallery.onLongPressPost}
            onSwitchToList={gallery.onSwitchToList}
            // Its pump effect keys on this identity: pass feed.loadMore itself.
            onEndReached={feed.loadMore}
            loadingMore={feed.loadingMore || searching}
            atEnd={feed.atEnd}
            showSource={showSource}
            refreshing={feed.refreshing}
            onRefresh={feed.refresh}
            ListHeaderComponent={listHeader}
            ListFooterComponent={footer}
            emptyComponent={emptyReason}
            contentBottomInset={bottomInset}
            onScroll={engagement?.onScroll}
            listKey={feed.firstPageGen}
          />
          {pill}
        </Reveal>
      </>
    );
  }
  return (
    <>
      {under}
      <Reveal {...reveal}>
        <FeedList
          key={`gen-${feed.listGen ?? 0}`}
          feed={feed}
          rows={rows}
          showSource={showSource}
          listHeader={listHeader}
          footer={footer}
          bottomInset={bottomInset}
          onScroll={engagement?.onScroll}
          emptyComponent={
            searching || (allHidden && !idle) ? (
              <ListSkeleton count={3} />
            ) : (
              (emptyReason ?? (
                <EmptyView
                  title="Nothing here yet"
                  detail="This feed has no posts."
                />
              ))
            )
          }
        />
        {pill}
      </Reveal>
    </>
  );
}

/**
 * The list layout: a real FlashList of memo'd FeedRows. `renderItem` stays an
 * inline arrow (fresh each render, reading the latest row inputs) while
 * `extraData` tells FlashList when rows must re-render.
 */
export function FeedList({
  feed,
  rows,
  showSource,
  listHeader,
  footer,
  bottomInset,
  emptyComponent,
  onScroll,
}: {
  feed: FeedState<Post>;
  rows: FeedListRows;
  showSource: boolean;
  listHeader: React.ReactElement | null;
  footer: React.ReactElement;
  bottomInset: number;
  emptyComponent: React.ReactElement;
  onScroll?: (e: NativeSyntheticEvent<NativeScrollEvent>) => void;
}) {
  const t = useTheme();
  // A single column on a wide window keeps a readable width (I7); a split
  // feed column is narrower than that already.
  const readable = useReadableInsets();
  // Clips pause when their card scrolls away (ui/mediaStage.ts).
  const stage = useListStage(rows.entries, (e: FeedEntry) => e.post.id);
  // "Your Janus": distance scrolled + posts that actually came into view.
  const odometer = useScrollOdometer("feed", onScroll);
  const markPassed = useMarkReadOnScroll(
    useSettings().settings.markReadOnScroll,
    rows.entries,
  );
  const countSeen = useViewableCounter<FeedEntry>(
    (e) => e.post.id,
    (e) => notePostsSeen(e.post.source),
    markPassed,
  );
  const lookAhead = useImageLookahead(rows.entries, rows.compact);
  const listRef = useRef<FlashListRef<FeedEntry>>(null);
  const statusBarReturn = useStatusBarReturn(listRef, feed.firstPageGen);
  return (
    <FlashList
      ref={listRef}
      {...statusBarReturn}
      data={rows.entries}
      keyExtractor={(e) => e.post.id}
      // A guest's row (Hacker News beside your accounts) has no swipe around
      // its card: reused for one that has, the card would be built all over.
      getItemType={({ post }) => {
        const type = feedRowType(post, rows.compact);
        const { isGuest } = rows.adapterForEntity(post).account;
        return isGuest || isJobAd(post) ? `guest-${type}` : type;
      }}
      renderItem={({ item, index }) => {
        const post = item.post;
        const shown = rows.galleryPosts[index] ?? rows.effectivePost(post);
        const owner = rows.adapterForEntity(post);
        const guest = owner.account.isGuest || isJobAd(post);
        return (
          <FeedRow
            entry={item}
            shown={shown}
            guest={guest}
            canSave={hasHome(owner)}
            allowDownvote={
              sourceCan(owner.capabilities, "downvote") &&
              rows.allowDownvote(post)
            }
            swipe={rows.swipe}
            haptics={rows.haptics}
            compact={rows.compact}
            showSource={showSource}
            aiVerdict={rows.aiFeedVerdicts.get(post.id)}
            showHumanChip={rows.showHumanChip}
            aiPending={rows.isAiPending(post)}
            actions={rows.actions}
            selected={rows.selectedId === post.id}
          />
        );
      }}
      extraData={rows.extraData}
      viewabilityConfigCallbackPairs={stage}
      // FlashList v2 keeps the visible content anchored by default (a
      // chat-list behavior). In a feed it can strand a phantom offset
      // between rows when an early card grows during mount (image/companion
      // strip arriving), leaving a blank band until the user scrolls.
      maintainVisibleContentPosition={{ disabled: true }}
      ListHeaderComponent={listHeader}
      ListEmptyComponent={emptyComponent}
      onEndReached={feed.loadMore}
      onEndReachedThreshold={0.6}
      onScroll={odometer.onScroll}
      scrollEventThrottle={odometer.scrollEventThrottle}
      viewabilityConfig={SEEN_VIEWABILITY}
      onViewableItemsChanged={({ viewableItems }) => {
        countSeen(viewableItems);
        lookAhead(viewableItems);
      }}
      refreshing={feed.refreshing}
      onRefresh={feed.refresh}
      contentContainerStyle={{
        paddingTop: t.spacing.xs,
        paddingBottom: bottomInset,
        paddingHorizontal: readable.paddingHorizontal,
      }}
      ListFooterComponent={footer}
    />
  );
}

/** A post counts as seen once half of it has been on screen for 250 ms. */
const SEEN_VIEWABILITY = {
  itemVisiblePercentThreshold: 50,
  minimumViewTime: 250,
};

const styles = StyleSheet.create({
  fill: { flex: 1 },
});
