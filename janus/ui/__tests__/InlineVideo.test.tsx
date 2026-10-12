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
