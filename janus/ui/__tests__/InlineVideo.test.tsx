import React from "react";
import { AccessibilityInfo } from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { InlineVideo } from "../components/InlineVideo";

describe("InlineVideo (A6/A16: autoplay gated on Reduce Motion)", () => {
  let spy: jest.SpyInstance | undefined;
  afterEach(() => spy?.mockRestore());

  it("autoplays a GIF loop normally", async () => {
    render(<InlineVideo uri="https://v/clip.mp4" gif />);
    await act(async () => {});
    expect(screen.queryByLabelText("Play GIF")).toBeNull();
    expect(screen.getByLabelText("Pause GIF")).toBeTruthy();
  });

  it("under Reduce Motion, autoplay and GIF loops wait for a tap", async () => {
    spy = jest
      .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
      .mockResolvedValue(true);
    render(<InlineVideo uri="https://v/clip.mp4" gif />);
    const play = await screen.findByLabelText("Play GIF");
    fireEvent.press(play);
    // A user-started clip keeps playing.
    expect(screen.getByLabelText("Pause GIF")).toBeTruthy();
  });

  it("once Reduce Motion is known, a new card never mounts its player first (review-wave34 #6)", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("../motion").__setReduceMotion(true);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const player = jest.spyOn(require("expo-video"), "useVideoPlayer");
    render(<InlineVideo uri="https://v/clip.mp4" autoplay />);
    expect(player).not.toHaveBeenCalled();
    player.mockRestore();
    // The very first render: no await, the badge is already there.
    expect(screen.getByLabelText("Play video")).toBeTruthy();
    expect(screen.queryByLabelText("Pause video")).toBeNull();
  });

  it("under Reduce Motion, an autoplay video shows the play badge", async () => {
    spy = jest
      .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
      .mockResolvedValue(true);
    render(<InlineVideo uri="https://v/clip.mp4" autoplay />);
    expect(await screen.findByLabelText("Play video")).toBeTruthy();
  });
});

describe("InlineVideo audio (feed clips never fight the user's music)", () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const expoVideo = require("expo-video") as {
    __players: {
      muted: boolean;
      audioMixingMode: string;
      play: jest.Mock;
      pause: jest.Mock;
    }[];
    __resetPlayers: () => void;
  };
  const audio = require("../mediaAudio") as typeof import("../mediaAudio");
  /* eslint-enable @typescript-eslint/no-require-imports */
  const last = () => expoVideo.__players[expoVideo.__players.length - 1];

  beforeEach(() => {
    audio.__resetMediaAudio();
    expoVideo.__resetPlayers();
  });

  it("autoplay stays muted and mixes with other audio (no session hold)", async () => {
    render(<InlineVideo uri="https://v/clip.mp4" autoplay />);
    await act(async () => {});
    expect(last().muted).toBe(true);
    expect(last().audioMixingMode).toBe("mixWithOthers");
    expect(audio.audioSessionHistory()).toEqual([]);
  });

  it("GIF loops are muted and mix too", async () => {
    render(<InlineVideo uri="https://v/clip.mp4" gif />);
    await act(async () => {});
    expect(last().muted).toBe(true);
    expect(last().audioMixingMode).toBe("mixWithOthers");
  });

  it("tap-to-play has sound and holds the playback session", async () => {
    render(<InlineVideo uri="https://v/clip.mp4" />);
    fireEvent.press(screen.getByLabelText("Play video"));
    await act(async () => {});
    expect(last().muted).toBe(false);
    expect(last().audioMixingMode).toBe("auto");
    expect(audio.audioSessionHistory()).toEqual([
      { call: "preparePlayback", tag: "inline" },
    ]);
  });

  it("pauses while the Reel covers it and resumes afterwards", async () => {
    jest.useFakeTimers();
    try {
      render(<InlineVideo uri="https://v/clip.mp4" autoplay />);
      await act(async () => {});
      const p = last();
      let leave: () => void = () => {};
      act(() => {
        leave = audio.enterReelAudio();
      });
      expect(p.pause).toHaveBeenCalled();
      p.play.mockClear();
      act(() => leave());
      await act(async () => {
        jest.advanceTimersByTime(audio.RELEASE_DELAY_MS);
      });
      expect(p.play).toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });
});
