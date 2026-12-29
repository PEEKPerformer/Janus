/**
 * VideoSurface — a VideoView with what it lacks on its own: the poster until
 * the first frame is up (it is black until then), a spinner while that takes
 * a while, and when a clip won't play, the reason and another try.
 *
 * API:
 *   <VideoSurface player uri fallbackUri? poster? posterFit? playing controls? onFullscreen? style? />
 *     player      — from useVideoPlayer(videoSource(uri))
 *     fallbackUri — tried once, by itself, when `uri` fails (Reddit's HLS
 *                   playlist is sometimes refused while its mp4 plays)
 *     playing     — meant to be playing now: a fresh source starts at once
 *     controls    — the platform's transport bar and fullscreen (default true)
 *     onFullscreen — called with true on the way in and false once back
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { Image } from "expo-image";
import { VideoView, type VideoPlayer, type VideoSource } from "expo-video";
import { useTheme } from "../theme";
import { isHttpUrl } from "../links";
import { useOffline } from "../hooks";
import { usePackImage } from "../usePackImage";
import { MediaError } from "./MediaError";

/** A spinner that shows for less than this reads as a flicker. */
const SPINNER_DELAY_MS = 400;

/**
 * What to hand the player for `uri`. iOS tells HLS by a literal ".m3u8", so a
 * playlist whose dot is escaped has to be labelled.
 */
export function videoSource(uri: string): VideoSource {
  return /%2Em3u8/i.test(uri) ? { uri, contentType: "hls" } : uri;
}

export function VideoSurface({
  player,
  uri,
  fallbackUri,
  poster,
  posterFit = "contain",
  playing,
  controls = true,
  onFullscreen,
  style,
}: {
  player: VideoPlayer;
  uri: string;
  fallbackUri?: string;
  poster?: string;
  posterFit?: "contain" | "cover";
  playing: boolean;
  controls?: boolean;
  onFullscreen?: (fullscreen: boolean) => void;
  style?: StyleProp<ViewStyle>;
}) {
  const t = useTheme();
  const offline = useOffline();
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const wanted = useRef(playing);
  wanted.current = playing;

  const load = useCallback(
    (from: string) => {
      setFailed(false);
      void Promise.resolve(player.replaceAsync(videoSource(from)))
        .then(() => {
          if (wanted.current) player.play();
        })
        // Released meanwhile, or not a URL the player will take.
        .catch(() => setFailed(true));
    },
    [player],
  );

  const triedFallback = useRef(false);
  useEffect(() => {
    const onStatus = (status: string) => {
      if (status === "readyToPlay") setFailed(false);
      if (status !== "error") return;
      if (fallbackUri && fallbackUri !== uri && !triedFallback.current) {
        triedFallback.current = true;
        load(fallbackUri);
      } else {
        setFailed(true);
      }
    };
    const sub = player.addListener?.("statusChange", (e: { status: string }) =>
      onStatus(e.status),
    );
    // It may have failed before anyone was listening.
    onStatus(player.status);
    return () => sub?.remove();
  }, [player, uri, fallbackUri, load]);

  const retry = useCallback(() => {
    triedFallback.current = false;
    load(uri);
  }, [load, uri]);
  // Back online: the clip that needed it doesn't wait to be asked.
  const wasOffline = useRef(offline);
  useEffect(() => {
    const was = wasOffline.current;
    wasOffline.current = offline;
    if (was && !offline && failed) retry();
  }, [offline, failed, retry]);

  const still = usePackImage(isHttpUrl(poster) ? poster : undefined);
  const covered = !ready && !!still.uri && !still.missing;
  // Under the poster (or without a transport bar) nobody else shows one.
  const waiting = playing && !ready && !failed && (covered || !controls);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!waiting) return undefined;
    const id = setTimeout(() => setSlow(true), SPINNER_DELAY_MS);
    return () => {
      clearTimeout(id);
      setSlow(false);
    };
  }, [waiting]);

  return (
    <View style={style}>
      <VideoView
        player={player}
        style={StyleSheet.absoluteFill}
        contentFit="contain"
        nativeControls={controls}
        fullscreenOptions={{ enable: controls }}
        onFullscreenEnter={() => onFullscreen?.(true)}
        onFullscreenExit={() => onFullscreen?.(false)}
        onFirstFrameRender={() => setReady(true)}
      />
      {covered ? (
        <View style={StyleSheet.absoluteFill} pointerEvents="none">
          <Image
            source={{ uri: still.uri }}
            style={StyleSheet.absoluteFill}
            contentFit={posterFit}
            cachePolicy="memory-disk"
            onError={still.onError}
            accessible={false}
            testID="video-poster"
          />
        </View>
      ) : null}
      {failed ? (
        <MediaError
          message={
            offline
              ? "This needs a connection."
              : controls
                ? "Couldn't play this video."
                : "Couldn't play this GIF."
          }
          detail={offline ? "It'll play once you're back online." : undefined}
          onRetry={retry}
          announce={playing}
        />
      ) : waiting && slow ? (
        <View style={styles.center} pointerEvents="none">
          <ActivityIndicator
            color={t.colors.onMedia}
            accessibilityLabel="Loading video"
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  center: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
  },
});
