/** "Use less data": smaller pictures, nothing by itself, and calm changes of connection. */
import React from "react";
import { Dimensions, ScrollView } from "react-native";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react-native";
import NetInfo from "@react-native-community/netinfo";
import { Image } from "expo-image";

import { SettingsProvider, useSettings } from "../SettingsContext";
import { DEFAULT_SETTINGS, type JanusSettings } from "../../app/settingsStore";
import {
  __resetOffline,
  __setCellular,
  __setOffline,
  initOffline,
  isOnCellular,
} from "../../app/offline";
import * as offlinePack from "../../app/offlinePack";
import * as packImages from "../../app/packImages";
import { savesData, useDataSaver, usePictureSaving } from "../dataSaver";
import { __resetAskedPictures, gridSource } from "../mediaSize";
import { usePackImage } from "../usePackImage";
import { PostCard } from "../components/PostCard";
import { InlineVideo } from "../components/InlineVideo";
import { GalleryGrid } from "../components/GalleryGrid";
import { Markdown } from "../components/Markdown";
import { PostMedia } from "../screens/post/PostMedia";
import { ImageViewerScreen } from "../screens/ImageViewerScreen";
import { ReelScreen } from "../screens/ReelScreen";
import { MediaPage } from "../screens/settings/MediaPage";
import { useImageLookahead } from "../screens/feed/useImageLookahead";
import { __resetMediaAudio } from "../mediaAudio";
import { renderWithAdapters, settle } from "./testUtils";
import { mapLemmyPost } from "../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../sources/lemmy/__fixtures__/lemmySamples";
import type { MediaItem, Post } from "../../core/model";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const expoVideo = require("expo-video") as {
  __players: {
    source: unknown;
    muted: boolean;
    play: jest.Mock;
    addListener: jest.Mock;
    replaceAsync: jest.Mock;
  }[];
  VideoView: React.ComponentType<{ onFullscreenEnter: () => void }>;
  __resetPlayers: () => void;
};

const base = mapLemmyPost(lemmyListFixture.posts[0], "lemmy.world");
const copy = (n: number, width: number) =>
  `https://preview.redd.it/${n}.jpg?width=${width}`;
const photo = (n: number): MediaItem => ({
  kind: "image",
  url: `https://i.redd.it/${n}.jpg`,
  thumbnailUrl: copy(n, 108),
  width: 4000,
  height: 3000,
  aspectRatio: 4 / 3,
  isNSFW: false,
  variants: [108, 216, 320, 640, 960, 1080].map((width) => ({
    uri: copy(n, width),
    width,
  })),
});
const clip = (n: number): MediaItem => ({
  kind: "video",
  url: `https://v.redd.it/c${n}/DASH_720.mp4`,
  hlsUrl: `https://v.redd.it/c${n}/HLSPlaylist.m3u8`,
  thumbnailUrl: copy(n, 108),
  isNSFW: false,
});
const post = (n: number, ...media: MediaItem[]): Post => ({
  ...base,
  id: `${base.id}-s${n}` as Post["id"],
  title: `Post ${n}`,
  externalLink: undefined,
  media: media.length ? media : [photo(n)],
});

const noop = () => {};
const wrap =
  (over: Partial<JanusSettings>) =>
  ({ children }: { children: React.ReactNode }) => (
    <SettingsProvider initial={{ ...DEFAULT_SETTINGS, ...over }}>
      {children}
    </SettingsProvider>
  );
/** Changes a setting while the rest of `wrap` stays mounted. */
let set: ReturnType<typeof useSettings>["set"];
function Setter() {
  set = useSettings().set;
  return null;
}
const cellular = (on: boolean) => act(() => __setCellular(on));
const offline = (on: boolean) => act(() => __setOffline(on));
/** Every picture on screen, by address. */
const drawn = () =>
  screen
    .UNSAFE_getAllByType(Image as never)
    .map((n) => (n.props.source as { uri?: string })?.uri);
