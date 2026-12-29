import React, { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";
import { useVideoPlayer, VideoView } from "expo-video";
import { radius, useTheme } from "../theme";
import { isHttpUrl } from "../links";
import { MEDIA_BLACK } from "../mediaColors";
import { useReduceMotion, isReduceMotionOn } from "../motion";
import { noteUsage } from "../../app/usageStats";
import {
  AUDIBLE_MIXING,
  holdPlaybackSession,
  SILENT_MIXING,
  useReelOpen,
} from "../mediaAudio";

/**
 * Lazy inline video. Until the user taps play we render only a lightweight
 * poster + play badge — so a feed of video posts costs nothing until one is
 * actually watched. On tap we mount a real {@link VideoView} with the platform's
 * native transport controls and fullscreen affordance, which is what makes it
 * feel native on iOS (the same chrome Safari/Photos use).
 *
 * Reduce Motion: nothing starts on its own — autoplay clips and GIF loops
 * wait for a tap on the play badge (WCAG 2.2.2), like any other video.
 *
 * Audio (ui/mediaAudio.ts): autoplayed clips and GIFs are muted and mix with
 * the user's music (never interrupt it). A tapped-to-play video has sound,
 * pauses other audio while it plays and hands it back when it unmounts.
 * While the Reel covers the feed, a playing clip pauses and resumes after.
 */
export function InlineVideo({
  uri,
  poster,
  aspectRatio = 1.2,
  obscured = false,
  obscureLabel = "NSFW",
  onStart,
  onLongPress,
  autoplay = false,
  gif = false,
}: {
  /** HLS (.m3u8) or progressive mp4 URL. */
  uri: string;
  poster?: string;
  aspectRatio?: number;
  obscured?: boolean;
  obscureLabel?: string;
  /** Tapped to play (never for a clip that starts by itself). */
  onStart?: () => void;
  /** The card's menu: this view takes the touch, so the card never hears it. */
  onLongPress?: () => void;
  /** Start playing immediately (muted) instead of tap-to-play. */
  autoplay?: boolean;
  /** GIF semantics: muted loop, no transport bar, tap pauses/resumes. */
  gif?: boolean;
}) {
  const t = useTheme();
  const reduceMotion = useReduceMotion();
  // Autoplay starts active+muted, unless the post is obscured (NSFW/spoiler).
  // Seeded from the cached Reduce Motion answer, so a card mounted once that
  // answer is known never starts its player for a frame (review-wave34 #6).
  const [active, setActive] = useState(
    () => (autoplay || gif) && !obscured && !isReduceMotionOn(),
  );
  // Did the user start it? A tap always plays, even under Reduce Motion.
  const userStarted = useRef(false);
  useEffect(() => {
    // The Reduce Motion answer arrives async; stop a clip that auto-started.
    if (reduceMotion && active && !userStarted.current) setActive(false);
  }, [reduceMotion, active]);
  const ratio = Math.min(Math.max(aspectRatio, 0.5), 1.9);
  // "Your Janus": every start of a real video (not a GIF loop) is a play.
  useEffect(() => {
    if (active && !gif) noteUsage("videosPlayed");
  }, [active, gif]);

  if (active) {
    return (
      <View
        style={[
          styles.frame,
          { aspectRatio: ratio, borderRadius: t.radius.md },
        ]}
      >
        <ActiveVideo
          uri={uri}
          onLongPress={onLongPress}
          muted={autoplay}
          gif={gif}
        />
      </View>
    );
  }

  return (
    <Pressable
      onPress={() => {
        userStarted.current = true;
        setActive(true);
        onStart?.();
      }}
      onLongPress={onLongPress}
      delayLongPress={300}
      accessibilityRole="button"
      accessibilityLabel={gif ? "Play GIF" : "Play video"}
      style={[
        styles.frame,
        {
          aspectRatio: ratio,
          borderRadius: t.radius.md,
          backgroundColor: t.colors.skeleton,
        },
      ]}
    >
      {isHttpUrl(poster) ? (
        <Image
          source={{ uri: poster }}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          blurRadius={obscured ? 55 : 0}
          transition={150}
        />
      ) : null}
      {obscured ? (
        <View
          style={[styles.overlay, { backgroundColor: t.colors.mediaScrim }]}
          pointerEvents="none"
        >
          <Ionicons
            name="eye-off"
            size={t.iconSize.md}
            color={t.colors.onMedia}
          />
          <Text
            style={[t.type.meta, { color: t.colors.onMedia, marginTop: 4 }]}
          >
            {obscureLabel} · tap to play
          </Text>
        </View>
      ) : (
        <View style={styles.playWrap} pointerEvents="none">
          <View
            style={[styles.playBadge, { backgroundColor: t.colors.mediaScrim }]}
          >
            <Ionicons name="play" size={26} color={t.colors.onMedia} />
          </View>
        </View>
      )}
    </Pressable>
  );
}

/** The mounted player — only ever rendered while watching. */
function ActiveVideo({
  uri,
  onLongPress,
  muted = false,
  gif = false,
}: {
  uri: string;
  onLongPress?: () => void;
  muted?: boolean;
  gif?: boolean;
}) {
  const silent = muted || gif;
  const player = useVideoPlayer(uri, (p) => {
    p.loop = silent; // autoplayed (muted) clips and gifs loop
    p.muted = silent;
    // A muted clip must never stop the user's music.
    p.audioMixingMode = silent ? SILENT_MIXING : AUDIBLE_MIXING;
    p.play();
  });
  const [paused, setPaused] = useState(false);
  const t = useTheme();
  // A video with sound holds the playback session (Silent switch ignored)
  // and gives audio back when it goes away.
  useEffect(
    () => (silent ? undefined : holdPlaybackSession("inline")),
    [silent],
  );
  // The Reel covers the feed: stand down, then pick up where it was.
  const reelOpen = useReelOpen();
  const resumeAfterReel = useRef(false);
  useEffect(() => {
    try {
      if (reelOpen) {
        resumeAfterReel.current = player.playing !== false;
        player.pause();
      } else if (resumeAfterReel.current) {
        resumeAfterReel.current = false;
        player.play();
      }
    } catch {
      /* released */
    }
  }, [reelOpen, player]);

  const video = (
    <VideoView
      player={player}
      style={StyleSheet.absoluteFill}
      contentFit="contain"
      fullscreenOptions={{ enable: !gif }}
      nativeControls={!gif}
    />
  );
  if (!gif) return video;
  // GIF: no transport chrome — a tap freezes/resumes the loop instead.
  return (
    <Pressable
      onPress={() => {
        try {
          if (paused) player.play();
          else player.pause();
        } catch {
          /* released */
        }
        setPaused(!paused);
      }}
      onLongPress={onLongPress}
      delayLongPress={300}
      accessibilityRole="button"
      accessibilityLabel={paused ? "Resume GIF" : "Pause GIF"}
      style={StyleSheet.absoluteFill}
    >
      {video}
      {paused ? (
        <View style={styles.playWrap} pointerEvents="none">
          <View
            style={[styles.playBadge, { backgroundColor: t.colors.mediaScrim }]}
          >
            <Ionicons name="play" size={26} color={t.colors.onMedia} />
          </View>
        </View>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // Video letterboxing is black in both schemes (by design, not a token).
  frame: { width: "100%", overflow: "hidden", backgroundColor: MEDIA_BLACK },
  playWrap: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
  },
  playBadge: {
    width: 56,
    height: 56,
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
    paddingLeft: 3,
  },
  overlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
  },
});
