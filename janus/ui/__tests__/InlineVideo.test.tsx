import React from "react";
import { AccessibilityInfo } from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { NavigationContext } from "@react-navigation/native";
import { InlineVideo } from "../components/InlineVideo";
import { PostCard } from "../components/PostCard";
import { SettingsProvider } from "../SettingsContext";
import { DEFAULT_SETTINGS } from "../../app/settingsStore";
import { useListStage } from "../mediaStage";
import type { Post } from "../../core/model";
import { mapLemmyPost } from "../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../sources/lemmy/__fixtures__/lemmySamples";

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
    VideoView: React.ComponentType<{
      onFullscreenEnter: () => void;
      onFullscreenExit: () => void;
    }>;
    __players: {
      source: unknown;
      muted: boolean;
      audioMixingMode: string;
      play: jest.Mock;
      pause: jest.Mock;
      addListener: jest.Mock;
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

  /** Fire a player event, as the native player would. */
  const emit = (
    p: { addListener: jest.Mock },
    event: string,
    payload: object,
  ) =>
    act(() => {
      for (const [name, fn] of p.addListener.mock.calls)
        if (name === event) fn(payload);
    });
  const calls = () => audio.audioSessionHistory().map((h) => h.call);

  /** A screen whose focus the test drives. */
  function fakeNavigation() {
    const on: Record<string, () => void> = {};
    return {
      go: (event: "focus" | "blur") => act(() => on[event]?.()),
      nav: {
        isFocused: () => true,
        addListener: (e: string, fn: () => void) => {
          on[e] = fn;
          return () => {};
        },
      } as never,
    };
  }

  it("a video with sound stops when a screen covers it, and stays stopped", async () => {
    jest.useFakeTimers();
    try {
      const { nav, go } = fakeNavigation();
      render(
        <NavigationContext.Provider value={nav}>
          <InlineVideo uri="https://v/clip.mp4" />
        </NavigationContext.Provider>,
      );
      fireEvent.press(screen.getByLabelText("Play video"));
      const p = last();
      expect(p.pause).not.toHaveBeenCalled();
      go("blur");
      expect(p.pause).toHaveBeenCalled();
      // The user's own music can come back.
      await act(async () => {
        jest.advanceTimersByTime(audio.RELEASE_DELAY_MS);
      });
      expect(calls()).toEqual(["preparePlayback", "deactivate"]);
      p.play.mockClear();
      go("focus");
      expect(p.play).not.toHaveBeenCalled();
      // Pressing play in the player takes the session again.
      emit(p, "playingChange", { isPlaying: true });
      expect(calls()).toEqual([
        "preparePlayback",
        "deactivate",
        "preparePlayback",
      ]);
    } finally {
      jest.useRealTimers();
    }
  });

  it("a GIF covered by a screen picks up again when it's back", async () => {
    const { nav, go } = fakeNavigation();
    render(
      <NavigationContext.Provider value={nav}>
        <InlineVideo uri="https://v/clip.mp4" gif />
      </NavigationContext.Provider>,
    );
    const p = last();
    p.play.mockClear();
    go("blur");
    expect(p.pause).toHaveBeenCalled();
    go("focus");
    expect(p.play).toHaveBeenCalledTimes(1);
  });

  it("only one video talks at a time", async () => {
    render(
      <>
        <InlineVideo uri="https://v/a.mp4" />
        <InlineVideo uri="https://v/b.mp4" />
      </>,
    );
    fireEvent.press(screen.getAllByLabelText("Play video")[0]);
    const a = last();
    fireEvent.press(screen.getByLabelText("Play video"));
    const b = last();
    expect(b).not.toBe(a);
    expect(a.pause).toHaveBeenCalled();
    expect(b.pause).not.toHaveBeenCalled();
    // Back to the first one from its own controls.
    emit(a, "playingChange", { isPlaying: true });
    expect(b.pause).toHaveBeenCalled();
  });

  it("unmuting an autoplayed clip gives it the audio session", async () => {
    render(<InlineVideo uri="https://v/clip.mp4" autoplay />);
    const p = last();
    expect(calls()).toEqual([]);
    emit(p, "mutedChange", { muted: false });
    expect(p.audioMixingMode).toBe("auto");
    expect(calls()).toEqual(["preparePlayback"]);
  });

  describe("when another clip hands the audio session back", () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());
    /** Something with sound comes and goes; true once the session has ended. */
    const handBack = async () => {
      act(() => audio.holdPlaybackSession("inline")());
      await act(async () => {
        jest.advanceTimersByTime(audio.RELEASE_DELAY_MS);
      });
      return calls().at(-1) === "deactivate";
    };

    it("a silent one starts again: ending the session stopped it too", async () => {
      render(<InlineVideo uri="https://v/clip.mp4" autoplay />);
      last().play.mockClear();
      expect(await handBack()).toBe(true);
      expect(last().play).toHaveBeenCalledTimes(1);
    });

    it("one you paused stays paused", async () => {
      render(
        <>
          <InlineVideo uri="https://v/loop.mp4" gif />
          <InlineVideo uri="https://v/clip.mp4" autoplay />
        </>,
      );
      const [gif, clip] = expoVideo.__players;
      fireEvent.press(screen.getByLabelText("Pause GIF"));
      // From the player's own controls.
      Object.assign(clip, { playing: false, status: "readyToPlay" });
      gif.play.mockClear();
      clip.play.mockClear();
      expect(await handBack()).toBe(true);
      expect(gif.play).not.toHaveBeenCalled();
      expect(clip.play).not.toHaveBeenCalled();
    });
  });

  describe("in a list", () => {
    let stage: ReturnType<typeof useListStage<{ id: string }>>;
    const List = ({
      data,
      children,
    }: {
      data: { id: string }[];
      children: React.ReactNode;
    }) => {
      stage = useListStage(data, (d) => d.id);
      return <>{children}</>;
    };
    const report = (...ids: string[]) =>
      act(() =>
        stage[0].onViewableItemsChanged({
          viewableItems: ids.map((id) => ({ item: { id } })) as never,
        }),
      );
    const rows = [{ id: "a" }, { id: "b" }];

    it("a video that scrolls away stops; a GIF resumes on return", () => {
      render(
        <List data={rows}>
          <InlineVideo uri="https://v/a.mp4" itemId="a" />
          <InlineVideo uri="https://v/b.mp4" itemId="b" gif />
        </List>,
      );
      const gif = last();
      fireEvent.press(screen.getByLabelText("Play video"));
      const video = last();
      report("a", "b");
      expect(video.pause).not.toHaveBeenCalled();
      report("c");
      expect(video.pause).toHaveBeenCalled();
      expect(gif.pause).toHaveBeenCalled();
      video.play.mockClear();
      gif.play.mockClear();
      report("a", "b");
      expect(gif.play).toHaveBeenCalled();
      expect(video.play).not.toHaveBeenCalled();
    });

    it("a video watched in fullscreen plays on when the feed moves behind it", () => {
      // Turning the phone lays every row out again at the new width.
      render(
        <List data={rows}>
          <InlineVideo uri="https://v/a.mp4" itemId="a" />
        </List>,
      );
      fireEvent.press(screen.getByLabelText("Play video"));
      const { pause } = last();
      const view = () => screen.UNSAFE_getByType(expoVideo.VideoView).props;
      report("a");
      act(() => view().onFullscreenEnter());
      report("b");
      expect(pause).not.toHaveBeenCalled();
      // Back in the feed, its row counts again.
      act(() => view().onFullscreenExit());
      expect(pause).toHaveBeenCalled();
    });

    it("a list under another screen has no say over the one in front", () => {
      // The same post, scrolled off in the feed a community was opened from.
      const { nav, go } = fakeNavigation();
      render(
        <NavigationContext.Provider value={nav}>
          <List data={rows}>{null}</List>
        </NavigationContext.Provider>,
      );
      report("b");
      go("blur");
      render(<InlineVideo uri="https://v/a.mp4" itemId="a" gif />);
      expect(last().pause).not.toHaveBeenCalled();
    });

    it("new rows aren't judged by the last report (a refresh in place)", () => {
      const tree = (data: { id: string }[]) => (
        <List data={data}>
          <InlineVideo
            key={data[0].id}
            uri="https://v/a.mp4"
            itemId={data[0].id}
            gif
          />
        </List>
      );
      const view = render(tree(rows));
      report("a", "b");
      view.rerender(tree([{ id: "fresh" }]));
      const p = last();
      expect(p.play.mock.invocationCallOrder.at(-1)).toBeGreaterThan(
        p.pause.mock.invocationCallOrder.at(-1) ?? 0,
      );
    });
  });

  describe("a recycled card", () => {
    const base = mapLemmyPost(lemmyListFixture.posts[0], "lemmy.world");
    const video = (id: string, over: Partial<Post> = {}, isGif = false): Post =>
      ({
        ...base,
        id,
        media: [
          {
            kind: "video",
            url: `https://v.redd.it/${id}.mp4`,
            isGif,
            isNSFW: false,
          },
        ],
        ...over,
      }) as Post;
    const card = (post: Post) => (
      <SettingsProvider initial={DEFAULT_SETTINGS}>
        <PostCard post={post} onPress={() => {}} />
      </SettingsProvider>
    );

    it("doesn't start the next post's video because the last one was a GIF", () => {
      const view = render(card(video("gif", {}, true)));
      expect(expoVideo.__players).toHaveLength(1);
      view.rerender(card(video("next")));
      expect(expoVideo.__players).toHaveLength(1);
      expect(screen.getByLabelText("Play video")).toBeTruthy();
    });

    it("keeps a blurred clip covered", () => {
      const view = render(card(video("one")));
      fireEvent.press(screen.getByLabelText("Play video"));
      view.rerender(card(video("two", { isNSFW: true })));
      expect(screen.getByText(/NSFW · tap to play/)).toBeTruthy();
    });
  });

  it("covers a playing GIF when blur is turned on", () => {
    const view = render(<InlineVideo uri="https://v/clip.mp4" gif />);
    expect(screen.getByLabelText("Pause GIF")).toBeTruthy();
    view.rerender(<InlineVideo uri="https://v/clip.mp4" gif obscured />);
    expect(screen.getByText(/NSFW · tap to play/)).toBeTruthy();
  });
});
