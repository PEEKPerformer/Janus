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
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { Image } from "expo-image";
import { useVideoPlayer, VideoView } from "expo-video";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { Ionicons } from "@expo/vector-icons";
import {
  FlashList,
  type FlashListRef,
  type ViewToken,
} from "@shopify/flash-list";
import type { Post, MediaItem } from "../../core/model";
import { radius, useTheme } from "../theme";
import { sourceTint } from "../sourceLook";
import { useSettings } from "../SettingsContext";
import { blursNsfw, revealsNsfwInReel } from "../../app/settingsStore";
import { isHttpUrl } from "../links";
import { spokenQuantity } from "../format";
import { a11yActionProps } from "../a11y";
import { originKeyOf } from "../drawerData";
import { playHaptic } from "../haptics";
import { useOffline } from "../hooks";
import { isPackedPost } from "../../app/offlinePack";
import { usePackImage } from "../usePackImage";
import { useScrollOdometer, useViewableCounter } from "../useScrollOdometer";
import { useStatusBarReturn } from "../useStatusBarReturn";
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
import { DURATION, useReduceMotion } from "../motion";
import {
  SILENT_MIXING,
  usePlayThroughHandBack,
  useReelOpen,
} from "../mediaAudio";
import { useMediaFocused } from "../mediaStage";
import { useLowPowerMode } from "../useLowPowerMode";
import { useDataSaver, usePictureSaving } from "../dataSaver";
import {
  autoPreviewAllowed,
  maxPlayingFor,
  pickPlaying,
  previewSource,
  type PlaybackCandidate,
  type PreviewSource,
} from "../galleryPlayback";
import { PressableScale } from "./PressableScale";
import { videoSource } from "./VideoSurface";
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