const prefetch = Image.prefetch as jest.Mock;

beforeEach(() => {
  __resetAskedPictures();
  expoVideo.__resetPlayers();
  prefetch.mockClear();
  __setCellular(false);
  __resetMediaAudio();
});
afterEach(() => offline(false));

describe("when it applies", () => {
  it("off, on cellular only, or always", () => {
    expect(savesData("off", true)).toBe(false);
    expect(savesData("cellular", false)).toBe(false);
    expect(savesData("cellular", true)).toBe(true);
    expect(savesData("always", false)).toBe(true);
    // Not known yet: it may be.
    expect(savesData("cellular", undefined)).toBe(true);
    expect(savesData("off", undefined)).toBe(false);
  });

  it("starts small as Janus opens, and settles once the connection is known", () => {
    __resetOffline();
    const { result } = renderHook(() => usePictureSaving("a"), {
      wrapper: wrap({ dataSaver: "cellular" }),
    });
    expect(result.current).toBe(true);
    cellular(false);
    expect(result.current).toBe(false);
  });

  it("follows the connection NetInfo reports, and holds while there's none", () => {
    __resetOffline();
    const listen = NetInfo.addEventListener as jest.Mock;
    listen.mockClear();
    initOffline();
    const [report] = listen.mock.calls[0] as [(s: object) => void];
    const { result } = renderHook(() => useDataSaver(), {
      wrapper: wrap({ dataSaver: "cellular" }),
    });
    act(() => report({ type: "wifi", isConnected: true }));
    expect(result.current).toBe(false);
    act(() => report({ type: "cellular", isConnected: true }));
    expect(isOnCellular()).toBe(true);
    expect(result.current).toBe(true);
    act(() => report({ type: "none", isConnected: false }));
    expect(result.current).toBe(true);
    act(() => report({ type: "cellular", isConnected: true }));
    expect(result.current).toBe(true);
    act(() => report({ type: "wifi", isConnected: true }));
    expect(result.current).toBe(false);
    act(() => report({ type: "none", isConnected: false }));
    expect(result.current).toBe(false);
  });

  it("holds nothing back that is first shown offline", () => {
    offline(true);
    const { result } = renderHook(() => useDataSaver(), {
      wrapper: wrap({ dataSaver: "always" }),
    });
    expect(result.current).toBe(false);
    offline(false);
    expect(result.current).toBe(true);
  });

  it("a row keeps the size it started with; a new one takes the current", () => {
    const { result, rerender } = renderHook(
      ({ row }: { row: string }) => usePictureSaving(row),
      { wrapper: wrap({ dataSaver: "cellular" }), initialProps: { row: "a" } },
    );
    cellular(true);
    expect(result.current).toBe(false);
    rerender({ row: "b" });
    expect(result.current).toBe(true);
    cellular(false);
    expect(result.current).toBe(true);
    rerender({ row: "a" });
    expect(result.current).toBe(false);
  });

  it("a row's size outlasts the gap between Wi-Fi and cellular", () => {
    const { result } = renderHook(() => usePictureSaving("a"), {
      wrapper: wrap({ dataSaver: "cellular" }),
    });
    expect(result.current).toBe(false);
    offline(true);
    // Either copy may be the one the phone has.
    expect(result.current).toBe(true);
    cellular(true);
    offline(false);
    expect(result.current).toBe(false);
  });
});

