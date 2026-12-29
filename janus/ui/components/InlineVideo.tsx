import React, { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";
import { useVideoPlayer } from "expo-video";
import { radius, useTheme } from "../theme";
import { isHttpUrl } from "../links";
import { MEDIA_BLACK } from "../mediaColors";
import { useReduceMotion, isReduceMotionOn } from "../motion";
import { noteUsage } from "../../app/usageStats";
import { takeVoice, useOnStage } from "../mediaStage";
import { usePackImage } from "../usePackImage";
import { VideoSurface, videoSource } from "./VideoSurface";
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
 * pauses other audio while it plays and hands it back when it stops for good.
 *
 * A clip plays only on stage (ui/mediaStage.ts): it pauses when its row
 * scrolls away or another screen covers it. A silent loop picks up again when
 * it returns; one with sound waits for you to press play.
 */
export function InlineVideo({
  uri,
  fallbackUri,
  poster,
  aspectRatio = 1.2,
  obscured = false,
  obscureLabel = "NSFW",
  autoplay = false,
  gif = false,
  itemId,
}: {
  /** HLS (.m3u8) or progressive mp4 URL. */
  uri: string;
  /** The other rendition, tried when `uri` won't play. */
  fallbackUri?: string;
  poster?: string;
  aspectRatio?: number;
  obscured?: boolean;
  obscureLabel?: string;
  /** Start playing immediately (muted) instead of tap-to-play. */
  autoplay?: boolean;
  /** GIF semantics: muted loop, no transport bar, tap pauses/resumes. */
  gif?: boolean;
  /**
   * The list row it's in, to pause it off screen. A recycling list must also
   * `key` it by the same id, or the next post in that row inherits "playing".
   */
  itemId?: string;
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

  const still = usePackImage(isHttpUrl(poster) ? poster : undefined);

  // Something started by itself is never shown past a cover (the blur setting
  // turned on under a playing GIF).
  if (active && (!obscured || userStarted.current)) {
    return (
      <View
        style={[
          styles.frame,
          { aspectRatio: ratio, borderRadius: t.radius.md },
        ]}
      >
        <ActiveVideo
          uri={uri}
          fallbackUri={fallbackUri}
          poster={poster}
          muted={autoplay}
          gif={gif}
          itemId={itemId}
        />
      </View>
    );
  }

  return (
    <Pressable
      onPress={() => {
        userStarted.current = true;
        setActive(true);
      }}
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
      {still.uri && !still.missing ? (
        <Image
          source={{ uri: still.uri }}
          onError={still.onError}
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
  fallbackUri,
  poster,
  muted = false,
  gif = false,
  itemId,
}: {
  uri: string;
  fallbackUri?: string;
  poster?: string;
  muted?: boolean;
  gif?: boolean;
  itemId?: string;
}) {
  const silent = muted || gif;
  const player = useVideoPlayer(videoSource(uri), (p) => {
    p.loop = silent; // autoplayed (muted) clips and gifs loop
    p.muted = silent;
    // A muted clip must never stop the user's music.
    p.audioMixingMode = silent ? SILENT_MIXING : AUDIBLE_MIXING;
    p.play();
  });
  const [paused, setPaused] = useState(false);
  const t = useTheme();
  // Sound on: tapped to play, or autoplayed and unmuted in the player.
  const [audible, setAudible] = useState(!silent);
  // Set down when Janus stops it, up again when it next plays. Only its own
  // pause button leaves it up: buffering looks the same as paused, and giving
  // the session back under a buffering player would stop it.
  const [engaged, setEngaged] = useState(true);
  const onStage = useOnStage(itemId);
  const standDown = useReelOpen() || !onStage;
  const standingDown = useRef(standDown);
  standingDown.current = standDown;

  useEffect(() => {
    const subs = [
      player.addListener?.("playingChange", (e: { isPlaying: boolean }) => {
        if (e.isPlaying && !standingDown.current) setEngaged(true);
      }),
      player.addListener?.("mutedChange", (e: { muted: boolean }) => {
        if (gif) return;
        player.audioMixingMode = e.muted ? SILENT_MIXING : AUDIBLE_MIXING;
        setAudible(!e.muted);
      }),
    ];
    return () => subs.forEach((s) => s?.remove());
  }, [player, gif]);

  // A video with sound holds the playback session (Silent switch ignored),
  // is the only one talking, and gives audio back when it stops.
  useEffect(() => {
    if (!audible || !engaged) return undefined;
    const release = holdPlaybackSession("inline");
    const hush = takeVoice(() => {
      try {
        player.pause();
      } catch {
        /* released */
      }
      setEngaged(false);
    });
    return () => {
      hush();
      release();
    };
  }, [audible, engaged, player]);

  const resume = useRef(false);
  const wasAudible = useRef(audible);
  wasAudible.current = audible;
  useEffect(() => {
    try {
      if (standDown) {
        // `playing` is false while it loads too: that one was on its way.
        resume.current =
          !wasAudible.current &&
          (player.playing !== false || player.status !== "readyToPlay");
        player.pause();
        setEngaged(false);
      } else if (resume.current) {
        resume.current = false;
        player.play();
      }
    } catch {
      /* released */
    }
  }, [standDown, player]);

  const video = (
    <VideoSurface
      player={player}
      uri={uri}
      fallbackUri={fallbackUri}
      poster={poster}
      posterFit="cover"
      playing={!standDown && !paused}
      controls={!gif}
      style={StyleSheet.absoluteFill}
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