/** FlashList's own draw distance, for when extra requests aren't welcome. */
const NEAR_DRAW = 250;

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
 * Live previews (ui/galleryPlayback.ts): of the GIF/video cells on screen,
 * the 2–3 nearest the viewport's centre animate — a GIF via expo-image, a
 * video as a muted loop — fading in over the poster once the first frame is
 * up; a cell that leaves that set (or is recycled for another post) unmounts
 * its player. GIFs loop like they do in the feed; video previews follow
 * Settings → Autoplay videos. Reduce Motion, Low Power Mode, the data saver
 * and an open Reel keep every cell a still; offline, only packed GIFs move. VoiceOver gets a
 * Play/Pause preview action on each animatable cell.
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
  emptyComponent,
  contentBottomInset = 24,
  onScroll,
  listKey,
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
  /** Replaces "No images in this feed" (e.g. your filters hid every post). */
  emptyComponent?: React.ReactElement | null;
  contentBottomInset?: number;
  onScroll?: (e: NativeSyntheticEvent<NativeScrollEvent>) => void;
  /** Changes when `posts` starts over: forgets the status-bar return. */
  listKey?: unknown;
}) {
  const { settings } = useSettings();
  const offline = useOffline();
  const { width: winW, height: winH } = useWindowDimensions();
  // Window width until measured: right on phones, corrected by onLayout in
  // iPad split view (where the feed pane is narrower than the window).
  const [measured, setMeasured] = useState(0);
  const width = measured || winW;
  const columns = columnsFor(width);
  const imgW = cellImageWidth(width, columns);
  const targetPx = targetPixels(imgW);
  const cells = useMemo(() => galleryCells(posts), [posts]);
  const listRef = useRef<FlashListRef<GalleryCell>>(null);
  const statusBarReturn = useStatusBarReturn(listRef, listKey);
  // "Your Janus": distance scrolled + posts that came into view.
  const odometer = useScrollOdometer("gallery", onScroll);
  const countSeen = useViewableCounter<GalleryCell>(
    (c) => c.post.id,
    (c) => notePostsSeen(c.post.source),
  );
  const countSeenRef = useRef(countSeen);
  countSeenRef.current = countSeen;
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

  const blurNsfw = blursNsfw(settings) && !revealsNsfwInReel(settings);
  const blurSpoilers = settings.blurSpoilers;
  const isObscured = (c: GalleryCell) =>
    (c.post.isNSFW && blurNsfw) || (c.post.isSpoiler && blurSpoilers);

  // --- Live previews: which on-screen cells animate.
  const reduceMotion = useReduceMotion();
  const lowPower = useLowPowerMode();
  // Offline, what moves is a packed GIF, and that's already here.
  const dataSaver = useDataSaver() && !offline;
  // Another screen in front of the grid counts as the Reel does: with a post
  // opened from the Reel, the grid is two screens down.
  const covered = !useMediaFocused();
  const reelOpen = useReelOpen() || covered;
  const gate = {
    reduceMotion,
    lowPower,
    dataSaver,
    reelOpen,
    autoplayVideo: settings.autoplayVideo,
  };
  const maxPlaying = maxPlayingFor(columns);
  const [playing, setPlaying] = useState<readonly string[]>(NONE);
  // VoiceOver's Play/Pause preview: the user's word beats the automatic pick.
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  const viewableRef = useRef<ViewToken<GalleryCell>[]>([]);
  const pickRef = useRef<() => void>(() => {});
  pickRef.current = () => {
    const list = listRef.current;
    let viewTop = 0;
    let viewH = 0;
    try {
      viewTop =
        (list?.getAbsoluteLastScrollOffset?.() ?? 0) -
        (list?.getFirstItemOffset?.() ?? 0);
      viewH = list?.getWindowSize?.().height ?? 0;
    } catch {
      /* not laid out yet */
    }
    const candidates: PlaybackCandidate[] = [];
    for (const v of viewableRef.current) {
      const c = v.item;
      if (!c || v.index == null || isObscured(c)) continue;
      const src = previewSource(c.media, {
        offline,
        packed: offline && isPackedPost(c.post.id),
      });
      if (!src || !autoPreviewAllowed(src.kind, gate)) continue;
      let layout: { y: number; height: number } | undefined;
      try {
        layout = list?.getLayout?.(v.index);
      } catch {
        layout = undefined;
      }
      // No layout (tests, first pass): list order stands in for position.
      candidates.push(
        layout && viewH > 0
          ? { key: c.key, top: layout.y, height: layout.height }
          : { key: c.key, top: v.index, height: 0 },
      );
    }
    const usesLayout = viewH > 0 && candidates.some((c) => c.height > 0);
    // Without layouts, the middle of the visible run is the centre.
    const tops = candidates.map((c) => c.top).sort((a, b) => a - b);
    const next = usesLayout
      ? pickPlaying(candidates, viewTop, viewH, maxPlaying)
      : pickPlaying(
          candidates,
          tops[Math.floor((tops.length - 1) / 2)] ?? 0,
          0,
          maxPlaying,
        );
    setPlaying((prev) => (sameKeys(prev, next) ? prev : next));
  };
  // Gates changing (Reduce Motion, Low Power, data saver, the Reel, Settings,
  // offline, blur) re-pick from what's on screen now.
  useEffect(() => {
    pickRef.current();
  }, [
    reduceMotion,
    lowPower,
    dataSaver,
    reelOpen,
    settings.autoplayVideo,
    offline,
    blurNsfw,
    blurSpoilers,
    maxPlaying,
  ]);
  const viewabilityPairs = useRef([
    {
      viewabilityConfig: SEEN_VIEWABILITY,
      onViewableItemsChanged: ({
        viewableItems,
      }: {
        viewableItems: ViewToken<GalleryCell>[];
      }) => countSeenRef.current(viewableItems),
    },
    {
      viewabilityConfig: PLAY_VIEWABILITY,
      onViewableItemsChanged: ({
        viewableItems,
      }: {
        viewableItems: ViewToken<GalleryCell>[];
      }) => {
        viewableRef.current = viewableItems;
        pickRef.current();
      },
    },
  ]).current;
  const togglePreview = useCallback((key: string, play: boolean) => {
    setOverrides((o) => ({ ...o, [key]: play }));
  }, []);
  const playingSet = useMemo(() => new Set(playing), [playing]);

  const empty =
    loadingMore || refreshing ? (
      <ListSkeleton variant="grid" />
    ) : (
      (emptyComponent ?? (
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
      ))
    );
  // An empty grid still offers the next page (the sparse-feed pump gives up
  // after a few); its own copy covers loading and the end of the feed.
  const showFooter = cells.length > 0 || !(atEnd || loadingMore || refreshing);

  return (
    <View style={styles.fill} onLayout={onLayout} testID="gallery-grid">
      <FlashList
        // Column count is structural for masonry: remount on change.
        key={`cols-${columns}`}
        ref={listRef}
        data={cells}
        numColumns={columns}
        masonry
        // The grid is all pictures, and a cell asks for its own when it
        // mounts: mount a screen ahead, so a flick lands on images. (Cells
        // off screen are stills; only viewable ones ever play.)
        drawDistance={offline || lowPower || dataSaver ? NEAR_DRAW : winH}
        keyExtractor={(c) => c.key}
        getItemType={(c) =>
          c.media.kind === "video" && !c.media.thumbnailUrl ? "tile" : "img"
        }
        renderItem={({ item }) => {
          const obscured = isObscured(item);
          const override = overrides[item.key];
          // The Reel covering the grid trumps even a VoiceOver "play".
          const animate = !reelOpen && (override ?? playingSet.has(item.key));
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
              animate={animate}
              onTogglePreview={togglePreview}
            />
          );
        }}
        extraData={`${playing.join(",")}|${JSON.stringify(overrides)}|${reelOpen}`}
        onEndReached={onEndReached}
        onEndReachedThreshold={1.5}
        onScroll={odometer.onScroll}
        scrollEventThrottle={odometer.scrollEventThrottle}
        viewabilityConfigCallbackPairs={viewabilityPairs}
        {...statusBarReturn}
        onMomentumScrollEnd={(e) => {
          statusBarReturn.onMomentumScrollEnd(e);
          pickRef.current();
        }}
        refreshing={refreshing}
        onRefresh={onRefresh}
        maintainVisibleContentPosition={{ disabled: true }}
        ListHeaderComponent={ListHeaderComponent}
        ListEmptyComponent={empty}
        ListFooterComponent={showFooter ? ListFooterComponent : null}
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
  // "GIF", not "gif": VoiceOver spells the capitalised form out.
  if (media.kind === "video") return media.isGif ? "GIF" : "video";
  return isGifMedia(media) ? "GIF" : "image";
}

