import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  StyleSheet,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
} from "react-native";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";
import { FlashList, type FlashListRef } from "@shopify/flash-list";
import type { Post, MediaItem } from "../../core/model";
import { radius, useTheme } from "../theme";
import { useSettings } from "../SettingsContext";
import { isHttpUrl } from "../links";
import { spokenQuantity } from "../format";
import { a11yActionProps } from "../a11y";
import { originKeyOf } from "../drawerData";
import { playHaptic } from "../haptics";
import { useOffline } from "../hooks";
import { isPackedPost } from "../../app/offlinePack";
import { usePackImage } from "../usePackImage";
import { useScrollOdometer, useViewableCounter } from "../useScrollOdometer";
import { notePostsSeen } from "../../app/usageStats";
import { NotInPack, NOT_IN_PACK_LABEL } from "./NotInPack";
import {
  gridSource,
  isGifMedia,
  isMediaPost,
  measureAspectOnLoad,
  mediaAspectRatio,
  targetPixels,
} from "../mediaSize";
import { subscribeReelActive } from "../reelSession";
import { PressableScale } from "./PressableScale";
import { JText } from "./JText";
import { EmptyView, ListSkeleton } from "./StateViews";

export { isMediaPost } from "../mediaSize";

/** One grid cell: a media post, drawn from its first image/video. */
export interface GalleryCell {
  post: Post;
  /** The media the cell draws (the post's first image, gallery item or video). */
  media: MediaItem;
  /** Stable per post (one cell per post). */
  key: string;
  /** Images + videos in the post (≥2 shows the stack badge). */
  count: number;
}

/** Full-resolution image URLs for a post, for the in-app viewer. */
export function postImageUrls(post: Post): string[] {
  return post.media
    .filter((m) => m.kind === "image" || m.kind === "gallery")
    .map((m) => (isHttpUrl(m.url) ? m.url : m.thumbnailUrl))
    .filter((u): u is string => isHttpUrl(u));
}

function clampRatio(r?: number): number {
  if (!r || !Number.isFinite(r)) return 1;
  return Math.min(Math.max(r, 0.55), 2.0);
}

function isVisual(m: MediaItem): boolean {
  return m.kind === "image" || m.kind === "gallery" || m.kind === "video";
}

/**
 * Pure: one cell per media post (link/article posts excluded — see
 * {@link isMediaPost}), keyed by post id, drawn from the first visual media.
 * A video with no poster still gets a cell (a dark play tile with its title).
 */
export function galleryCells(posts: Post[]): GalleryCell[] {
  const cells: GalleryCell[] = [];
  const seen = new Set<string>();
  for (const post of posts) {
    if (seen.has(post.id) || !isMediaPost(post)) continue;
    const visual = post.media.filter(isVisual);
    const media = visual[0];
    if (!media) continue;
    seen.add(post.id);
    cells.push({ post, media, key: post.id, count: visual.length });
  }
  return cells;
}

// Grid geometry: 2pt outer padding + 2pt per-cell padding = 4pt gutters.
const OUTER = 2;
const CELL_PAD = 2;
/** Target column width; columns = clamp(round(width / 180), 2, 5). */
const COLUMN_TARGET = 180;

/** Pure: column count for a measured grid width (2 on phone, 3–5 on iPad). */
export function columnsFor(width: number): number {
  if (!width || width <= 0) return 2;
  return Math.min(5, Math.max(2, Math.round(width / COLUMN_TARGET)));
}

/** Pure: the drawn image width (pt) of one cell. */
export function cellImageWidth(width: number, columns: number): number {
  return Math.max(0, (width - 2 * OUTER) / columns - 2 * CELL_PAD);
}

/** Below this many cells, ask the feed for more without waiting for a scroll. */
const SPARSE_ROWS = 6;
/** Bound on back-to-back automatic loads for a sparse feed. */
const MAX_PUMPS = 3;

