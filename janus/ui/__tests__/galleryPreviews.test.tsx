import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { NavigationContext } from "@react-navigation/native";
import { GalleryGrid, galleryCells } from "../components/GalleryGrid";
import { SettingsProvider } from "../SettingsContext";
import { DEFAULT_SETTINGS, type JanusSettings } from "../../app/settingsStore";
import { mapLemmyPost } from "../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../sources/lemmy/__fixtures__/lemmySamples";
import type { MediaItem, Post } from "../../core/model";
import { __setReduceMotion } from "../motion";
import {
  __resetMediaAudio,
  enterReelAudio,
  holdPlaybackSession,
  RELEASE_DELAY_MS,
} from "../mediaAudio";
import {
  autoPreviewAllowed,
  maxPlayingFor,
  pickPlaying,
  previewSource,
} from "../galleryPlayback";
import { __resetOffline, __setOffline } from "../../app/offline";

// Low Power Mode, steerable per test (the real read is a native ProcessInfo call).
let mockLowPower = false;
jest.mock("../../app/aiLensConditions", () => ({
  readConditions: () => ({
    lowPower: mockLowPower,
    thermal: "nominal",
    active: true,
  }),
  subscribeConditions: () => () => {},
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const expoVideo = require("expo-video") as {
  __players: {
    source: unknown;
    muted: boolean;
    loop: boolean;
    audioMixingMode: string;
    play: jest.Mock;
    release: jest.Mock;
  }[];
  __resetPlayers: () => void;
};

const base = mapLemmyPost(lemmyListFixture.posts[0], "lemmy.world");
function post(n: number, media: MediaItem, extra: Partial<Post> = {}): Post {
  return {
    ...base,
    id: `${base.id}-p${n}` as Post["id"],
    title: `Post ${n}`,
    media: [media],
    ...extra,
  };
}
const gifVideo = (n: number): MediaItem => ({
  kind: "video",
  url: `https://preview.redd.it/clip${n}.mp4`,
  thumbnailUrl: `https://preview.redd.it/clip${n}.jpg`,
  isGif: true,
  isNSFW: false,
});
const gifImage = (n: number): MediaItem => ({
  kind: "image",
  url: `https://lemmy.world/pictrs/image/anim${n}.gif`,
  thumbnailUrl: `https://lemmy.world/pictrs/image/anim${n}-still.jpg`,
  isNSFW: false,
});
const video = (n: number): MediaItem => ({
  kind: "video",
  url: `https://v.redd.it/v${n}/DASH_720.mp4`,
  hlsUrl: `https://v.redd.it/v${n}/HLSPlaylist.m3u8`,
  thumbnailUrl: `https://preview.redd.it/v${n}.jpg`,
  isNSFW: false,
});
const photo: MediaItem = {
  kind: "image",
  url: "https://i.redd.it/photo.jpg",
  thumbnailUrl: "https://preview.redd.it/photo.jpg",
  isNSFW: false,
};

const noop = () => {};
function grid(posts: Post[], settings?: Partial<JanusSettings>) {
  return (
    <SettingsProvider initial={{ ...DEFAULT_SETTINGS, ...settings }}>
      <GalleryGrid
        posts={posts}
        onPressPost={noop}
        onEndReached={noop}
        refreshing={false}
        onRefresh={noop}
        atEnd
      />
    </SettingsProvider>
  );
}

/** Render at a phone's width (2 columns → 2 concurrent previews). */
function renderPhone(posts: Post[], settings?: Partial<JanusSettings>) {
  const view = render(grid(posts, settings));
  fireEvent(screen.getByTestId("gallery-grid"), "layout", {
    nativeEvent: { layout: { width: 390, height: 800 } },
  });
  return view;
}

/** Drive the grid's playback viewability callback with these posts on screen. */
function showOnScreen(posts: Post[], all: Post[] = posts) {
  const cells = galleryCells(all);
  const pairs = screen.UNSAFE_root.findAll(
    (n: { props: Record<string, unknown> }) =>
      Array.isArray(n.props.viewabilityConfigCallbackPairs),
  )[0].props.viewabilityConfigCallbackPairs as {
    onViewableItemsChanged: (info: {
      viewableItems: unknown[];
      changed: unknown[];
    }) => void;
  }[];
  const viewable = posts.map((p) => {
    const index = cells.findIndex((c) => c.post.id === p.id);
    return {
      item: cells[index],
      index,
      key: cells[index].key,
      isViewable: true,
    };
  });
  act(() => {
    for (const pair of pairs)
      pair.onViewableItemsChanged({ viewableItems: viewable, changed: [] });
  });
}

const previews = () =>
  screen.queryAllByTestId(/^gallery-preview-/).map((n) => n.props.testID);

beforeEach(() => {
  mockLowPower = false;
  __setReduceMotion(false);
  __resetMediaAudio();
  expoVideo.__resetPlayers();
});
afterEach(() => {
  __setReduceMotion(undefined);
  __resetOffline();
});

describe("galleryPlayback (pure)", () => {
  it("previewSource: GIF image → its animated original; GIF clip → mp4; video → HLS", () => {
    expect(previewSource(gifImage(1))).toEqual({
      kind: "gif",
      uri: "https://lemmy.world/pictrs/image/anim1.gif",
    });
    expect(previewSource(gifVideo(1))).toEqual({
      kind: "gifVideo",
      uri: "https://preview.redd.it/clip1.mp4",
    });
    expect(previewSource(video(1))).toEqual({
      kind: "video",
      uri: "https://v.redd.it/v1/HLSPlaylist.m3u8",
    });
    expect(previewSource(photo)).toBeUndefined();
  });

  it("offline: no video downloads; an unpacked GIF stays a still", () => {
    expect(previewSource(video(1), { offline: true })).toBeUndefined();
    expect(previewSource(gifVideo(1), { offline: true })).toBeUndefined();
    expect(
      previewSource(gifImage(1), { offline: true, packed: true }),
    ).toBeUndefined();
  });

  it("autoPreviewAllowed: Reduce Motion / Low Power / data saver / Reel → nothing; videos follow Autoplay", () => {
    const on = {
      reduceMotion: false,
      lowPower: false,
      dataSaver: false,
      reelOpen: false,
      autoplayVideo: true,
    };
    expect(autoPreviewAllowed("gif", on)).toBe(true);
    expect(autoPreviewAllowed("video", on)).toBe(true);
    expect(autoPreviewAllowed("video", { ...on, autoplayVideo: false })).toBe(
      false,
    );
    expect(autoPreviewAllowed("gif", { ...on, autoplayVideo: false })).toBe(
      true,
    );
    for (const k of [
      "reduceMotion",
      "lowPower",
      "dataSaver",
      "reelOpen",
    ] as const)
      expect(autoPreviewAllowed("gifVideo", { ...on, [k]: true })).toBe(false);
  });

  it("pickPlaying: the N cells nearest the viewport centre", () => {
    const cells = [0, 1, 2, 3, 4, 5].map((i) => ({
      key: `c${i}`,
      top: i * 200,
      height: 200,
    }));
    // Viewport 300..1100 → centre 700: c3 (700) then c2/c4 (600 / 800 tie → higher first).
    expect(pickPlaying(cells, 300, 800, 2)).toEqual(["c3", "c2"]);
    expect(pickPlaying(cells, 300, 800, 3)).toEqual(["c3", "c2", "c4"]);
    expect(pickPlaying(cells, 0, 800, 0)).toEqual([]);
    expect(maxPlayingFor(2)).toBe(2);
    expect(maxPlayingFor(4)).toBe(3);
  });
});

describe("GalleryGrid live previews", () => {
  const gifs = [1, 2, 3, 4, 5].map((n) => post(n, gifVideo(n)));

  it("only N visible cells play (2 on a phone grid, 3 on iPad), as muted silent-mixing loops", () => {
    renderPhone(gifs);
    // Nothing plays before anything is on screen.
    expect(previews()).toEqual([]);
    showOnScreen(gifs);
    expect(previews()).toHaveLength(2);
    expect(expoVideo.__players).toHaveLength(2);
    for (const p of expoVideo.__players) {
      expect(p.muted).toBe(true);
      expect(p.loop).toBe(true);
      expect(p.audioMixingMode).toBe("mixWithOthers");
      expect(p.play).toHaveBeenCalled();
    }
  });

  it("an iPad-width grid (4 columns) plays 3", () => {
    render(grid(gifs));
    fireEvent(screen.getByTestId("gallery-grid"), "layout", {
      nativeEvent: { layout: { width: 760, height: 1000 } },
    });
    showOnScreen(gifs);
    expect(previews()).toHaveLength(3);
  });

  it("a cell scrolled off screen unmounts (releases) its player", () => {
    renderPhone(gifs);
    showOnScreen(gifs.slice(0, 2));
    const first = [...expoVideo.__players];
    expect(first.map((p) => p.source)).toEqual([
      "https://preview.redd.it/clip1.mp4",
      "https://preview.redd.it/clip2.mp4",
    ]);
    showOnScreen(gifs.slice(3, 5));
    for (const p of first) expect(p.release).toHaveBeenCalled();
    expect(previews()).toHaveLength(2);
    showOnScreen([]);
    expect(previews()).toEqual([]);
    for (const p of expoVideo.__players) expect(p.release).toHaveBeenCalled();
  });

  it("recycling a cell for another post releases the old post's player", () => {
    const view = render(grid([gifs[0]]));
    showOnScreen([gifs[0]]);
    const old = expoVideo.__players[0];
    expect(old.release).not.toHaveBeenCalled();
    // Same slot, a different post (a refresh replaced the feed).
    view.rerender(grid([gifs[1]]));
    showOnScreen([gifs[1]]);
    expect(old.release).toHaveBeenCalled();
    expect(expoVideo.__players[expoVideo.__players.length - 1].source).toBe(
      "https://preview.redd.it/clip2.mp4",
    );
  });

  it("GIF images animate through expo-image over a still poster", () => {
    const p = post(9, gifImage(9));
    render(grid([p]));
    const poster = screen.getByTestId(`gallery-img-${p.id}`);
    expect(poster.props.autoplay).toBe(false);
    expect(poster.props.source.uri).toBe(gifImage(9).thumbnailUrl);
    showOnScreen([p]);
    const layer = screen.getByTestId("gallery-preview-gif");
    const img = layer.findAll(
      (n: { props: Record<string, unknown> }) => n.props.autoplay === true,
    )[0];
    expect(img.props.source.uri).toBe(gifImage(9).url);
    // The poster keeps its box: no layout shift.
    expect(screen.getByTestId(`gallery-img-${p.id}`).props.style.width).toBe(
      poster.props.style.width,
    );
  });

  it("Reduce Motion keeps every cell a still (the play badge stays)", () => {
    __setReduceMotion(true);
    render(grid(gifs));
    showOnScreen(gifs);
    expect(previews()).toEqual([]);
    expect(screen.getAllByText("GIF").length).toBeGreaterThan(0);
  });

  it("Low Power Mode keeps every cell a still", () => {
    mockLowPower = true;
    render(grid(gifs));
    showOnScreen(gifs);
    expect(previews()).toEqual([]);
  });

  it("Autoplay off: video previews stay posters, GIFs still loop", () => {
    const vids = [post(20, video(20)), post(21, gifVideo(21))];
    render(grid(vids, { autoplayVideo: false }));
    showOnScreen(vids);
    expect(previews()).toEqual(["gallery-preview-gifVideo"]);
  });

  it("Autoplay on: a video preview plays muted from its HLS playlist", () => {
    const vids = [post(22, video(22))];
    render(grid(vids, { autoplayVideo: true }));
    showOnScreen(vids);
    expect(previews()).toEqual(["gallery-preview-video"]);
    expect(expoVideo.__players[0].source).toBe(
      "https://v.redd.it/v22/HLSPlaylist.m3u8",
    );
    expect(expoVideo.__players[0].muted).toBe(true);
  });

  it("offline: videos never start downloading", () => {
    __setOffline(true);
    const vids = [post(23, video(23)), post(24, gifVideo(24))];
    render(grid(vids, { autoplayVideo: true }));
    showOnScreen(vids);
    expect(previews()).toEqual([]);
  });

  it("an obscured (NSFW) cell never animates", () => {
    const nsfw = post(30, gifVideo(30), { isNSFW: true });
    render(grid([nsfw]));
    showOnScreen([nsfw]);
    expect(previews()).toEqual([]);
  });

  it("starts again after a post's video hands the audio session back", async () => {
    jest.useFakeTimers();
    try {
      renderPhone(gifs);
      showOnScreen(gifs);
      const { play } = expoVideo.__players[0];
      play.mockClear();
      // You're back from the post before its session has ended.
      act(() => holdPlaybackSession("inline")());
      await act(async () => {
        jest.advanceTimersByTime(RELEASE_DELAY_MS);
      });
      expect(play).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it("stands down while the Reel covers the grid, and resumes after", async () => {
    jest.useFakeTimers();
    try {
      render(grid(gifs.slice(0, 1)));
      showOnScreen(gifs.slice(0, 1));
      expect(previews()).toHaveLength(1);
      let leave: () => void = () => {};
      act(() => {
        leave = enterReelAudio();
      });
      expect(previews()).toEqual([]);
      act(() => leave());
      await act(async () => {
        jest.advanceTimersByTime(1000);
      });
      expect(previews()).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it("stands down while any screen covers it (a post opened from the Reel)", () => {
    const on: Record<string, () => void> = {};
    const nav = {
      isFocused: () => true,
      addListener: (e: string, fn: () => void) => {
        on[e] = fn;
        return () => {};
      },
    };
    render(
      <NavigationContext.Provider value={nav as never}>
        {grid(gifs.slice(0, 1))}
      </NavigationContext.Provider>,
    );
    showOnScreen(gifs.slice(0, 1));
    expect(previews()).toHaveLength(1);
    act(() => on.blur());
    expect(previews()).toEqual([]);
    act(() => on.focus());
    expect(previews()).toHaveLength(1);
  });

  it("VoiceOver: says GIF/video, and Play/Pause preview toggles the cell", () => {
    const p = post(40, gifVideo(40));
    const v = post(41, video(41));
    __setReduceMotion(true);
    render(grid([p, v], { autoplayVideo: false }));
    showOnScreen([p, v]);
    const cells = screen.getAllByTestId("gallery-cell");
    expect(cells[0].props.accessibilityLabel).toMatch(/^GIF post: Post 40/);
    expect(cells[1].props.accessibilityLabel).toMatch(/^video post: Post 41/);
    const names = (i: number) =>
      screen
        .getAllByTestId("gallery-cell")
        [i].props.accessibilityActions.map((a: { name: string }) => a.name);
    expect(names(0)[0]).toBe("Play preview");
    fireEvent(cells[0], "accessibilityAction", {
      nativeEvent: { actionName: "Play preview" },
    });
    expect(previews()).toEqual(["gallery-preview-gifVideo"]);
    expect(names(0)[0]).toBe("Pause preview");
    fireEvent(screen.getAllByTestId("gallery-cell")[0], "accessibilityAction", {
      nativeEvent: { actionName: "Pause preview" },
    });
    expect(previews()).toEqual([]);
  });

  it("a photo cell has no preview action", () => {
    const p = post(50, photo);
    render(grid([p]));
    showOnScreen([p]);
    expect(previews()).toEqual([]);
    const actions = (
      screen.getByTestId("gallery-cell").props.accessibilityActions ?? []
    ).map((a: { name: string }) => a.name);
    expect(actions).not.toContain("Play preview");
  });
});