const NONE: readonly string[] = [];

function sameKeys(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((k) => set.has(k));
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
  animate = false,
  onTogglePreview,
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
  /** This cell is one of the few animating right now. */
  animate?: boolean;
  /** VoiceOver Play/Pause preview. */
  onTogglePreview?: (key: string, play: boolean) => void;
}) {
  const t = useTheme();
  const { post, media, count } = cell;
  const src = gridSource(media, targetPx, {
    offline,
    packed: offline && isPackedPost(post.id),
    saving: usePictureSaving(cell.key),
  });
  // Offline: the pack's files, then the image cache, then "Not in your pack".
  const packImg = usePackImage(src?.uri, src?.placeholder, src?.other);
  const kind = kindWord(media);
  const animated = kind === "GIF" || kind === "video";
  const preview = obscured
    ? undefined
    : previewSource(media, {
        offline,
        packed: offline && isPackedPost(post.id),
      });
  const showPreview = !!preview && animate && !packImg.missing;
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
    ...(preview && onTogglePreview && !packImg.missing
      ? [
          animate
            ? { name: "pausePreview", label: "Pause preview" }
            : { name: "playPreview", label: "Play preview" },
        ]
      : []),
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
        else if (name === "playPreview") onTogglePreview?.(cell.key, true);
        else if (name === "pausePreview") onTogglePreview?.(cell.key, false);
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
          // The poster is a still even when its file animates: motion is
          // the preview layer's job, capped and gated.
          autoplay={false}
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

      {showPreview && preview ? (
        <CellPreview
          // Keyed by post: a recycled cell never shows (or keeps alive) the
          // previous post's player.
          key={`${cell.key}|${preview.uri}`}
          preview={preview}
          width={width}
          height={height}
          radius={t.radius.sm}
        />
      ) : null}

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
          {kind === "GIF" ? (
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
              backgroundColor: sourceTint(t.colors, post.source),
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

/**
 * The animated layer over a cell's poster: transparent until the first frame
 * is on screen, then a short fade (motion.ts DURATION.fade), so a slow GIF or
 * buffering clip never flashes black or shifts the layout.
 */
function CellPreview({
  preview,
  width,
  height,
  radius: r,
}: {
  preview: PreviewSource;
  width: number;
  height: number;
  radius: number;
}) {
  const opacity = useSharedValue(0);
  const fade = useAnimatedStyle(() => ({ opacity: opacity.value }));
  const onReady = useCallback(() => {
    opacity.value = withTiming(1, { duration: DURATION.fade });
  }, [opacity]);
  return (
    <Animated.View
      pointerEvents="none"
      style={[styles.preview, { width, height, borderRadius: r }, fade]}
      testID={`gallery-preview-${preview.kind}`}
    >
      {preview.kind === "gif" ? (
        <Image
          source={{ uri: preview.uri }}
          autoplay
          style={{ width, height }}
          contentFit="cover"
          cachePolicy="memory-disk"
          onDisplay={onReady}
          accessible={false}
        />
      ) : (
        <PreviewVideo
          uri={preview.uri}
          width={width}
          height={height}
          onReady={onReady}
        />
      )}
    </Animated.View>
  );
}

/** A muted, looping, chrome-less clip; released when it unmounts. */
function PreviewVideo({
  uri,
  width,
  height,
  onReady,
}: {
  uri: string;
  width: number;
  height: number;
  onReady: () => void;
}) {
  const player = useVideoPlayer(videoSource(uri), (p) => {
    p.muted = true;
    p.loop = true;
    // Never interrupts the user's music, never keeps the screen awake.
    p.audioMixingMode = SILENT_MIXING;
    p.keepScreenOnWhilePlaying = false;
    // A preview needn't buffer far ahead (data + memory).
    p.bufferOptions = { preferredForwardBufferDuration: 3 };
    p.play();
  });
  usePlayThroughHandBack(player, true);
  return (
    <VideoView
      player={player}
      style={{ width, height }}
      contentFit="cover"
      nativeControls={false}
      fullscreenOptions={{ enable: false }}
      allowsPictureInPicture={false}
      onFirstFrameRender={onReady}
    />
  );
}

const INSET = CELL_PAD + 6;

/** A cell counts as seen once half of it has been on screen for 250 ms. */
const SEEN_VIEWABILITY = {
  itemVisiblePercentThreshold: 50,
  minimumViewTime: 250,
};

/**
 * A cell may preview once 60% of it has been on screen for 150 ms: a fling
 * past it never starts a player.
 */
const PLAY_VIEWABILITY = {
  itemVisiblePercentThreshold: 60,
  minimumViewTime: 150,
};

const styles = StyleSheet.create({
  fill: { flex: 1 },
  cell: { padding: CELL_PAD },
  preview: {
    position: "absolute",
    top: CELL_PAD,
    left: CELL_PAD,
    overflow: "hidden",
  },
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
