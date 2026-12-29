import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";
import { useVideoPlayer } from "expo-video";
import { StatusBar } from "expo-status-bar";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";

import type { RootStackParamList } from "../types";
import type { Post } from "../../core/model";
import { MEDIA_BLACK } from "../mediaColors";
import { radius, readableOn, spacing, useTheme, withAlpha } from "../theme";
import { useAdapters } from "../AdapterContext";
import { useSettings } from "../SettingsContext";
import {
  blursNsfw,
  revealsNsfwInReel,
  type JanusSettings,
} from "../../app/settingsStore";
import {
  compactNumber,
  relativeTime,
  spokenCount,
  spokenRelativeTime,
} from "../format";
import { SPRING, useReduceMotion } from "../motion";
import {
  enterReelAudio,
  REEL_MIXING,
  SILENT_MIXING,
  setReelMuted,
  useReelMuted,
} from "../mediaAudio";
import { announce, useFocusWhen, useScreenReader } from "../a11y";
import { isHttpUrl, postShareUrl } from "../links";
import { isAnimatedImage } from "../imageUrls";
import { shareImage, saveImageToLibrary } from "../shareMedia";
import { playHaptic } from "../haptics";
import { gridSource, isMediaPost, targetPixels } from "../mediaSize";
import { nameBesideOrigin, originKeyOf } from "../drawerData";
import {
  getReelSession,
  mergeReelList,
  reportReelActive,
  useReelSessionPosts,
} from "../reelSession";
import {
  toggleSavePost,
  useViewerPostsVersion,
  voteOnPost,
} from "../postState";
import {
  viewerStateOf as effective,
  type PostViewerState,
} from "../../app/viewerPosts";
import { Vote } from "../../core/vote";
import { markSeen } from "../../app/seenPosts";
import { cellImageWidth, columnsFor } from "../components/GalleryGrid";
import { useDataSaver, usePictureSaving } from "../dataSaver";
import { useOffline } from "../hooks";
import { usePackImage } from "../usePackImage";
import { isPackedPost } from "../../app/offlinePack";
import { VideoSurface, videoSource } from "../components/VideoSurface";
import { ZoomableImage } from "../components/ZoomableImage";
import { IconButton } from "../components/IconButton";
import { PressableScale } from "../components/PressableScale";
import { JText } from "../components/JText";
import { MediaCaption } from "../components/MediaCaption";
import { showToast, ToastHost } from "../components/Toast";
import { noteUsage } from "../../app/usageStats";
import { useScrollOdometer } from "../useScrollOdometer";
import { useScreenFocused } from "./post/useLiveThread";
import { sourceFill as fillOf, sourceIcon, sourceTint } from "../sourceLook";
import { shareLink } from "../present";

type Props = NativeStackScreenProps<RootStackParamList, "Reel">;

/** Legibility shadow under onMedia text drawn straight onto media. */
const TEXT_SHADOW = withAlpha(MEDIA_BLACK, 0.75);
/** Pull past the top this far (pt) to close. */
const PULL_TO_CLOSE = 80;
/** The strip of the left edge that swipes the Reel away (pt). */
const EDGE_WIDTH = 28;
/** Swiped this far (pt) or this fast (pt/s), letting go closes. */
const EDGE_CLOSE_DX = 100;
const EDGE_CLOSE_VX = 700;
/** More slides than this show "3 / 20" instead of a row of dots. */
const MAX_DOTS = 12;
const EMPTY: Post[] = [];
/** The rail's backing while the media is zoomed (denser than mediaScrim). */
const RAIL_SCRIM_ZOOMED = withAlpha(MEDIA_BLACK, 0.7);

/**
 * A single playable slide. A reel post can mix several images and videos (a
 * Reddit gallery, a Lemmy single image, a Reddit-hosted video). We keep the
 * source's own media order so a gallery reads left-to-right as posted.
 */
export interface ReelSlide {
  type: "image" | "video";
  uri: string;
  /** A video's other rendition (its mp4), for when `uri` won't play. */
  fallbackUri?: string;
  /** Video poster, or the image's cached low-res copy (shown while decoding). */
  poster?: string;
  /** Silent looping clip (Reddit gif-as-mp4): muted, no transport controls. */
  isGif?: boolean;
  /** What the poster wrote about this one (see MediaItem). */
  caption?: string;
  linkUrl?: string;
  alt?: string;
  isNSFW: boolean;
  isSpoiler: boolean;
}

/**
 * Source-agnostic: turn any Post's media into playable reel slides. Link and
 * article posts have none — their preview image is decoration, not content.
 * `posterPx`: use the rendition sized for a box that wide as the poster (the
 * one the grid has cached) rather than the source's smallest. `from` says
 * whether that has to come out of the Plane-mode pack (see gridSource).
 */
export function reelSlides(
  post: Post,
  posterPx?: number,
  from: { offline?: boolean; packed?: boolean; saving?: boolean } = {},
): ReelSlide[] {
  if (!isMediaPost(post)) return [];
  const slides: ReelSlide[] = [];
  for (const m of post.media) {
    const sized = posterPx ? gridSource(m, posterPx, from) : undefined;
    const thumb = posterPx
      ? sized?.uri
      : isHttpUrl(m.thumbnailUrl)
        ? m.thumbnailUrl
        : undefined;
    const words = { caption: m.caption, linkUrl: m.linkUrl, alt: m.alt };
    if (m.kind === "video") {
      const uri = isHttpUrl(m.hlsUrl)
        ? m.hlsUrl
        : isHttpUrl(m.url)
          ? m.url
          : undefined;
      if (uri)
        slides.push({
          type: "video",
          uri,
          fallbackUri: isHttpUrl(m.url) && m.url !== uri ? m.url : undefined,
          poster: thumb,
          isGif: m.isGif,
          ...words,
          isNSFW: m.isNSFW || post.isNSFW,
          isSpoiler: post.isSpoiler,
        });
    } else if (m.kind === "image" || m.kind === "gallery") {
      const uri = isHttpUrl(m.url) ? m.url : thumb;
      if (uri)
        slides.push({
          type: "image",
          uri,
          poster:
            thumb && thumb !== uri
              ? thumb
              : // A pack keeps only the small copy of a big gallery's later ones.
                from.packed
                ? sized?.placeholder
                : undefined,
          ...words,
          isNSFW: m.isNSFW || post.isNSFW,
          isSpoiler: post.isSpoiler,
        });
    }
  }
  return slides;
}

