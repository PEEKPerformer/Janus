import {
  __flushAudioRelease,
  __resetMediaAudio,
  __setNativeAudio,
  audioSessionHistory,
  enterReelAudio,
  holdPlaybackSession,
  isReelOpen,
  reelMuted,
  RELEASE_DELAY_MS,
  resetReelMuted,
  setReelMuted,
  type JanusAudioNative,
} from "../mediaAudio";

function fakeNative(): JanusAudioNative & {
  preparePlayback: jest.Mock;
  deactivate: jest.Mock;
} {
  return {
    preparePlayback: jest.fn(async () => ({
      event: "preparePlayback",
      category: "AVAudioSessionCategoryPlayback",
      mixWithOthers: true,
    })),
    deactivate: jest.fn(async () => ({
      event: "deactivate",
      category: "AVAudioSessionCategoryPlayback",
      mixWithOthers: true,
    })),
    snapshot: jest.fn(() => ({})),
  };
}

let native: ReturnType<typeof fakeNative>;
let info: jest.SpyInstance;
beforeEach(() => {
  jest.useFakeTimers();
  __resetMediaAudio();
  native = fakeNative();
  __setNativeAudio(native);
  info = jest.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => {
  jest.useRealTimers();
  __setNativeAudio(undefined);
  info.mockRestore();
});

describe("playback session holds", () => {
  it("prepares the playback category on hold, deactivates after the last release", async () => {
    const release = holdPlaybackSession("reel");
    expect(native.preparePlayback).toHaveBeenCalledTimes(1);
    release();
    // Not straight away: the closing surface's players are still releasing.
    expect(native.deactivate).not.toHaveBeenCalled();
    jest.advanceTimersByTime(RELEASE_DELAY_MS);
    expect(native.deactivate).toHaveBeenCalledTimes(1);
    await __flushAudioRelease();
    // The native result is logged for on-device verification.
    expect(info).toHaveBeenCalledWith(
      expect.stringMatching(/^\[JanusAudio\] reel: .*deactivate/),
    );
  });

  it("keeps the session while any holder remains; release is idempotent", () => {
    const a = holdPlaybackSession("reel");
    const b = holdPlaybackSession("inline");
    a();
    a();
    jest.advanceTimersByTime(RELEASE_DELAY_MS * 2);
    expect(native.deactivate).not.toHaveBeenCalled();
    b();
    jest.advanceTimersByTime(RELEASE_DELAY_MS);
    expect(native.deactivate).toHaveBeenCalledTimes(1);
  });

  it("re-holding inside the release window keeps the session (no flap)", () => {
    holdPlaybackSession("reel")();
    jest.advanceTimersByTime(RELEASE_DELAY_MS / 2);
    const again = holdPlaybackSession("reel");
    jest.advanceTimersByTime(RELEASE_DELAY_MS * 2);
    expect(native.deactivate).not.toHaveBeenCalled();
    again();
    jest.advanceTimersByTime(RELEASE_DELAY_MS);
    expect(native.deactivate).toHaveBeenCalledTimes(1);
  });

  it("is a no-op without the native module (Jest, old builds)", () => {
    __setNativeAudio(null);
    const release = holdPlaybackSession("reel");
    release();
    jest.advanceTimersByTime(RELEASE_DELAY_MS);
    expect(audioSessionHistory().map((h) => h.call)).toEqual([
      "preparePlayback",
      "deactivate",
    ]);
  });
});

describe("the Reel is open", () => {
  it("is open from enter until the session has been handed back", async () => {
    const leave = enterReelAudio();
    expect(isReelOpen()).toBe(true);
    leave();
    expect(isReelOpen()).toBe(true);
    jest.advanceTimersByTime(RELEASE_DELAY_MS);
    await __flushAudioRelease();
    expect(isReelOpen()).toBe(false);
    expect(native.deactivate).toHaveBeenCalledTimes(1);
  });
});

describe("something plays in the moment after the Reel is left", () => {
  // Opening the comments from the Reel and pressing play in the post.
  it("it keeps the session, and the Reel no longer counts as open", () => {
    const leave = enterReelAudio();
    leave();
    const release = holdPlaybackSession("inline");
    expect(isReelOpen()).toBe(false);
    jest.advanceTimersByTime(RELEASE_DELAY_MS * 2);
    expect(native.deactivate).not.toHaveBeenCalled();
    release();
  });

  it("going straight back to the Reel leaves it open", () => {
    enterReelAudio()();
    enterReelAudio();
    expect(isReelOpen()).toBe(true);
    jest.advanceTimersByTime(RELEASE_DELAY_MS * 2);
    expect(isReelOpen()).toBe(true);
  });
});

describe("Reel mute", () => {
  it("follows the setting until the rail overrides it for the session", () => {
    expect(reelMuted(false)).toBe(false);
    expect(reelMuted(true)).toBe(true);
    setReelMuted(true);
    expect(reelMuted(false)).toBe(true);
    setReelMuted(false);
    expect(reelMuted(true)).toBe(false);
    resetReelMuted();
    expect(reelMuted(true)).toBe(true);
  });
});