describe("gridSource while saving", () => {
  const saving = { saving: true };

  it("asks for half the pixels", () => {
    expect(gridSource(photo(1), 1080, saving)?.uri).toBe(copy(1, 640));
    expect(gridSource(photo(2), 642, saving)?.uri).toBe(copy(2, 320));
    expect(gridSource(photo(3), 180, saving)).toEqual({ uri: copy(3, 108) });
    const pictrs: MediaItem = {
      kind: "image",
      url: "https://lemmy.world/pictrs/image/abc.jpeg",
      isNSFW: false,
    };
    expect(gridSource(pictrs, 1080, saving)?.uri).toBe(
      `${pictrs.url}?thumbnail=540&format=webp`,
    );
  });

  it("draws a wider copy the phone already asked for instead", () => {
    gridSource(photo(1), 1080);
    expect(gridSource(photo(1), 1080, saving)?.uri).toBe(copy(1, 1080));
    // A compact thumbnail is no stand-in for a card's picture.
    gridSource(photo(2), 180);
    expect(gridSource(photo(2), 1080, saving)?.uri).toBe(copy(2, 640));
  });

  it("uses Lemmy's own copy of a picture hosted elsewhere", () => {
    const hotlinked: MediaItem = {
      kind: "image",
      url: "https://files.example/huge.png",
      thumbnailUrl: "https://lemmy.world/pictrs/image/t.webp",
      isNSFW: false,
    };
    expect(gridSource(hotlinked, 1080)?.uri).toBe(hotlinked.url);
    __resetAskedPictures();
    expect(gridSource(hotlinked, 1080, saving)?.uri).toBe(
      `${hotlinked.thumbnailUrl}?thumbnail=540&format=webp`,
    );
  });

  it("changes nothing about a pack's files", () => {
    for (const px of [180, 642, 1080]) {
      const packed = { offline: true, packed: true };
      expect(gridSource(photo(1), px, { ...packed, ...saving })).toEqual(
        gridSource(photo(1), px, packed),
      );
    }
  });

  it("offline, names both copies, the one it asked for first", () => {
    const off = { offline: true, saving: true };
    expect(gridSource(photo(1), 1080, off)).toMatchObject({
      uri: copy(1, 1080),
      other: copy(1, 640),
    });
    gridSource(photo(1), 1080, saving);
    expect(gridSource(photo(1), 1080, off)).toMatchObject({
      uri: copy(1, 640),
      other: copy(1, 1080),
    });
  });

  it("offline, a slot tries both copies and the thumbnail before giving up", () => {
    offline(true);
    const { result } = renderHook(() => usePackImage("big", "thumb", "small"));
    const seen = [];
    while (!result.current.missing) {
      seen.push(result.current.uri);
      act(() => result.current.onError());
    }
    expect(seen).toEqual(["big", "small", "thumb"]);
  });
});

describe("feed cards", () => {
  const card = (p: Post, over: Partial<JanusSettings>) =>
    render(<PostCard post={p} onPress={noop} />, { wrapper: wrap(over) });

  it("draw the small copy, and still open the full one", () => {
    const onOpenImage = jest.fn();
    render(
      <PostCard post={post(1)} onPress={noop} onOpenImage={onOpenImage} />,
      { wrapper: wrap({ dataSaver: "always" }) },
    );
    expect(drawn()).toContain(copy(1, 640));
    fireEvent.press(screen.getByLabelText("View image"));
    expect(onOpenImage.mock.calls[0][0]).toEqual(["https://i.redd.it/1.jpg"]);
  });

  it("keep their picture when the connection changes; new ones save", () => {
    const view = card(post(1), { dataSaver: "cellular" });
    const wide = drawn();
    expect(wide).not.toContain(copy(1, 640));
    cellular(true);
    expect(drawn()).toEqual(wide);
    view.unmount();
    // Drawn again on cellular: the copy it has, not another one.
    const again = card(post(1), { dataSaver: "cellular" });
    expect(drawn()).toEqual(wide);
    again.unmount();
    card(post(2), { dataSaver: "cellular" });
    expect(drawn()).toContain(copy(2, 640));
    cellular(false);
    expect(drawn()).toContain(copy(2, 640));
  });

  it("change size at once when the setting does", () => {
    render(
      <>
        <Setter />
        <PostCard post={post(1)} onPress={noop} />
      </>,
      { wrapper: wrap({ dataSaver: "always" }) },
    );
    expect(drawn()).toContain(copy(1, 640));
    act(() => set({ dataSaver: "off" }));
    const usual = drawn();
    expect(usual).toContain(copy(1, 1080));
    expect(usual).not.toContain(copy(1, 640));
    // On again: the sharp copy is here now, so nothing is fetched.
    act(() => set({ dataSaver: "always" }));
    expect(drawn()).toEqual(usual);
  });

  it("fetch nothing ahead", async () => {
    const entries = [1, 2, 3, 4].map((n) => ({
      post: post(n),
      companions: [],
    }));
    const { result } = renderHook(() => useImageLookahead(entries, false), {
      wrapper: wrap({ dataSaver: "cellular" }),
    });
    cellular(true);
    await act(async () => result.current([{ index: 0 }]));
    expect(prefetch).not.toHaveBeenCalled();
    cellular(false);
    await act(async () => result.current([{ index: 0 }]));
    expect(prefetch).toHaveBeenCalled();
  });
});