/**
 * The origin tag under a reel post — the same attribution the feed card shows:
 * "reddit", or the community's HOME instance (a lemmy.world community fetched
 * through lemmy.ml reads "lemmy.world"), not whichever instance served it.
 */
export function reelSourceTag(post: Post): string {
  return originKeyOf({
    source: post.source,
    instance: post.instance,
    handle: post.community.handle,
  });
}

/** A post belongs in the reel only if it has at least one playable slide. */
export function hasReelMedia(post: Post): boolean {
  return reelSlides(post).length > 0;
}

/**
 * Map a horizontal scrub drag to a position in a looping clip. A full-width
 * drag travels the whole duration, and the position wraps (a gif loops, so
 * dragging left past the start lands at the end). Pure, for tests.
 */
export function scrubTime(
  base: number,
  dx: number,
  width: number,
  duration: number,
): number {
  if (!duration || !width) return 0;
  const next = base + (dx / width) * duration;
  return ((next % duration) + duration) % duration;
}

/**
 * TikTok-style media reel. Swipe UP/DOWN to move between posts, swipe LEFT/RIGHT
 * to page through a post's gallery, pinch or double-tap to zoom, swipe in from
 * the left edge (or pull down at the top) to close. Works over the merged Reddit + Lemmy feed — every page is
 * just a {@link Post}.
 *
 * Opened with a `sessionId` (ui/reelSession.ts) it is a LIVE view of the feed:
 * it loads more near the end and reports the post it lands on (the grid
 * scrolls there, the post is marked seen).
 * Without one it pages over the `posts` snapshot in its params.
 *
 * Only the active page autoplays, and only while the Reel is in front (the
 * post opens over it); off-screen pages are virtualized away by the
 * FlatList (windowSize), which releases their video players. Under Reduce
 * Motion nothing autoplays: a video/GIF waits behind a play button. The data
 * saver plays only what you opened the Reel on, and the pages either side show
 * their small copy until you turn to them.
 *
 * Sound (ui/mediaAudio.ts): videos play WITH sound by default, through the
 * Ring/Silent switch (playback category, prepared on open). The rail's
 * speaker button mutes/unmutes for the rest of the app session; Settings →
 * Media & Links → "Reel starts muted" sets the default. An audible clip
 * pauses the user's music; closing the Reel hands audio back so it resumes.
 * Tapping play always plays with sound. GIF clips stay silent.
 *
 * VoiceOver: landing on a post moves focus to its caption (title, community,
 * author, time); paging a gallery announces "image 2 of 5"; the escape (Z)
 * gesture closes. Rotation re-anchors both pagers on the current page (I9).
 */
