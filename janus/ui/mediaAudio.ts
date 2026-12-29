import { useEffect, useRef, useSyncExternalStore } from "react";
import { requireOptionalNativeModule } from "expo-modules-core";
import type { AudioMixingMode, VideoPlayer } from "expo-video";

/**
 * Janus's audio policy for video — who may make sound, and what happens to
 * the user's own music/podcast.
 *
 *  - Clips that never make sound (feed autoplay, GIF loops, gallery-grid
 *    previews) use {@link SILENT_MIXING}: they mix with other audio, so a
 *    muted clip scrolling past never stops the user's music. (expo-video's
 *    native default is `doNotMix`, which interrupts other apps even while
 *    muted.)
 *  - The Reel uses {@link REEL_MIXING} (`auto`): while a clip is audible the
 *    session is non-mixable, so Music/Spotify pause, like TikTok; muted, it
 *    mixes and they keep playing.
 *  - The playback category plays through the Ring/Silent switch.
 *    {@link holdPlaybackSession} prepares it before the first frame, and on
 *    release deactivates with notify-others so the interrupted app resumes
 *    (modules/janus-audio). expo-video alone never gives audio back. That
 *    stops silent clips too, so they use {@link usePlayThroughHandBack}.
 *
 * The Reel's mute state lives here too: the Settings default ("Reel starts
 * muted"), overridden for the rest of the app session by the rail's button.
 */

/** Mixing for clips that are always muted: never interrupt other audio. */
export const SILENT_MIXING: AudioMixingMode = "mixWithOthers";
/** Mixing for clips with sound: interrupt other audio only while audible. */
export const AUDIBLE_MIXING: AudioMixingMode = "auto";
/** The Reel plays with sound. */
export const REEL_MIXING: AudioMixingMode = AUDIBLE_MIXING;

/**
 * Wait this long after the last holder lets go before deactivating: the
 * closing Reel's players are released by then (deactivating under a running
 * player stops it), and re-entering within the window keeps the session.
 */
export const RELEASE_DELAY_MS = 400;

// --- Native bridge -----------------------------------------------------------

export interface AudioSnapshot {
  event?: string;
  category?: string;
  mode?: string;
  mixWithOthers?: boolean;
  duckOthers?: boolean;
  otherAudioPlaying?: boolean;
  error?: string;
}

export interface JanusAudioNative {
  preparePlayback(): Promise<AudioSnapshot>;
  deactivate(): Promise<AudioSnapshot>;
  snapshot(): AudioSnapshot;
}

let nativeOverride: JanusAudioNative | null | undefined;

/** The local module (modules/janus-audio); absent in Jest and old builds. */
function nativeAudio(): JanusAudioNative | null {
  if (nativeOverride !== undefined) return nativeOverride;
  try {
    return requireOptionalNativeModule<JanusAudioNative>("JanusAudio");
  } catch {
    return null;
  }
}

/** Test hook: a fake native module (null = absent; undefined = the real one). */
export function __setNativeAudio(n: JanusAudioNative | null | undefined): void {
  nativeOverride = n;
}

/** Every session call, newest last (bounded) — for tests and debugging. */
const history: { call: "preparePlayback" | "deactivate"; tag: string }[] = [];
export function audioSessionHistory(): readonly {
  call: "preparePlayback" | "deactivate";
  tag: string;
}[] {
  return history;
}

async function call(
  which: "preparePlayback" | "deactivate",
  tag: string,
): Promise<void> {
  history.push({ call: which, tag });
  if (history.length > 50) history.shift();
  const n = nativeAudio();
  if (!n) return;
  try {
    const snap = await n[which]();
    // Release builds forward console output to the device log, so the
    // policy is checkable with `log stream` where nothing is audible.
    console.info(`[JanusAudio] ${tag}: ${JSON.stringify(snap)}`);
  } catch (e) {
    console.info(`[JanusAudio] ${tag}: ${which} failed: ${String(e)}`);
  }
}

// --- Session holds -----------------------------------------------------------

let holders = 0;
let releaseTimer: ReturnType<typeof setTimeout> | null = null;
let releasing: Promise<void> | null = null;
const releasedListeners = new Set<() => void>();

/**
 * Hold the playback session while a surface that may play sound is up (the
 * Reel, a tapped-to-play feed video). Returns the release; once the last
 * holder releases, the session is deactivated (other apps resume) after
 * {@link RELEASE_DELAY_MS}. Idempotent release.
 */
export function holdPlaybackSession(tag: string): () => void {
  holders += 1;
  if (releaseTimer) {
    clearTimeout(releaseTimer);
    releaseTimer = null;
    // That release isn't coming: whoever waits on it (a Reel that closed a
    // moment ago) would otherwise count as open until this holder is done.
    releasedListeners.forEach((fn) => fn());
  }
  void call("preparePlayback", tag);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holders = Math.max(0, holders - 1);
    if (holders > 0) return;
    if (releaseTimer) clearTimeout(releaseTimer);
    releaseTimer = setTimeout(() => {
      releaseTimer = null;
      if (holders > 0) return;
      const pickUp = [...bystanders].map((before) => before());
      releasing = call("deactivate", tag).finally(() => {
        releasing = null;
        pickUp.forEach((after) => after());
        if (holders === 0) releasedListeners.forEach((fn) => fn());
      });
    }, RELEASE_DELAY_MS);
  };
}

