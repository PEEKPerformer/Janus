import React, { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";
import { useVideoPlayer } from "expo-video";
import { useTheme } from "../theme";
import { isHttpUrl } from "../links";
import { MEDIA_BLACK } from "../mediaColors";
import { useReduceMotion, isReduceMotionOn } from "../motion";
import { noteUsage } from "../../app/usageStats";
import { useDataSaver } from "../dataSaver";
import { takeVoice, useOnStage } from "../mediaStage";
import { usePackImage } from "../usePackImage";
import { PlayBadge } from "./PlayBadge";
import { VideoSurface, videoSource } from "./VideoSurface";
import {
  AUDIBLE_MIXING,
  holdPlaybackSession,
  isUnderWay,
  SILENT_MIXING,
  usePlayThroughHandBack,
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
 * wait for a tap on the play badge (WCAG 2.2.2), like any other video. The
 * data saver does the same.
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
  otherPoster,
  aspectRatio = 1.2,
  obscured = false,
  obscureLabel = "NSFW",
  onStart,
  onLongPress,
  autoplay = false,
  gif = false,
  itemId,
}: {
  /** HLS (.m3u8) or progressive mp4 URL. */
  uri: string;
  /** The other rendition, tried when `uri` won't play. */
  fallbackUri?: string;
  poster?: string;
  /** The still's other copy, for offline (gridSource's `other`). */
  otherPoster?: string;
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
  /**
   * The list row it's in, to pause it off screen. A recycling list must also
   * `key` it by the same id, or the next post in that row inherits "playing".
   */
  itemId?: string;
}) {
  const t = useTheme();
  const reduceMotion = useReduceMotion();
  const saver = useDataSaver();
  // Autoplay starts active+muted, unless the post is obscured (NSFW/spoiler).
  // Seeded from the cached Reduce Motion answer, so a card mounted once that
  // answer is known never starts its player for a frame (review-wave34 #6).
  const [active, setActive] = useState(
    () => (autoplay || gif) && !obscured && !saver && !isReduceMotionOn(),
  );
  // Did the user start it? A tap always plays, even under Reduce Motion.
  // Turning its sound on or opening it full screen counts: they're watching.
  const userStarted = useRef(false);
  useEffect(() => {
    // The Reduce Motion answer arrives async, and Wi-Fi can drop to cellular
    // under a clip: stop one that auto-started.
    if ((reduceMotion || saver) && active && !userStarted.current)
      setActive(false);
  }, [reduceMotion, saver, active]);
  const ratio = Math.min(Math.max(aspectRatio, 0.5), 1.9);
  // "Your Janus": every start of a real video (not a GIF loop) is a play.
  useEffect(() => {
    if (active && !gif) noteUsage("videosPlayed");
  }, [active, gif]);

  const still = usePackImage(
    isHttpUrl(poster) ? poster : undefined,
    undefined,
    otherPoster,
  );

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
          onLongPress={onLongPress}
          fallbackUri={fallbackUri}
          poster={poster}
          // One the data saver held back was tapped to play: it has sound.
          muted={autoplay && !(saver && userStarted.current)}
          gif={gif}
          itemId={itemId}
          onTakenUp={() => {
            userStarted.current = true;
          }}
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
        <PlayBadge />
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
  itemId,
  fallbackUri,
  poster,
  onTakenUp,
}: {
  uri: string;
  onLongPress?: () => void;
  muted?: boolean;
  gif?: boolean;
  itemId?: string;
  fallbackUri?: string;
  poster?: string;
  /** The user turned its sound on, or opened it full screen. */
  onTakenUp: () => void;
}) {
  const silent = muted || gif;
  const takenUp = useRef(onTakenUp);
  takenUp.current = onTakenUp;
  const player = useVideoPlayer(videoSource(uri), (p) => {
    p.loop = silent; // autoplayed (muted) clips and gifs loop
    p.muted = silent;
    // A muted clip must never stop the user's music.
    p.audioMixingMode = silent ? SILENT_MIXING : AUDIBLE_MIXING;
    p.play();
  });
  const [paused, setPaused] = useState(false);
  // Sound on: tapped to play, or autoplayed and unmuted in the player.
  const [audible, setAudible] = useState(!silent);
  // Set down when Janus stops it, up again when it next plays. Only its own
  // pause button leaves it up: buffering looks the same as paused, and giving
  // the session back under a buffering player would stop it.
  const [engaged, setEngaged] = useState(true);
  // In fullscreen its row has no say: turning the phone lays the feed behind
  // it out again, and the card may well end up off screen.
  const [fullscreen, setFullscreen] = useState(false);
  const onStage = useOnStage(fullscreen ? undefined : itemId);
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
        if (!e.muted) takenUp.current();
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
        resume.current = !wasAudible.current && isUnderWay(player);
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
  usePlayThroughHandBack(player, !audible && !standDown && !paused);

  const video = (
    <VideoSurface
      player={player}
      uri={uri}
      fallbackUri={fallbackUri}
      poster={poster}
      posterFit="cover"
      playing={!standDown && !paused}
      controls={!gif}
      onFullscreen={(on) => {
        setFullscreen(on);
        if (on) takenUp.current();
      }}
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
      onLongPress={onLongPress}
      delayLongPress={300}
      accessibilityRole="button"
      accessibilityLabel={paused ? "Resume GIF" : "Pause GIF"}
      style={StyleSheet.absoluteFill}
    >
      {video}
      {paused ? <PlayBadge /> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // Video letterboxing is black in both schemes (by design, not a token).
  frame: { width: "100%", overflow: "hidden", backgroundColor: MEDIA_BLACK },
  overlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
  },
});