export function ReelScreen({ route, navigation }: Props) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { height: winH } = useWindowDimensions();
  const { adapterForEntity } = useAdapters();
  const { settings, set } = useSettings();
  // Comments open over the Reel: a covered clip stops, and gives the audio
  // session back so the thread's own videos can play.
  const focused = useScreenFocused(navigation);
  useEffect(() => (focused ? enterReelAudio() : undefined), [focused]);
  const muted = useReelMuted(settings.reelStartsMuted);
  // Asked here for every page: one mounted after the signal went couldn't tell
  // it applied, and would start its clip. (No pack has clips.)
  const clipsWait = useDataSaver();

  const { postId, mediaIndex: startMedia = 0, sessionId } = route.params;
  // Bound to the session that opened us; a stale/foreign one is ignored.
  const session = useMemo(
    () => (sessionId ? getReelSession(sessionId) : null),
    [sessionId],
  );
  const posts = useReelSessionPosts(session, route.params.posts ?? EMPTY);
  // While open, the list only ever grows: a feed refresh (or a momentarily
  // empty list) behind the Reel must not blank or swap the page on screen.
  const stableRef = useRef<readonly Post[]>(EMPTY);
  const reelPosts = useMemo(() => {
    const next = mergeReelList(stableRef.current, posts.filter(hasReelMedia));
    stableRef.current = next;
    return next as Post[];
  }, [posts]);
  // Show the reveal toggle only when blur is on and there's actually NSFW here.
  // While NSFW posts are hidden each one keeps its own tap.
  const hasNsfw = useMemo(
    () => reelPosts.some((p) => p.isNSFW || p.media.some((m) => m.isNSFW)),
    [reelPosts],
  );
  const showRevealToggle = settings.blurNsfw && !settings.hideNsfw && hasNsfw;
  // initialScrollIndex is read once, at mount.
  const start = useRef(
    Math.max(
      0,
      reelPosts.findIndex((p) => p.id === postId),
    ),
  ).current;

  // Measure the viewport so paging snap and item height agree exactly.
  const [pageH, setPageH] = useState(winH);
  // Track the active page by post id: a live feed can grow under us.
  const [activeId, setActiveId] = useState<string | undefined>(
    reelPosts[start]?.id,
  );
  const activeIndex = Math.max(
    0,
    reelPosts.findIndex((p) => p.id === activeId),
  );
  const [zoomed, setZoomed] = useState(false);
  const listRef = useRef<FlatList<Post>>(null);
  // Rotation / window resize: pages are re-measured, so the old offset now
  // lands between posts. Re-anchor on the active one.
  const lastPageH = useRef(pageH);
  useEffect(() => {
    if (lastPageH.current === pageH) return;
    lastPageH.current = pageH;
    if (reelPosts.length === 0) return;
    try {
      listRef.current?.scrollToIndex({ index: activeIndex, animated: false });
    } catch {
      /* list not laid out yet */
    }
    // only on a page-height change (the ref/index reads are deliberately the latest values)
  }, [pageH]);

  const land = (post: Post | undefined) => {
    if (!post) return;
    setActiveId(post.id);
    markSeen(post.id);
    // "Your Janus": a landed image post is an image viewed (videos count
    // when they start playing, in ReelVideo).
    if (post.media.some((m) => m.kind === "image" || m.kind === "gallery"))
      noteUsage("imagesViewed");
    reportReelActive(post.id, sessionId);
  };
  useEffect(() => {
    land(reelPosts[start]);
    // Mount only: the opening post.
  }, []);

  // Your votes and saves, shared with the feed and the thread.
  const viewerVersion = useViewerPostsVersion();

  const isGuest = (p: Post): boolean =>
    session?.isGuest?.(p) ?? !!adapterForEntity(p).account.isGuest;
  const allowDownvote = (p: Post): boolean =>
    session?.allowDownvote?.(p) ?? true;

  const vote = (post: Post, target: Vote) => {
    if (isGuest(post)) return;
    playHaptic("light");
    void voteOnPost(adapterForEntity(post), post, target);
  };

  const save = (post: Post) => {
    if (isGuest(post)) return;
    playHaptic("light");
    void toggleSavePost(adapterForEntity(post), post);
  };

  const odometer = useScrollOdometer("reel");
  const onMomentumScrollEnd = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const i = Math.round(e.nativeEvent.contentOffset.y / pageH);
    const post = reelPosts[i];
    if (post && post.id !== activeId) land(post);
  };

  // The chevron-down promises it: pulling down past the top closes.
  const onScrollEndDrag = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (e.nativeEvent.contentOffset.y < -PULL_TO_CLOSE) {
      playHaptic("light");
      navigation.goBack();
    }
  };

  if (reelPosts.length === 0) {
    return (
      <View style={[styles.fill, styles.center]}>
        <JText tone="onMedia">No media to show</JText>
        <Pressable
          onPress={() => navigation.goBack()}
          accessibilityRole="button"
          style={[styles.emptyBtn, { backgroundColor: t.colors.mediaScrim }]}
        >
          <JText variant="headline" tone="onMedia">
            Close
          </JText>
        </Pressable>
      </View>
    );
  }

  const reel = (
    <View
      style={styles.fill}
      onLayout={(e) => setPageH(e.nativeEvent.layout.height)}
      onAccessibilityEscape={() => navigation.goBack()}
    >
      <FlatList
        ref={listRef}
        data={reelPosts}
        keyExtractor={(p) => p.id}
        renderItem={({ item, index }) => {
          const guest = isGuest(item);
          return (
            <ReelPage
              post={item}
              vote={effective(item)}
              active={focused && index === activeIndex}
              height={pageH}
              initialMediaIndex={item.id === postId ? startMedia : 0}
              openedOn={item.id === postId}
              canVote={!guest}
              canDownvote={!guest && allowDownvote(item)}
              onUpvote={() => vote(item, Vote.Up)}
              onDownvote={() => vote(item, Vote.Down)}
              onSave={() => save(item)}
              onOpenPost={() => navigation.navigate("Post", { post: item })}
              onZoomChange={setZoomed}
              bottomInset={insets.bottom}
              muted={muted}
              clipsWait={clipsWait}
            />
          );
        }}
        // Votes/saves and the active page live outside `data`.
        extraData={{ viewerVersion, activeIndex, muted, clipsWait, focused }}
        pagingEnabled
        scrollEnabled={!zoomed}
        showsVerticalScrollIndicator={false}
        getItemLayout={(_, i) => ({
          length: pageH,
          offset: pageH * i,
          index: i,
        })}
        initialScrollIndex={start}
        onMomentumScrollEnd={onMomentumScrollEnd}
        onScrollEndDrag={onScrollEndDrag}
        onScroll={odometer.onScroll}
        scrollEventThrottle={odometer.scrollEventThrottle}
        onEndReached={session?.loadMore ? () => session.loadMore?.() : null}
        onEndReachedThreshold={2}
        windowSize={3}
        maxToRenderPerBatch={2}
        initialNumToRender={1}
        decelerationRate="fast"
      />

      {/* The page is black in every theme. */}
      <StatusBar style="light" animated />
      {/* Close — sits above every page. */}
      <IconButton
        icon="chevron-down"
        label="Close reel"
        hint="Or swipe in from the left edge"
        tone="onMedia"
        backdrop
        glyphSize={28}
        onPress={() => navigation.goBack()}
        style={[styles.close, { top: insets.top + 4 }]}
        testID="reel-close"
      />

      {/* Reveal-all NSFW toggle — one tap instead of unblurring every image. */}
      {showRevealToggle ? (
        <IconButton
          icon={settings.revealNsfwInReel ? "eye-off" : "eye"}
          label={
            settings.revealNsfwInReel
              ? "Blur NSFW media"
              : "Reveal NSFW media in this gallery"
          }
          tone="onMedia"
          backdrop
          haptic="selection"
          onPress={() => set({ revealNsfwInReel: !settings.revealNsfwInReel })}
          style={[styles.reveal, { top: insets.top + 4 }]}
        />
      ) : null}

      {/* The Reel is a native fullScreenModal that covers the app's toast
          layer — its own keeps offline-save / Saved to Photos / Photos-access
          feedback visible in context. */}
      <ToastHost />
    </View>
  );
  return (
    <EdgeSwipe enabled={!zoomed} onClose={() => navigation.goBack()}>
      {reel}
    </EdgeSwipe>
  );
}