// --- Silent clips and the hand-back ------------------------------------------

/** Each is asked just before the session ends for what to do just after. */
const bystanders = new Set<() => () => void>();

/**
 * Playing, or about to: `playing` is false while a clip loads too. (Paused and
 * loaded is the only state that means it isn't.)
 */
export function isUnderWay(
  player: Pick<VideoPlayer, "playing" | "status">,
): boolean {
  return player.playing !== false || player.status !== "readyToPlay";
}

/**
 * Keep a clip without sound running when another one gives the audio session
 * back: ending the session stops every player in the app, and nothing else
 * would start this one again. `wanted` is whether it should be playing now; one
 * its viewer paused stays paused.
 */
export function usePlayThroughHandBack(
  player: VideoPlayer,
  wanted: boolean,
): void {
  const latest = useRef(wanted);
  latest.current = wanted;
  useEffect(() => {
    const before = () => {
      let was = false;
      try {
        was = latest.current && isUnderWay(player);
      } catch {
        /* released */
      }
      return () => {
        try {
          if (was && latest.current) player.play();
        } catch {
          /* released */
        }
      };
    };
    bystanders.add(before);
    return () => {
      bystanders.delete(before);
    };
  }, [player]);
}

// --- The Reel is open --------------------------------------------------------

let reelCount = 0;
let reelOpen = false;
const reelListeners = new Set<() => void>();

function setReelOpen(open: boolean): void {
  if (open === reelOpen) return;
  reelOpen = open;
  reelListeners.forEach((fn) => fn());
}

/**
 * The Reel is in front: hold the playback session and tell the screens behind
 * it (feed videos, gallery previews) to stand down. They resume only after the
 * session has been handed back, so their players never run into the
 * deactivation. Returns the leave function (call when it's covered or closed).
 */
export function enterReelAudio(): () => void {
  reelCount += 1;
  setReelOpen(true);
  const release = holdPlaybackSession("reel");
  let left = false;
  return () => {
    if (left) return;
    left = true;
    reelCount = Math.max(0, reelCount - 1);
    if (reelCount > 0) {
      release();
      return;
    }
    const done = () => {
      releasedListeners.delete(done);
      if (reelCount === 0) setReelOpen(false);
    };
    releasedListeners.add(done);
    release();
    // Someone else still holds the session (a feed video with sound): the
    // Reel is closed regardless.
    if (holders > 0) done();
  };
}

export function isReelOpen(): boolean {
  return reelOpen;
}

function subscribeReel(fn: () => void): () => void {
  reelListeners.add(fn);
  return () => {
    reelListeners.delete(fn);
  };
}

/** True while the Reel covers the app (screens behind it pause their media). */
export function useReelOpen(): boolean {
  return useSyncExternalStore(subscribeReel, isReelOpen, isReelOpen);
}

// --- Reel mute ---------------------------------------------------------------

let mutedOverride: boolean | null = null;
const muteListeners = new Set<() => void>();
const readOverride = () => mutedOverride;

function subscribeMute(fn: () => void): () => void {
  muteListeners.add(fn);
  return () => {
    muteListeners.delete(fn);
  };
}

/** The rail's mute button: holds for the rest of the app session. */
export function setReelMuted(muted: boolean): void {
  if (mutedOverride === muted) return;
  mutedOverride = muted;
  muteListeners.forEach((fn) => fn());
}

/** Forget the session's choice (the Settings default applies again). */
export function resetReelMuted(): void {
  if (mutedOverride === null) return;
  mutedOverride = null;
  muteListeners.forEach((fn) => fn());
}

/** Whether Reel clips are muted: this session's choice, else the setting. */
export function reelMuted(startsMuted: boolean): boolean {
  return mutedOverride ?? startsMuted;
}

export function useReelMuted(startsMuted: boolean): boolean {
  const override = useSyncExternalStore(
    subscribeMute,
    readOverride,
    readOverride,
  );
  return override ?? startsMuted;
}

/** Test hook: back to a fresh app session. */
export function __resetMediaAudio(): void {
  if (releaseTimer) clearTimeout(releaseTimer);
  releaseTimer = null;
  releasing = null;
  holders = 0;
  reelCount = 0;
  reelOpen = false;
  mutedOverride = null;
  history.length = 0;
  releasedListeners.clear();
}

/** Test hook: resolves once a pending deactivation has finished. */
export async function __flushAudioRelease(): Promise<void> {
  if (releasing) await releasing;
}