describe("videos and GIFs", () => {
  it("wait for a tap, then play with sound", async () => {
    render(<InlineVideo uri="https://v/clip.mp4" autoplay />, {
      wrapper: wrap({ dataSaver: "always" }),
    });
    expect(expoVideo.__players).toHaveLength(0);
    fireEvent.press(screen.getByLabelText("Play video"));
    await act(async () => {});
    expect(expoVideo.__players[0].muted).toBe(false);
  });

  it("stop when Wi-Fi drops to cellular, unless you started them", async () => {
    render(<InlineVideo uri="https://v/clip.mp4" gif />, {
      wrapper: wrap({ dataSaver: "cellular" }),
    });
    await act(async () => {});
    expect(screen.getByLabelText("Pause GIF")).toBeTruthy();
    cellular(true);
    fireEvent.press(screen.getByLabelText("Play GIF"));
    cellular(false);
    cellular(true);
    expect(screen.getByLabelText("Pause GIF")).toBeTruthy();
  });

  it.each([
    [
      "unmuted",
      () => {
        const p = expoVideo.__players[0];
        for (const [name, fn] of p.addListener.mock.calls)
          if (name === "mutedChange") fn({ muted: false });
      },
    ],
    [
      "opened full screen",
      () =>
        screen.UNSAFE_getByType(expoVideo.VideoView).props.onFullscreenEnter(),
    ],
  ])("one you've %s carries on over cellular", async (_how, takeUp) => {
    render(<InlineVideo uri="https://v/clip.mp4" autoplay />, {
      wrapper: wrap({ dataSaver: "cellular" }),
    });
    await act(async () => {});
    act(takeUp);
    cellular(true);
    expect(screen.queryByLabelText("Play video")).toBeNull();
    expect(screen.UNSAFE_queryByType(expoVideo.VideoView)).toBeTruthy();
    expect(expoVideo.__players).toHaveLength(1);
  });

  /** A gallery of one post, on screen. */
  function showInGrid(gif: MediaItem, over: Partial<JanusSettings>) {
    const p = post(1, gif);
    const grid = () =>
      render(
        <GalleryGrid
          posts={[p]}
          onPressPost={noop}
          onEndReached={noop}
          refreshing={false}
          onRefresh={noop}
          atEnd
        />,
        { wrapper: wrap(over) },
      );
    const show = () => {
      const [, play] = screen.UNSAFE_root.findAll(
        (n: { props: Record<string, unknown> }) =>
          Array.isArray(n.props.viewabilityConfigCallbackPairs),
      )[0].props.viewabilityConfigCallbackPairs;
      act(() =>
        play.onViewableItemsChanged({
          viewableItems: [
            {
              item: { post: p, media: gif, key: p.id, count: 1 },
              index: 0,
              key: p.id,
              isViewable: true,
            },
          ],
          changed: [],
        }),
      );
    };
    grid();
    show();
  }

  it("the gallery grid keeps every cell a still", () => {
    showInGrid({ ...clip(1), isGif: true }, { dataSaver: "cellular" });
    expect(screen.queryByTestId("gallery-preview-gifVideo")).toBeTruthy();
    cellular(true);
    expect(screen.queryByTestId("gallery-preview-gifVideo")).toBeNull();
  });

  it("the gallery grid plays a pack's own GIFs once you're offline", () => {
    const packed = jest.spyOn(offlinePack, "isPackedPost");
    const file = jest.spyOn(packImages, "packImageFileUri");
    packed.mockReturnValue(true);
    file.mockImplementation((u) => (u ? "file:///pack/1.gif" : undefined));
    try {
      showInGrid(
        { ...photo(1), url: "https://i.redd.it/1.gif", isGif: true },
        { dataSaver: "always" },
      );
      expect(screen.queryByTestId("gallery-preview-gif")).toBeNull();
      offline(true);
      expect(screen.queryByTestId("gallery-preview-gif")).toBeTruthy();
    } finally {
      packed.mockRestore();
      file.mockRestore();
    }
  });
});