/**
 * The way out from any page: a swipe in from the left edge, as everywhere else
 * on the phone. A full-screen modal has no back swipe of its own, and up and
 * down are the Reel's. The page follows the finger. Only the edge listens, so
 * the video's own scrubber, galleries and panning keep the rest of the screen.
 */
function EdgeSwipe({
  enabled,
  onClose,
  children,
}: {
  enabled: boolean;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const { width } = useWindowDimensions();
  const pull = useSharedValue(0);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const close = () => {
    playHaptic("light");
    onCloseRef.current();
  };
  const swipe = useMemo(
    () =>
      Gesture.Pan()
        .withTestId("reel-edge-swipe")
        .enabled(enabled)
        .hitSlop({ left: 0, width: EDGE_WIDTH })
        // Sooner than a scroll view claims a drag, or a gallery would page.
        .activeOffsetX(6)
        .failOffsetY([-12, 12])
        .onUpdate((e) => {
          pull.value = Math.max(0, e.translationX);
        })
        .onEnd((e, ok) => {
          const far = e.translationX > EDGE_CLOSE_DX && e.velocityX > -300;
          if (ok && (far || e.velocityX > EDGE_CLOSE_VX)) runOnJS(close)();
          else
            pull.value = withSpring(0, {
              ...SPRING.snappy,
              velocity: e.velocityX,
            });
        }),
    [enabled],
  );
  const pulled = useAnimatedStyle(() => {
    const p = Math.min(1, pull.value / width);
    return {
      opacity: 1 - 0.5 * p,
      transform: [{ translateX: pull.value }, { scale: 1 - 0.1 * p }],
    };
  });
  return (
    <View style={styles.fill}>
      <GestureDetector gesture={swipe}>
        <Animated.View style={[styles.fill, pulled]}>{children}</Animated.View>
      </GestureDetector>
    </View>
  );
}

function ReelPage({
  post,
  vote,
  active,
  height,
  initialMediaIndex,
  openedOn,
  canVote,
  canDownvote,
  onUpvote,
  onDownvote,
  onSave,
  onOpenPost,
  onZoomChange,
  bottomInset,
  muted,
  clipsWait,
}: {
  post: Post;
  vote: PostViewerState;
  active: boolean;
  height: number;
  initialMediaIndex: number;
  /** The post you tapped to get here. */
  openedOn: boolean;
  canVote: boolean;
  canDownvote: boolean;
  onUpvote: () => void;
  onDownvote: () => void;
  onSave: () => void;
  onOpenPost: () => void;
  onZoomChange: (zoomed: boolean) => void;
  bottomInset: number;
  /** Reel sound is off (session choice, else the Settings default). */
  muted: boolean;
  /** The data saver applies: a clip waits for its play button. */
  clipsWait: boolean;
}) {
  const t = useTheme();
  const ink = t.colors.onMedia;
  const { settings } = useSettings();
  const { width } = useWindowDimensions();
  const offline = useOffline();
  const packed = offline && isPackedPost(post.id);
  const saving = usePictureSaving(post.id);
  const slides = useMemo(
    () =>
      reelSlides(post, targetPixels(cellImageWidth(width, columnsFor(width))), {
        offline,
        packed,
        saving,
      }),
    [post, width, offline, packed, saving],
  );
  const firstIndex = Math.min(
    Math.max(0, initialMediaIndex),
    Math.max(0, slides.length - 1),
  );
  const [mediaIndex, setMediaIndex] = useState(firstIndex);
  const [zoomed, setZoomed] = useState(false);
  // Which blurred slides you've uncovered. Kept here, not in the slide: slides
  // unmount as you page past them.
  const [revealed, setRevealed] = useState<ReadonlySet<number>>(new Set());
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved">(
    "idle",
  );
  // The "Saved" checkmark's reset timer: cleared on unmount so a page swiped
  // away (or a closed reel) doesn't leave it pending.
  const savedResetRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (savedResetRef.current) clearTimeout(savedResetRef.current);
    },
    [],
  );

  const handleZoom = (z: boolean) => {
    setZoomed(z);
    onZoomChange(z);
  };

  const onScrollEnd = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const i = Math.round(e.nativeEvent.contentOffset.x / width);
    if (i !== mediaIndex) {
      setMediaIndex(i);
      const s = slides[i];
      if (s)
        announce(
          `${s.type === "video" ? "Video" : "Image"} ${i + 1} of ${slides.length}`,
        );
    }
  };

  // I9: the gallery pager's pages are window-wide; re-anchor on rotation.
  const galleryRef = useRef<ScrollView>(null);
  const lastWidth = useRef(width);
  useEffect(() => {
    if (lastWidth.current === width) return;
    lastWidth.current = width;
    galleryRef.current?.scrollTo({
      x: mediaIndex * width,
      y: 0,
      animated: false,
    });
    // only on a width change (the ref/index reads are deliberately the latest values)
  }, [width]);

  // A32: landing on a post moves VoiceOver to its caption.
  const screenReader = useScreenReader();
  const captionRef = useRef<View>(null);
  useFocusWhen(captionRef, active && screenReader, 350);

  const sourceFill = fillOf(t.colors, post.source);
  const sourceColor = sourceTint(t.colors, post.source);
  const sourceBadge = reelSourceTag(post);
  const current = slides[mediaIndex] ?? slides[0];
  // A cover hides what was written about the picture too.
  const covered =
    !!current && !!coverOf(current, settings) && !revealed.has(mediaIndex);

  const onShare = () => {
    if (!current) return;
    if (current.type === "image")
      void shareImage(current.uri).then((ok) => {
        if (!ok)
          showToast({
            message: "Couldn't share the image.",
            tone: "warning",
            icon: "alert-circle",
          });
      });
    // A raw mp4/HLS URL is useless to share; share the post itself.
    else void shareLink({ url: postShareUrl(post) });
  };
  const onDownload = async () => {
    if (current?.type !== "image" || saveState === "saving") return;
    setSaveState("saving");
    const result = await saveImageToLibrary(current.uri);
    if (result === "saved") {
      setSaveState("saved");
      showToast({
        message: "Saved to Photos",
        icon: "checkmark-circle",
        tone: "success",
        haptic: "success",
      });
      if (savedResetRef.current) clearTimeout(savedResetRef.current);
      savedResetRef.current = setTimeout(() => {
        savedResetRef.current = null;
        setSaveState("idle");
      }, 1800);
    } else {
      setSaveState("idle");
      showToast({
        message:
          result === "denied"
            ? "Allow Photos access in Settings to save images."
            : "Couldn't save the image.",
        tone: "warning",
        icon: result === "denied" ? "images-outline" : "alert-circle",
        action:
          result === "denied"
            ? {
                label: "Settings",
                onPress: () => void Linking.openSettings().catch(() => {}),
              }
            : undefined,
      });
    }
  };

  const media = (s: ReelSlide, i: number) => (
    <ReelMedia
      key={`${s.uri}-${i}`}
      slide={s}
      width={width}
      height={height}
      active={active && i === mediaIndex}
      label={`${s.alt ?? post.title}, ${s.type === "video" ? "video" : "image"} ${i + 1} of ${slides.length}`}
      onZoomChange={handleZoom}
      muted={muted}
      clipsWait={clipsWait}
      scrubbable={slides.length === 1}
      openedOn={openedOn && i === firstIndex}
      revealed={revealed.has(i)}
      onReveal={() => setRevealed((was) => new Set(was).add(i))}
    />
  );
  // The page you're on keeps its neighbours ready; the posts above and below
  // hold only the slide they'll open on.
  const near = active ? 1 : 0;

  return (
    <View style={[styles.page, { height, width }]}>
      {/* Media sits on its own bottom layer. The chrome below (dots, rail,
          caption) is explicitly raised above it: a transformed (zoomable)
          image must never paint over the controls, and touches on the rail
          hit the rail — the image's gesture detector is a sibling underneath,
          not an ancestor, so it can't swallow them. */}
      <View style={styles.mediaLayer} testID="reel-media-layer">
        {slides.length > 1 ? (
          <ScrollView
            ref={galleryRef}
            horizontal
            pagingEnabled
            scrollEnabled={!zoomed}
            showsHorizontalScrollIndicator={false}
            contentOffset={{ x: firstIndex * width, y: 0 }}
            onMomentumScrollEnd={onScrollEnd}
          >
            {slides.map((s, i) =>
              Math.abs(i - mediaIndex) <= near ? (
                media(s, i)
              ) : (
                <View key={`${s.uri}-${i}`} style={{ width, height }} />
              ),
            )}
          </ScrollView>
        ) : current ? (
          media(current, 0)
        ) : null}
      </View>

      {/* Gallery position: dots, or a count once they'd run off the page */}
      {slides.length > 1 ? (
        <View
          style={[styles.dots, styles.chrome, { top: height * 0.12 }]}
          pointerEvents="none"
        >
          {slides.length > MAX_DOTS ? (
            <JText
              variant="label"
              tone="onMedia"
              style={[
                styles.count,
                {
                  backgroundColor: t.colors.mediaScrim,
                  paddingHorizontal: t.spacing.md,
                  paddingVertical: t.spacing.xs,
                },
              ]}
            >
              {mediaIndex + 1} / {slides.length}
            </JText>
          ) : (
            slides.map((_, i) => (
              <View
                key={i}
                style={[
                  styles.dot,
                  {
                    backgroundColor:
                      i === mediaIndex ? ink : withAlpha(ink, 0.4),
                  },
                ]}
              />
            ))
          )}
        </View>
      ) : null}

      {/* Right action rail — vote / comments / save / share */}
      <View
        style={[
          styles.rail,
          {
            bottom: bottomInset + 120,
            // Zoomed media fills the screen with whatever is under the rail
            // (often white text): a denser backing keeps the glyphs legible.
            backgroundColor: zoomed ? RAIL_SCRIM_ZOOMED : t.colors.mediaScrim,
            // The ring outlines the pill over black too, so it never reads
            // as cut off where the image ends.
            borderColor: withAlpha(t.colors.onMedia, 0.18),
          },
        ]}
        pointerEvents="box-none"
        testID="reel-rail"
      >
        <RailButton
          icon={
            vote.userVote === Vote.Up
              ? "arrow-up-circle"
              : "arrow-up-circle-outline"
          }
          tint={vote.userVote === Vote.Up ? t.colors.upvote : ink}
          label={post.scoreHidden ? "•" : compactNumber(vote.score)}
          value={
            post.scoreHidden ? undefined : `${spokenCount(vote.score)} points`
          }
          onPress={onUpvote}
          disabled={!canVote}
          selected={vote.userVote === Vote.Up}
          a11y={canVote ? "Upvote" : "Upvote (sign in to vote)"}
        />
        {canDownvote ? (
          <RailButton
            icon={
              vote.userVote === Vote.Down
                ? "arrow-down-circle"
                : "arrow-down-circle-outline"
            }
            tint={vote.userVote === Vote.Down ? t.colors.downvote : ink}
            onPress={onDownvote}
            selected={vote.userVote === Vote.Down}
            a11y="Downvote"
          />
        ) : null}
        <RailButton
          icon="chatbubble-outline"
          tint={ink}
          label={compactNumber(post.commentCount)}
          value={`${spokenCount(post.commentCount)} comments`}
          onPress={onOpenPost}
          a11y="Open comments"
        />
        {canVote ? (
          <RailButton
            icon={vote.saved ? "bookmark" : "bookmark-outline"}
            tint={vote.saved ? t.colors.accent : ink}
            onPress={onSave}
            selected={vote.saved}
            a11y={vote.saved ? "Unsave" : "Save"}
          />
        ) : null}
        {current?.type === "image" ? (
          <RailButton
            icon={saveState === "saved" ? "checkmark" : "download-outline"}
            tint={ink}
            onPress={onDownload}
            busy={saveState === "saving"}
            a11y={saveState === "saved" ? "Saved to Photos" : "Save to Photos"}
          />
        ) : null}
        {current?.type === "video" && !current.isGif ? (
          <RailButton
            icon={muted ? "volume-mute" : "volume-high"}
            tint={ink}
            onPress={() => setReelMuted(!muted)}
            a11y={muted ? "Unmute" : "Mute"}
            hint="Applies to every video in the Reel"
            testID="reel-mute"
          />
        ) : null}
        <RailButton
          icon="share-outline"
          tint={ink}
          onPress={onShare}
          a11y="Share"
        />
      </View>

      {/* What the poster wrote about this slide, then the post it's from. */}
      <View
        style={[styles.words, styles.chrome, { bottom: bottomInset + 16 }]}
        pointerEvents="box-none"
      >
        <MediaCaption
          key={mediaIndex}
          caption={covered ? undefined : current?.caption?.trim()}
          linkUrl={covered ? undefined : current?.linkUrl}
          alt={covered ? undefined : current?.alt}
          style={{ marginBottom: t.spacing.sm }}
        />
        {/* Bottom caption — community, title, meta. Tapping opens the post. */}
        <Pressable
          ref={captionRef}
          onPress={onOpenPost}
          accessibilityRole="button"
          accessibilityLabel={
            `${post.title}. ${post.community.handle} on ${sourceBadge}, ` +
            `by ${post.author.handle}, ${spokenRelativeTime(post.createdAt)}`
          }
          accessibilityHint="Opens the post"
          testID="reel-caption"
          // A36: a scrim so the caption reads over any image.
          style={{
            backgroundColor: t.colors.mediaScrim,
            borderRadius: t.radius.md,
            padding: t.spacing.sm,
          }}
        >
          <View style={styles.captionRow}>
            {isHttpUrl(post.community.icon) ? (
              <Image
                source={{ uri: post.community.icon }}
                style={[styles.commIcon, { borderColor: sourceColor }]}
                contentFit="cover"
              />
            ) : (
              <View
                style={[
                  styles.commIcon,
                  styles.commIconFallback,
                  {
                    borderColor: sourceColor,
                    backgroundColor: t.colors.mediaScrim,
                  },
                ]}
              >
                <Ionicons
                  name={sourceIcon(post.source)}
                  size={12}
                  color={sourceColor}
                />
              </View>
            )}
            <Text
              style={[t.type.label, styles.commHandle, { color: ink }]}
              numberOfLines={1}
              maxFontSizeMultiplier={1.5}
            >
              {nameBesideOrigin({
                source: post.source,
                handle: post.community.handle,
              })}
            </Text>
            <View style={[styles.badge, { backgroundColor: sourceFill }]}>
              <JText
                variant="micro"
                numberOfLines={1}
                style={{ color: readableOn(sourceFill) }}
              >
                {sourceBadge}
              </JText>
            </View>
          </View>
          <Text
            style={[t.type.headline, styles.title, { color: ink }]}
            numberOfLines={3}
            maxFontSizeMultiplier={1.5}
          >
            {post.title}
          </Text>
          <Text
            style={[t.type.small, styles.meta, { color: withAlpha(ink, 0.85) }]}
            numberOfLines={1}
            maxFontSizeMultiplier={1.5}
          >
            {post.author.handle} · {relativeTime(post.createdAt)}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

/**
 * What blurs a slide, if anything. The session-wide reveal toggle skips
 * per-image taps for NSFW; spoilers follow Blur spoilers.
 */
function coverOf(
  slide: ReelSlide,
  settings: JanusSettings,
): "NSFW" | "Spoiler" | null {
  if (slide.isNSFW && blursNsfw(settings) && !revealsNsfwInReel(settings))
    return "NSFW";
  return slide.isSpoiler && settings.blurSpoilers ? "Spoiler" : null;
}

function ReelMedia({
  slide,
  width,
  height,
  active,
  label,
  onZoomChange,
  muted,
  clipsWait,
  revealed,
  onReveal,
  scrubbable,
  openedOn,
}: {
  slide: ReelSlide;
  width: number;
  height: number;
  active: boolean;
  label: string;
  onZoomChange: (zoomed: boolean) => void;
  muted: boolean;
  clipsWait: boolean;
  /** Its blur was tapped away. */
  revealed: boolean;
  onReveal: () => void;
  scrubbable: boolean;
  /** The one you tapped to get here: it plays without another tap. */
  openedOn: boolean;
}) {
  const t = useTheme();
  const { settings } = useSettings();
  // Data saver: the full picture loads once you're on its page, and a GIF's
  // once you've asked for it to play.
  const saver = useDataSaver();
  const [turnedTo, setTurnedTo] = useState(active);
  const [playGif, setPlayGif] = useState(openedOn);
  useEffect(() => {
    if (active) setTurnedTo(true);
  }, [active]);
  const gif = slide.type === "image" && isAnimatedImage(slide.uri);
  const small = saver && (!turnedTo || (gif && !playGif));
  const cover = coverOf(slide, settings);
  // Offline: the pack's file, then the image cache, then plain black.
  const still = usePackImage(
    !cover || revealed
      ? undefined
      : (slide.poster ?? (slide.type === "image" ? slide.uri : undefined)),
  );

  if (!cover || revealed) {
    return (
      <View style={{ width, height }}>
        {slide.type === "video" ? (
          <ReelVideo
            uri={slide.uri}
            fallbackUri={slide.fallbackUri}
            poster={slide.poster}
            active={active}
            isGif={slide.isGif}
            scrubbable={scrubbable}
            width={width}
            height={height}
            muted={muted}
            clipsWait={clipsWait}
            openedOn={openedOn}
          />
        ) : small && !slide.poster ? null : (
          // expo-image animates GIFs natively, so a .gif image "just works".
          <ZoomableImage
            uri={small ? slide.poster! : slide.uri}
            placeholder={slide.poster}
            dismissible={false}
            active={active}
            width={width}
            height={height}
            onZoomChange={onZoomChange}
            accessibilityLabel={label}
          />
        )}
        {small && gif && active ? (
          <PlayButton label="Play GIF" onPress={() => setPlayGif(true)} />
        ) : null}
      </View>
    );
  }

  return (
    <Pressable
      onPress={onReveal}
      accessibilityRole="button"
      accessibilityLabel={`${cover}. Tap to reveal.`}
      style={{ width, height }}
    >
      {!still.uri || still.missing ? (
        <View style={{ width, height, backgroundColor: MEDIA_BLACK }} />
      ) : (
        <Image
          source={{ uri: still.uri }}
          onError={still.onError}
          style={{ width, height }}
          contentFit="contain"
          blurRadius={60}
          cachePolicy="memory-disk"
        />
      )}
      <View style={styles.nsfw} pointerEvents="none">
        <Ionicons name="eye-off" size={26} color={t.colors.onMedia} />
        <JText variant="label" tone="onMedia" style={styles.nsfwText}>
          {cover} · tap to reveal
        </JText>
      </View>
    </Pressable>
  );
}

/**
 * One reel video. Loops and autoplays while it's the active slide, pauses
 * otherwise. Real videos get the platform transport bar (iOS AVKit / Android
 * ExoPlayer) so scrubbing/fullscreen feel native. GIF-videos get GIF
 * semantics instead: muted loop, no playbar, and a finger scrub — drag left
 * or right to scrub through the loop (full width = full duration, wrapping
 * past the ends), release to resume. A thin progress sliver shows only while
 * a finger is down. HLS or progressive mp4 both work.
 *
 * Real videos play with sound unless the Reel is muted (`muted`); AVKit's own
 * mute button feeds back into the same session-wide choice. Tapping play under
 * Reduce Motion always plays with sound; under the data saver every clip needs
 * that tap, so there a muted Reel stays muted.
 */
function ReelVideo({
  uri,
  fallbackUri,
  poster,
  active,
  isGif,
  scrubbable,
  width,
  height,
  muted,
  clipsWait,
  openedOn,
}: {
  uri: string;
  fallbackUri?: string;
  poster?: string;
  active: boolean;
  isGif?: boolean;
  /** A drag across a GIF scrubs it (the drag isn't a gallery's). */
  scrubbable: boolean;
  width: number;
  height: number;
  muted: boolean;
  clipsWait: boolean;
  openedOn: boolean;
}) {
  const t = useTheme();
  // Reduce Motion: no autoplay — the user starts each clip (A16). Nor under
  // the data saver, but for the one you opened the Reel on.
  const reduceMotion = useReduceMotion();
  const [userPlay, setUserPlay] = useState(false);
  useEffect(() => {
    if (!active) setUserPlay(false);
  }, [active]);
  const shouldPlay =
    active && (userPlay || (!reduceMotion && (!clipsWait || openedOn)));
  // A player starts filling its buffer as soon as it has an address, told to
  // play or not: under the data saver it gets one when the clip is to play.
  const [wanted, setWanted] = useState(!clipsWait || shouldPlay);
  if (!wanted && (!clipsWait || shouldPlay)) setWanted(true);
  const player = useVideoPlayer(wanted ? videoSource(uri) : null, (p) => {
    p.loop = true;
    // GIF semantics: no audio track worth surfacing.
    p.muted = !!isGif || muted;
    p.volume = 1;
    // Audible clips pause other apps' audio; GIF loops mix with it.
    p.audioMixingMode = isGif ? SILENT_MIXING : REEL_MIXING;
  });
  // The rail's (session-wide) mute applies to every live page.
  useEffect(() => {
    if (isGif) return;
    try {
      player.muted = muted;
    } catch {
      /* released */
    }
  }, [muted, player, isGif]);
  // AVKit's transport bar has its own speaker button: the active clip's
  // choice becomes the Reel's, so the rail never disagrees with it.
  useEffect(() => {
    if (isGif || !active) return undefined;
    const sub = player.addListener?.("mutedChange", (e: { muted: boolean }) =>
      setReelMuted(e.muted),
    );
    return () => sub?.remove();
  }, [player, isGif, active]);
  const startedRef = useRef(false);
  // Scrub progress (0..1) while a finger is down; null hides the sliver.
  const [scrub, setScrub] = useState<number | null>(null);
  const scrubBase = useRef(0);
  const playing = useRef(shouldPlay);
  playing.current = shouldPlay;

  useEffect(() => {
    try {
      if (shouldPlay) {
        player.play();
        if (!startedRef.current && !isGif) noteUsage("videosPlayed");
        startedRef.current = true;
      } else if (startedRef.current) {
        player.pause();
      }
    } catch {
      /* player may be released mid-transition */
    }
  }, [shouldPlay, player]);

  const pan = useMemo(() => {
    const at = (time: number) => {
      const dur = player.duration;
      if (!dur) return;
      player.currentTime = time;
      setScrub(time / dur);
    };
    return (
      Gesture.Pan()
        .withTestId("reel-scrub")
        // In a gallery, left and right turn the page.
        .enabled(!!isGif && scrubbable)
        // Claim only clearly-horizontal drags so vertical paging still works.
        .activeOffsetX([-8, 8])
        .failOffsetY([-10, 10])
        // The player can only be driven from the JS thread.
        .runOnJS(true)
        .onStart(() => {
          try {
            player.pause();
            scrubBase.current = player.currentTime;
          } catch {
            /* released */
          }
        })
        .onUpdate((e) => {
          try {
            at(
              scrubTime(
                scrubBase.current,
                e.translationX,
                width,
                player.duration,
              ),
            );
          } catch {
            /* released */
          }
        })
        .onEnd(() => {
          setScrub(null);
          try {
            // Still waiting for its play button (Reduce Motion): it stays put.
            if (playing.current) player.play();
          } catch {
            /* released */
          }
        })
    );
  }, [isGif, scrubbable, player, width]);

  return (
    <GestureDetector gesture={pan}>
      <View style={{ width, height }}>
        <VideoSurface
          player={player}
          uri={uri}
          fallbackUri={fallbackUri}
          poster={poster}
          playing={shouldPlay}
          controls={!isGif}
          style={{ width, height }}
        />
        {active && !shouldPlay ? (
          <PlayButton
            label={isGif ? "Play GIF" : "Play video"}
            onPress={() => {
              // A deliberate tap means "I want to hear this". Not one the
              // data saver asked for: that's only how you see the next clip.
              if (!isGif && reduceMotion) setReelMuted(false);
              setUserPlay(true);
            }}
          />
        ) : null}
        {scrub !== null ? (
          <View
            style={[
              styles.scrubTrack,
              { backgroundColor: withAlpha(t.colors.onMedia, 0.25) },
            ]}
            pointerEvents="none"
          >
            <View
              style={[
                styles.scrubFill,
                { width: `${scrub * 100}%`, backgroundColor: t.colors.onMedia },
              ]}
            />
          </View>
        ) : null}
      </View>
    </GestureDetector>
  );
}

/** Over a clip that waits for you to start it. */
function PlayButton({
  label,
  onPress,
}: {
  label: string;
  onPress: () => void;
}) {
  return (
    <View style={styles.playWrap} pointerEvents="box-none">
      <IconButton
        icon="play"
        label={label}
        tone="onMedia"
        backdrop
        glyphSize={34}
        onPress={onPress}
        testID="reel-play"
      />
    </View>
  );
}

function RailButton({
  icon,
  tint,
  label,
  value,
  onPress,
  a11y,
  selected,
  disabled,
  busy,
  hint,
  testID,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  tint: string;
  label?: string;
  /** Spoken form of `label` ("1.2 thousand points"); VoiceOver misreads "1.2k". */
  value?: string;
  onPress: () => void;
  a11y: string;
  selected?: boolean;
  disabled?: boolean;
  busy?: boolean;
  hint?: string;
  testID?: string;
}) {
  const t = useTheme();
  return (
    <PressableScale
      onPress={onPress}
      disabled={disabled || busy}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={a11y}
      accessibilityHint={hint}
      testID={testID}
      accessibilityState={{
        selected: !!selected,
        disabled: !!disabled,
        busy: !!busy,
      }}
      accessibilityValue={value ? { text: value } : undefined}
      style={[styles.railBtn, disabled ? styles.railDisabled : null]}
    >
      {busy ? (
        <View style={styles.railSpinner}>
          <ActivityIndicator color={t.colors.onMedia} />
        </View>
      ) : (
        <Ionicons name={icon} size={34} color={tint} />
      )}
      {label ? (
        <Text
          style={[t.type.label, styles.railLabel, { color: t.colors.onMedia }]}
          numberOfLines={1}
          maxFontSizeMultiplier={1.2}
        >
          {label}
        </Text>
      ) : null}
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: MEDIA_BLACK },
  center: { alignItems: "center", justifyContent: "center" },
  emptyBtn: {
    marginTop: spacing.lg,
    paddingHorizontal: 20,
    minHeight: 44,
    justifyContent: "center",
    borderRadius: radius.pill,
  },
  page: { backgroundColor: MEDIA_BLACK, justifyContent: "center" },
  mediaLayer: {
    ...StyleSheet.absoluteFillObject,
    justifyContent: "center",
    zIndex: 0,
  },
  /** Page chrome: always above the media layer (elevation for Android). */
  chrome: { zIndex: 2, elevation: 2 },
  close: { position: "absolute", left: 6 },
  reveal: { position: "absolute", right: 6 },
  dots: {
    position: "absolute",
    alignSelf: "center",
    flexDirection: "row",
    gap: 5,
  },
  count: { borderRadius: radius.pill, overflow: "hidden" },
  dot: { width: 6, height: 6, borderRadius: radius.pill },
  rail: {
    position: "absolute",
    right: 6,
    alignItems: "center",
    gap: 14,
    paddingVertical: 10,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    // Above the media, like the rest of the chrome (see `chrome`).
    zIndex: 3,
    elevation: 3,
  },
  railBtn: { alignItems: "center", width: 52, minHeight: 44 },
  railDisabled: { opacity: 0.45 },
  railSpinner: { width: 34, height: 34, justifyContent: "center" },
  railLabel: {
    marginTop: spacing.xxs,
    textShadowColor: TEXT_SHADOW,
    textShadowRadius: 3,
  },
  words: {
    position: "absolute",
    left: 14,
    right: 70,
  },
  captionRow: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: spacing.sm,
  },
  commIcon: {
    width: 24,
    height: 24,
    borderRadius: radius.pill,
    borderWidth: 1.5,
  },
  commIconFallback: {
    alignItems: "center",
    justifyContent: "center",
  },
  commHandle: {
    marginLeft: spacing.sm,
    flexShrink: 1,
    textShadowColor: TEXT_SHADOW,
    textShadowRadius: 4,
  },
  badge: {
    marginLeft: spacing.sm,
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: radius.sm,
    maxWidth: 120,
  },
  title: {
    textShadowColor: TEXT_SHADOW,
    textShadowRadius: 5,
  },
  meta: {
    marginTop: 6,
    textShadowColor: TEXT_SHADOW,
    textShadowRadius: 4,
  },
  nsfw: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
  },
  nsfwText: { marginTop: 6 },
  playWrap: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
  },
  scrubTrack: {
    position: "absolute",
    left: 16,
    right: 72,
    bottom: 140,
    height: 3,
    borderRadius: radius.pill,
    overflow: "hidden",
  },
  scrubFill: {
    height: 3,
    borderRadius: radius.pill,
  },
});