/**
 * A masonry image grid over the feed, Photos/Apollo-style: one image-only cell
 * per media post, sharp sized renditions with the cached thumbnail as a
 * progressive placeholder, corner badges (stack count, GIF/play, source dot),
 * blur that follows Settings, press feedback and long-press actions.
 *
 * Columns come from the MEASURED width (iPad split view's feed pane isn't the
 * window), and cell heights are deterministic from that width × the media
 * aspect ratio, so there's no relayout jank waiting on image loads.
 *
 * Every prop beyond the original set is optional with a safe default.
 */
export function GalleryGrid({
  posts,
  onPressPost,
  onOpenImage,
  onOpenReel,
  onLongPressPost,
  onSwitchToList,
  onEndReached,
  refreshing,
  onRefresh,
  loadingMore = false,
  atEnd = false,
  showSource = false,
  followReel = true,
  followsReelSession,
  ListHeaderComponent,
  ListFooterComponent,
  contentBottomInset = 24,
}: {
  posts: Post[];
  onPressPost: (post: Post) => void;
  /** Open the in-app viewer at the tapped post. Falls back to onPressPost. */
  onOpenImage?: (images: string[], index: number) => void;
  /**
   * Open the immersive reel at the tapped post (and media index — always 0
   * from the grid). Preferred over onOpenImage when provided.
   */
  onOpenReel?: (post: Post, mediaIndex?: number) => void;
  /** Long-press a cell (the post action sheet). Medium haptic fires first. */
  onLongPressPost?: (post: Post) => void;
  /** Empty-state action: "Show as list". Omitted = no action button. */
  onSwitchToList?: () => void;
  onEndReached: () => void;
  refreshing: boolean;
  onRefresh: () => void;
  /** A page load is in flight (gates the sparse-feed auto-load). */
  loadingMore?: boolean;
  /** The feed has no more pages (stops the sparse-feed auto-load). */
  atEnd?: boolean;
  /** Mixed-source feed: draw a Reddit/Lemmy dot on each cell. */
  showSource?: boolean;
  /** Scroll to the post the reel last showed (default true). */
  followReel?: boolean;
  /**
   * Which Reel to follow: called with the reporting Reel's session id. With
   * two feeds mounted (root + a pushed Community), each grid follows only the
   * Reel it opened. Omitted = follow any Reel.
   */
  followsReelSession?: (sessionId: string | undefined) => boolean;
  ListHeaderComponent?: React.ComponentType | React.ReactElement | null;
  ListFooterComponent?: React.ComponentType | React.ReactElement | null;
  contentBottomInset?: number;
}) {
  const { settings } = useSettings();
  const offline = useOffline();
  const { width: winW } = useWindowDimensions();
  // Window width until measured: right on phones, corrected by onLayout in
  // iPad split view (where the feed pane is narrower than the window).
  const [measured, setMeasured] = useState(0);
  const width = measured || winW;
  const columns = columnsFor(width);
  const imgW = cellImageWidth(width, columns);
  const targetPx = targetPixels(imgW);
  const cells = useMemo(() => galleryCells(posts), [posts]);
  const listRef = useRef<FlashListRef<GalleryCell>>(null);
  // "Your Janus": distance scrolled + posts that came into view.
  const odometer = useScrollOdometer("gallery");
  const countSeen = useViewableCounter<GalleryCell>(
    (c) => c.post.id,
    (c) => notePostsSeen(c.post.source),
  );
  // Heights stay deterministic: each cell's ratio (post data, else one
  // measured on an earlier load) is decided once per mount and never changes
  // under a laid-out cell when a measurement lands.
  const ratios = useRef(new Map<string, number | undefined>());
  const ratioFor = (c: GalleryCell): number | undefined => {
    if (!ratios.current.has(c.key))
      ratios.current.set(c.key, mediaAspectRatio(c.media));
    return ratios.current.get(c.key);
  };

  const onLayout = useCallback((e: LayoutChangeEvent) => {
    const w = Math.round(e.nativeEvent.layout.width);
    if (w > 0) setMeasured((prev) => (prev === w ? prev : w));
  }, []);

  // --- Sparse feeds: a 25-post page with 2 images gives 2 cells, and a short
  // grid never scrolls far enough to fire onEndReached. Pump a few pages.
  const pumps = useRef(0);
  const pumpedAt = useRef(-1);
  const prevLen = useRef(posts.length);
  const prevLoading = useRef(loadingMore);
  useEffect(() => {
    if (posts.length < prevLen.current) {
      // Refreshed (or switched feeds): start over.
      pumps.current = 0;
      pumpedAt.current = -1;
    }
    prevLen.current = posts.length;
    if (prevLoading.current && !loadingMore) pumpedAt.current = -1;
    prevLoading.current = loadingMore;
    if (posts.length === 0 || atEnd || loadingMore || refreshing) return;
    if (cells.length >= columns * SPARSE_ROWS) return;
    if (pumps.current >= MAX_PUMPS || pumpedAt.current === posts.length) return;
    pumps.current += 1;
    pumpedAt.current = posts.length;
    onEndReached();
  }, [
    posts.length,
    cells.length,
    columns,
    atEnd,
    loadingMore,
    refreshing,
    onEndReached,
  ]);

  // --- Follow the reel: closing it lands on the last post you viewed.
  const cellsRef = useRef(cells);
  cellsRef.current = cells;
  const followsRef = useRef(followsReelSession);
  followsRef.current = followsReelSession;
  useEffect(() => {
    if (!followReel) return undefined;
    return subscribeReelActive((postId, sessionId) => {
      if (!postId) return;
      if (followsRef.current && !followsRef.current(sessionId)) return;
      const index = cellsRef.current.findIndex((c) => c.post.id === postId);
      if (index < 0) return;
      try {
        void listRef.current
          ?.scrollToIndex({ index, viewPosition: 0.35, animated: false })
          ?.catch?.(() => {});
      } catch {
        /* list not laid out yet */
      }
    });
  }, [followReel]);

  const open = useCallback(
    (post: Post) => {
      if (onOpenReel) {
        onOpenReel(post, 0);
      } else if (onOpenImage) {
        const imgs = postImageUrls(post);
        if (imgs.length) onOpenImage(imgs, 0);
        else onPressPost(post);
      } else {
        onPressPost(post);
      }
    },
    [onOpenReel, onOpenImage, onPressPost],
  );

  const longPress = useMemo(
    () =>
      onLongPressPost
        ? (post: Post) => {
            playHaptic("medium");
            onLongPressPost(post);
          }
        : undefined,
    [onLongPressPost],
  );

  const blurNsfw = settings.blurNsfw && !settings.revealNsfwInReel;
  const blurSpoilers = settings.blurSpoilers;

  const empty =
    loadingMore || refreshing ? (
      <ListSkeleton variant="grid" />
    ) : (
      <EmptyView
        icon="images-outline"
        title="No images in this feed"
        detail="Posts here are mostly text and links."
        action={
          onSwitchToList
            ? { label: "Show as list", onPress: onSwitchToList }
            : undefined
        }
      />
    );

  return (
    <View style={styles.fill} onLayout={onLayout} testID="gallery-grid">
      <FlashList
        // Column count is structural for masonry: remount on change.
        key={`cols-${columns}`}
        ref={listRef}
        data={cells}
        numColumns={columns}
        masonry
        keyExtractor={(c) => c.key}
        getItemType={(c) =>
          c.media.kind === "video" && !c.media.thumbnailUrl ? "tile" : "img"
        }
        renderItem={({ item }) => {
          const obscured =
            (item.post.isNSFW && blurNsfw) ||
            (item.post.isSpoiler && blurSpoilers);
          return (
            <GalleryCellView
              cell={item}
              width={imgW}
              height={imgW / clampRatio(ratioFor(item))}
              targetPx={targetPx}
              offline={offline}
              obscured={!!obscured}
              showSource={showSource}
              onPress={open}
              onLongPress={longPress}
              onOpenPost={onPressPost}
              onMore={onLongPressPost}
            />
          );
        }}
        onEndReached={onEndReached}
        onEndReachedThreshold={1.5}
        onScroll={odometer.onScroll}
        scrollEventThrottle={odometer.scrollEventThrottle}
        viewabilityConfig={SEEN_VIEWABILITY}
        onViewableItemsChanged={({ viewableItems }) => countSeen(viewableItems)}
        refreshing={refreshing}
        onRefresh={onRefresh}
        maintainVisibleContentPosition={{ disabled: true }}
        ListHeaderComponent={ListHeaderComponent}
        ListEmptyComponent={empty}
        ListFooterComponent={cells.length ? ListFooterComponent : null}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{
          padding: OUTER,
          paddingBottom: contentBottomInset,
        }}
      />
    </View>
  );
}