describe("threads", () => {
  it("draw the feed's copy; the picture opens full size", () => {
    const onOpenImage = jest.fn();
    render(
      <PostMedia
        post={post(1)}
        blurNsfw
        blurSpoilers
        onOpenImage={onOpenImage}
      />,
      { wrapper: wrap({ dataSaver: "always" }) },
    );
    expect(drawn()).toEqual([copy(1, 640)]);
    fireEvent.press(screen.getByLabelText("View image"));
    expect(onOpenImage.mock.calls[0][0]).toEqual(["https://i.redd.it/1.jpg"]);
  });

  it("show a GIF as its still, with a play button", () => {
    const gif = { ...photo(1), url: "https://i.redd.it/1.gif", isGif: true };
    render(
      <PostMedia
        post={post(1, gif)}
        blurNsfw
        blurSpoilers
        onOpenImage={noop}
      />,
      { wrapper: wrap({ dataSaver: "always" }) },
    );
    expect(drawn()).toEqual([copy(1, 640)]);
    expect(screen.getByLabelText("Play GIF")).toBeTruthy();
    // Losing signal is no reason to start fetching it.
    offline(true);
    expect(drawn()).toEqual([copy(1, 640)]);
    expect(screen.getByLabelText("Play GIF")).toBeTruthy();
  });

  it("keep the copy on screen when the signal goes and comes back", () => {
    const thread = (over: Partial<JanusSettings>) =>
      render(
        <PostMedia post={post(1)} blurNsfw blurSpoilers onOpenImage={noop} />,
        { wrapper: wrap(over) },
      );
    const view = thread({ dataSaver: "always" });
    for (const off of [true, false]) {
      offline(off);
      expect(drawn()).toEqual([copy(1, 640)]);
    }
    view.unmount();
    // Opened on Wi-Fi, it has the original, and keeps that.
    thread({ dataSaver: "cellular" });
    const full = [post(1).media[0].url];
    expect(drawn()).toEqual(full);
    offline(true);
    expect(drawn()).toEqual(full);
    cellular(true);
    offline(false);
    expect(drawn()).toEqual(full);
  });

  it("ask Lemmy for smaller pictures in the text, and hold a GIF until tapped", () => {
    const still = "https://lemmy.world/pictrs/image/a.jpeg";
    const gif = "https://i.example/wave.gif";
    render(<Markdown source={`![a](${still})\n\n![wave](${gif})`} />, {
      wrapper: wrap({ dataSaver: "always" }),
    });
    expect(drawn()).toEqual([`${still}?thumbnail=540&format=webp`]);
    fireEvent.press(screen.getByLabelText("Play GIF: wave"));
    expect(drawn()).toContain(gif);
  });
});

