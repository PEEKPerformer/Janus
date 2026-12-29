import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { InlineVideo } from "../components/InlineVideo";
import { videoSource } from "../components/VideoSurface";
import { __resetOffline, __setOffline } from "../../app/offline";

const HLS = "https://v.redd.it/abc/HLSPlaylist.m3u8";
const MP4 = "https://v.redd.it/abc/DASH_720.mp4";
const POSTER = "https://preview.redd.it/abc.jpg?width=640";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const expoVideo = require("expo-video") as {
  VideoView: React.ComponentType<{ onFirstFrameRender: () => void }>;
  __players: {
    source: unknown;
    play: jest.Mock;
    replaceAsync: jest.Mock;
    addListener: jest.Mock;
  }[];
  __resetPlayers: () => void;
};
const player = () => expoVideo.__players[0];

/** Playing a feed video, the way a tap gets it there. */
function play() {
  render(<InlineVideo uri={HLS} fallbackUri={MP4} poster={POSTER} />);
  fireEvent.press(screen.getByLabelText("Play video"));
}
const status = (value: string) =>
  act(async () => {
    for (const [event, fn] of player().addListener.mock.calls)
      if (event === "statusChange") fn({ status: value });
  });
const firstFrame = () =>
  act(() =>
    screen.UNSAFE_getByType(expoVideo.VideoView).props.onFirstFrameRender(),
  );

beforeEach(() => {
  expoVideo.__resetPlayers();
});
afterEach(() => {
  act(() => __setOffline(false));
  __resetOffline();
});

describe("a video starting", () => {
  it("keeps its poster up until there's a frame to show", () => {
    play();
    expect(screen.getByTestId("video-poster").props.source.uri).toBe(POSTER);
    firstFrame();
    expect(screen.queryByTestId("video-poster")).toBeNull();
  });

  it("spins over the poster when that takes a while", () => {
    jest.useFakeTimers();
    try {
      play();
      expect(screen.queryByLabelText("Loading video")).toBeNull();
      act(() => jest.advanceTimersByTime(400));
      expect(screen.getByLabelText("Loading video")).toBeTruthy();
      firstFrame();
      expect(screen.queryByLabelText("Loading video")).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("a video that won't play", () => {
  it("tries its other rendition before saying anything", async () => {
    play();
    player().play.mockClear();
    await status("error");
    expect(player().replaceAsync).toHaveBeenCalledWith(MP4);
    expect(player().play).toHaveBeenCalled();
    expect(screen.queryByText("Couldn't play this video.")).toBeNull();
  });

  it("then says so, and starts over on request", async () => {
    play();
    await status("error");
    await status("error");
    expect(screen.getByText("Couldn't play this video.")).toBeTruthy();
    player().replaceAsync.mockClear();
    await act(async () => {
      fireEvent.press(screen.getByText("Try again"));
    });
    expect(player().replaceAsync).toHaveBeenCalledWith(HLS);
    expect(screen.queryByText("Couldn't play this video.")).toBeNull();
  });

  it("offline, says why, and plays by itself once back online", async () => {
    play();
    act(() => __setOffline(true));
    await status("error");
    await status("error");
    expect(screen.getByText("This needs a connection.")).toBeTruthy();
    player().replaceAsync.mockClear();
    await act(async () => __setOffline(false));
    expect(player().replaceAsync).toHaveBeenCalledWith(HLS);
    expect(screen.queryByText("This needs a connection.")).toBeNull();
  });
});

describe("videoSource", () => {
  it("labels an HLS playlist iOS wouldn't recognise by its name", () => {
    const escaped = "https://v.redd.it/abc/HLSPlaylist%2Em3u8";
    expect(videoSource(escaped)).toEqual({ uri: escaped, contentType: "hls" });
    expect(videoSource(HLS)).toBe(HLS);
    expect(videoSource(MP4)).toBe(MP4);
  });
});