function kindWord(media: MediaItem): string {
  if (media.kind === "video") return media.isGif ? "gif" : "video";
  return isGifMedia(media) ? "gif" : "image";
}

const GalleryCellView = React.memo(function GalleryCellView({
  cell,
  width,
  height,
  targetPx,
  offline,
  obscured,
  showSource,
  onPress,
  onLongPress,
  onOpenPost,
  onMore,
}: {
  cell: GalleryCell;
  width: number;
  height: number;
  targetPx: number;
  offline: boolean;
  obscured: boolean;
  showSource: boolean;
  onPress: (post: Post) => void;
  onLongPress?: (post: Post) => void;
  /** VoiceOver "Open comments": the post itself (the tap opens media). */
  onOpenPost?: (post: Post) => void;
  /** VoiceOver "More actions": the post menu (no haptic). */
  onMore?: (post: Post) => void;
}) {
  const t = useTheme();
  const { post, media, count } = cell;
  const src = gridSource(media, targetPx, {
    offline,
    packed: offline && isPackedPost(post.id),
  });
  // Offline: the pack's files, then the image cache, then "Not in your pack".
  const packImg = usePackImage(src?.uri, src?.placeholder);
  const kind = kindWord(media);
  const animated = kind === "gif" || kind === "video";
  const obscureLabel = post.isNSFW ? "NSFW" : "SPOILER";

  const label =
    `${obscured ? `${post.isNSFW ? "NSFW" : "Spoiler"} ` : ""}${kind} post: ${post.title}. ` +
    `${post.community.handle}` +
    `${count > 1 ? `, ${count} ${media.kind === "video" ? "items" : "images"}` : ""}` +
    `${post.scoreHidden ? "" : `, ${spokenQuantity(post.score, "point")}`}` +
    // The corner dot is colour-only; say the source.
    `${
      showSource
        ? `, on ${originKeyOf({
            source: post.source,
            instance: post.instance,
            handle: post.community.handle,
          })}`
        : ""
    }` +
    (packImg.missing ? `. ${NOT_IN_PACK_LABEL}` : "");
  const actions = [
    ...(onOpenPost ? [{ name: "openPost", label: "Open comments" }] : []),
    ...(onMore ? [{ name: "more", label: "More actions" }] : []),
  ];

  return (
    <PressableScale
      onPress={() => onPress(post)}
      onLongPress={onLongPress ? () => onLongPress(post) : undefined}
      delayLongPress={300}
      accessibilityRole="button"
      accessibilityLabel={label}
      testID="gallery-cell"
      accessibilityHint="Opens full screen."
      {...a11yActionProps(actions, (name) => {
        if (name === "openPost") onOpenPost?.(post);
        else if (name === "more") onMore?.(post);
      })}
      style={styles.cell}
    >
      {src && packImg.missing ? (
        <NotInPack
          compact={width < 120}
          style={{ width, height, borderRadius: t.radius.sm }}
          testID={`gallery-missing-${cell.key}`}
        />
      ) : src ? (
        <Image
          source={{ uri: packImg.uri }}
          // expo-image never blurs the placeholder: an obscured cell gets
          // none, so a sharp thumbnail can't show while (or if) the blurred
          // source loads.
          placeholder={
            !obscured && packImg.placeholder
              ? { uri: packImg.placeholder }
              : undefined
          }
          onError={packImg.onError}
          placeholderContentFit="cover"
          style={{
            width,
            height,
            borderRadius: t.radius.sm,
            backgroundColor: t.colors.skeleton,
          }}
          contentFit="cover"
          onLoad={measureAspectOnLoad(media)}
          recyclingKey={cell.key}
          testID={`gallery-img-${cell.key}`}
          blurRadius={obscured ? 50 : 0}
          cachePolicy="memory-disk"
          transition={120}
        />
      ) : (
        // A video with no poster: a dark play tile with its title.
        <View
          style={[
            styles.tile,
            {
              width,
              height,
              borderRadius: t.radius.sm,
              backgroundColor: t.colors.bgElevated,
              borderColor: t.colors.border,
              padding: t.spacing.sm,
            },
          ]}
        >
          <Ionicons
            name="play-circle"
            size={32}
            color={t.colors.textSecondary}
          />
          <JText
            variant="small"
            tone="secondary"
            numberOfLines={2}
            style={styles.tileTitle}
          >
            {post.title}
          </JText>
        </View>
      )}

      {obscured && !packImg.missing ? (
        <View style={styles.center} pointerEvents="none">
          <View
            style={[
              styles.chip,
              {
                backgroundColor: t.colors.mediaScrim,
                borderRadius: t.radius.sm,
              },
            ]}
          >
            <Ionicons name="eye-off" size={12} color={t.colors.onMedia} />
            <JText variant="micro" tone="onMedia" style={styles.chipText}>
              {obscureLabel}
            </JText>
          </View>
        </View>
      ) : null}

      {count > 1 ? (
        <View
          style={[
            styles.badge,
            styles.topLeft,
            { backgroundColor: t.colors.mediaScrim, borderRadius: t.radius.sm },
          ]}
          pointerEvents="none"
        >
          <Ionicons name="copy-outline" size={11} color={t.colors.onMedia} />
          <JText variant="micro" tone="onMedia" style={styles.badgeCount}>
            {count}
          </JText>
        </View>
      ) : null}

      {animated && src ? (
        <View
          style={[
            styles.badge,
            styles.bottomLeft,
            { backgroundColor: t.colors.mediaScrim, borderRadius: t.radius.sm },
          ]}
          pointerEvents="none"
        >
          {kind === "gif" ? (
            <JText variant="micro" tone="onMedia" style={styles.gifText}>
              GIF
            </JText>
          ) : (
            <Ionicons name="play" size={12} color={t.colors.onMedia} />
          )}
        </View>
      ) : null}

      {showSource ? (
        <View
          style={[
            styles.sourceDot,
            {
              backgroundColor:
                post.source === "reddit" ? t.colors.reddit : t.colors.lemmy,
              borderColor: t.colors.onMedia,
            },
          ]}
          pointerEvents="none"
          testID={`gallery-source-${post.source}`}
        />
      ) : null}
    </PressableScale>
  );
});

const INSET = CELL_PAD + 6;

/** A cell counts as seen once half of it has been on screen for 250 ms. */
const SEEN_VIEWABILITY = {
  itemVisiblePercentThreshold: 50,
  minimumViewTime: 250,
};

const styles = StyleSheet.create({
  fill: { flex: 1 },
  cell: { padding: CELL_PAD },
  tile: {
    alignItems: "center",
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
  },
  tileTitle: { marginTop: 6, textAlign: "center" },
  center: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
  },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  chipText: { marginLeft: 4, letterSpacing: 0.5 },
  badge: {
    position: "absolute",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    minWidth: 24,
    minHeight: 20,
    paddingHorizontal: 5,
  },
  topLeft: { top: INSET, left: INSET },
  bottomLeft: { bottom: INSET, left: INSET },
  badgeCount: { marginLeft: 3 },
  gifText: { letterSpacing: 0.5 },
  sourceDot: {
    position: "absolute",
    right: INSET,
    bottom: INSET,
    width: 8,
    height: 8,
    borderRadius: radius.pill,
    borderWidth: 1,
  },
});