describe("full screen", () => {
  const images = ["https://a/1.jpg", "https://a/2.jpg", "https://a/3.jpg"];
  const placeholders = ["https://a/1s.jpg", "https://a/2s.jpg", ""];

  it("the viewer loads the picture you're on, not its neighbours", () => {
    render(
      <ImageViewerScreen
        navigation={{ goBack: noop } as never}
        route={{ params: { images, index: 0, placeholders } } as never}
      />,
      { wrapper: wrap({ dataSaver: "always" }) },
    );
    expect(prefetch).not.toHaveBeenCalled();
    expect(drawn()).toEqual([images[0], placeholders[1]]);
    const pager = screen.UNSAFE_root.findAll(
      (n: { props: Record<string, unknown> }) =>
        !!n.props.pagingEnabled && !!n.props.onMomentumScrollEnd,
    )[0];
    act(() =>
      pager.props.onMomentumScrollEnd({
        nativeEvent: { contentOffset: { x: 750 } },
      }),
    );
    // The third has no small copy to show, so it isn't drawn yet.
    expect(drawn()).toEqual([images[0], images[1]]);
    offline(true);
    expect(drawn()).toEqual([images[0], images[1]]);
    expect(prefetch).not.toHaveBeenCalled();
  });

  /** Turns the Reel's gallery to picture `i`. */
  const turnReelTo = async (i: number) => {
    const pager = screen
      .UNSAFE_getAllByType(ScrollView)
      .find((v) => v.props.horizontal)!;
    const { width } = Dimensions.get("window");
    act(() =>
      pager.props.onMomentumScrollEnd({
        nativeEvent: { contentOffset: { x: i * width } },
      }),
    );
    await settle();
  };

  it("the Reel plays the clip you opened, and the next waits for a tap", async () => {
    const mixed = post(1, clip(1), clip(2), photo(3));
    renderWithAdapters(
      <SettingsProvider initial={{ ...DEFAULT_SETTINGS, dataSaver: "always" }}>
        <ReelScreen
          navigation={{ goBack: noop, navigate: noop } as never}
          route={
            {
              key: "r",
              name: "Reel",
              params: { posts: [mixed], postId: mixed.id },
            } as never
          }
        />
      </SettingsProvider>,
    );
    await settle();
    // Its neighbour is mounted, but its player has nothing to fetch.
    const sources = () => expoVideo.__players.map((p) => p.source);
    expect(sources()).toEqual([mixed.media[0].hlsUrl, null]);
    expect(expoVideo.__players[0].play).toHaveBeenCalled();
    expect(screen.queryByTestId("reel-play")).toBeNull();

    await turnReelTo(1);
    expect(sources()).toHaveLength(2);
    // The picture after it is its small copy until you get there.
    expect(drawn().filter((u) => u?.includes("/3.jpg"))).toEqual([
      expect.stringContaining("preview.redd.it"),
    ]);
    expect(drawn()).not.toContain(mixed.media[2].url);
    fireEvent.press(screen.getByTestId("reel-play"));
    expect(sources()[2]).toBe(mixed.media[1].hlsUrl);
    expect(expoVideo.__players[2].play).toHaveBeenCalled();
    expect(expoVideo.__players[2].muted).toBe(false);

    await turnReelTo(2);
    expect(drawn()).toContain(mixed.media[2].url);
  });

  /** The Reel on the second of two clips, which waits to be played. */
  async function reelOnSecondClip(
    over: Partial<JanusSettings> = {},
    ...more: MediaItem[]
  ) {
    const two = post(1, clip(1), clip(2), ...more);
    renderWithAdapters(
      <SettingsProvider
        initial={{ ...DEFAULT_SETTINGS, dataSaver: "always", ...over }}
      >
        <ReelScreen
          navigation={{ goBack: noop, navigate: noop } as never}
          route={
            {
              key: "r",
              name: "Reel",
              params: { posts: [two], postId: two.id },
            } as never
          }
        />
      </SettingsProvider>,
    );
    await settle();
    await turnReelTo(1);
    return two;
  }

  it("a muted Reel stays muted when you play its next clip", async () => {
    const two = await reelOnSecondClip({ reelStartsMuted: true });
    fireEvent.press(screen.getByTestId("reel-play"));
    const played = expoVideo.__players.at(-1)!;
    expect(played.source).toBe(two.media[1].hlsUrl);
    expect(played.play).toHaveBeenCalled();
    expect(played.muted).toBe(true);
    expect(screen.getByLabelText("Unmute")).toBeTruthy();
  });

  it("a waiting Reel clip still waits when the signal goes and comes back", async () => {
    await reelOnSecondClip();
    const before = expoVideo.__players.map((p) => p.source);
    const waiting = expoVideo.__players.at(-1)!;
    expect(waiting.source).toBeNull();
    for (const off of [true, false]) {
      offline(off);
      await settle();
      expect(expoVideo.__players.map((p) => p.source)).toEqual(before);
      expect(waiting.play).not.toHaveBeenCalled();
      expect(waiting.replaceAsync).not.toHaveBeenCalled();
      expect(screen.getByTestId("reel-play")).toBeTruthy();
    }
  });

  it("nor does one you only reach once the signal has gone", async () => {
    await reelOnSecondClip({}, clip(3), clip(4));
    offline(true);
    await turnReelTo(2);
    await turnReelTo(3);
    expect(screen.getByTestId("reel-play")).toBeTruthy();
    const loaded = expoVideo.__players.filter((p) => p.source);
    expect(loaded.map((p) => p.source)).toEqual([clip(1).hlsUrl]);
  });

  it("a GIF in the Reel is its still until you ask for it", async () => {
    const gif = { ...photo(2), url: "https://i.redd.it/2.gif", isGif: true };
    const mixed = post(1, photo(1), gif);
    renderWithAdapters(
      <SettingsProvider initial={{ ...DEFAULT_SETTINGS, dataSaver: "always" }}>
        <ReelScreen
          navigation={{ goBack: noop, navigate: noop } as never}
          route={
            {
              key: "r",
              name: "Reel",
              params: { posts: [mixed], postId: mixed.id },
            } as never
          }
        />
      </SettingsProvider>,
    );
    await settle();
    const pager = screen
      .UNSAFE_getAllByType(ScrollView)
      .find((v) => v.props.horizontal)!;
    act(() =>
      pager.props.onMomentumScrollEnd({
        nativeEvent: {
          contentOffset: { x: Dimensions.get("window").width },
        },
      }),
    );
    await settle();
    expect(drawn()).not.toContain(gif.url);
    fireEvent.press(screen.getByLabelText("Play GIF"));
    expect(drawn()).toContain(gif.url);
    expect(screen.queryByLabelText("Play GIF")).toBeNull();
  });
});

describe("Settings → Media & Links", () => {
  it("offers it, and says in one line whether it's on", async () => {
    render(<MediaPage navigation={{ goBack: noop } as never} />, {
      wrapper: wrap({}),
    });
    await act(async () => {});
    const now = "Using less data now.";
    const waiting = "You're not on cellular, so everything loads as usual.";
    expect(screen.queryByText(now)).toBeNull();
    expect(screen.queryByText(waiting)).toBeNull();
    fireEvent.press(screen.getByLabelText("Use less data: On cellular"));
    expect(screen.getByText(waiting)).toBeTruthy();
    cellular(true);
    expect(screen.getByText(now)).toBeTruthy();
    cellular(false);
    fireEvent.press(screen.getByLabelText("Use less data: Always"));
    expect(screen.getByText(now)).toBeTruthy();
    offline(true);
    expect(screen.queryByText(now)).toBeNull();
  });
});
