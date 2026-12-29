import React from "react";
import { Dimensions, FlatList, ScrollView, StyleSheet } from "react-native";
import { act, fireEvent, screen } from "@testing-library/react-native";
import { StatusBar } from "expo-status-bar";
import { State } from "react-native-gesture-handler";
import {
  fireGestureHandler,
  getByGestureTestId,
} from "react-native-gesture-handler/jest-utils";
import { ReelScreen, reelSlides, reelSourceTag } from "../screens/ReelScreen";
import { originKeyOf } from "../drawerData";
import { makeAdapters, renderWithAdapters, settle } from "./testUtils";
import {
  __resetReelSession,
  createPostsChannel,
  getLastReelActive,
  registerReelSession,
} from "../reelSession";
import { mapLemmyPost } from "../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../sources/lemmy/__fixtures__/lemmySamples";
import type { Post } from "../../core/model";
import { Vote } from "../../core/vote";
import { __resetOffline, __setOffline } from "../../app/offline";
import { enqueueVote, queuedVoteFor } from "../../app/outbox";
import { viewerStateOf } from "../../app/viewerPosts";
import * as shareMedia from "../shareMedia";

const imagePost = mapLemmyPost(lemmyListFixture.posts[0], "lemmy.world");
const linkPost = mapLemmyPost(lemmyListFixture.posts[1], "lemmy.world");
const spoilerPost: Post = {
  ...imagePost,
  id: `${imagePost.id}-spoiler` as Post["id"],
  title: "Ending revealed",
  isSpoiler: true,
};
const galleryPost: Post = {
  ...imagePost,
  id: `${imagePost.id}-gallery` as Post["id"],
  title: "Three photos",
  media: [1, 2, 3].map((n) => ({
    kind: "gallery" as const,
    url: `https://i.redd.it/${n}.jpg`,
    thumbnailUrl: `https://preview.redd.it/${n}-108.jpg`,
    isNSFW: false,
  })),
};

const navigation = { goBack: jest.fn(), navigate: jest.fn() };
function renderReel(params: Record<string, unknown>) {
  return renderWithAdapters(
    <ReelScreen
      navigation={navigation as never}
      route={{ key: "r", name: "Reel", params } as never}
    />,
  );
}

beforeEach(() => {
  __resetReelSession();
  jest.clearAllMocks();
});

describe("reelSlides", () => {
  it("excludes link posts (their preview is decoration, not content)", () => {
    expect(reelSlides(linkPost)).toEqual([]);
    expect(
      reelSlides({ ...imagePost, externalLink: "https://example.com/a" }),
    ).toEqual([]);
  });
  it("uses the rendition the grid has cached as the poster, when sized", () => {
    const reddit: Post = {
      ...imagePost,
      media: [
        {
          kind: "image",
          url: "https://i.redd.it/a.jpg",
          thumbnailUrl: "https://preview.redd.it/a.jpg?width=108",
          variants: [108, 640].map((width) => ({
            uri: `https://preview.redd.it/a.jpg?width=${width}`,
            width,
          })),
          isNSFW: false,
        },
      ],
    };
    expect(reelSlides(reddit, 570)[0].poster).toMatch(/width=640$/);
  });
  it("carries spoiler state and the thumbnail as a placeholder", () => {
    const [s] = reelSlides(spoilerPost);
    expect(s.isSpoiler).toBe(true);
    expect(s.poster).toBe(imagePost.media[0].thumbnailUrl);
  });
});

describe("reelSourceTag", () => {
  // A lemmy.world community federated in, fetched through lemmy.ml.
  const federated: Post = {
    ...imagePost,
    instance: "lemmy.ml",
    community: { ...imagePost.community, handle: "pics@lemmy.world" },
  };
  it("attributes to the community's home instance, like the feed card", () => {
    expect(reelSourceTag(federated)).toBe("lemmy.world");
    expect(reelSourceTag(federated)).toBe(
      originKeyOf({
        source: "lemmy",
        instance: "lemmy.ml",
        handle: "pics@lemmy.world",
      }),
    );
  });
  it("is the fetching instance for a local community, and 'reddit' for Reddit", () => {
    expect(
      reelSourceTag({
        ...federated,
        community: { ...federated.community, handle: "pics" },
      }),
    ).toBe("lemmy.ml");
    expect(
      reelSourceTag({
        ...federated,
        source: "reddit",
        instance: "www.reddit.com",
      }),
    ).toBe("reddit");
  });
});

describe("ReelScreen", () => {
  it("badges the post with its community's home instance", async () => {
    // Fetched through lemmy.world; the community lives on lemmy.ml.
    const federated: Post = {
      ...imagePost,
      instance: "lemmy.world",
      community: { ...imagePost.community, handle: "pics@lemmy.ml" },
    };
    renderReel({ posts: [federated], postId: federated.id });
    expect(screen.getByText("lemmy.ml")).toBeTruthy();
    expect(screen.queryByText("lemmy.world")).toBeNull();
    await settle();
  });

  it("draws the action rail above the media, over a scrim, and keeps it tappable", async () => {
    const signedInPost: Post = { ...imagePost, userVote: Vote.None };
    const channel = createPostsChannel([signedInPost]);
    const sessionId = registerReelSession({
      getPosts: channel.get,
      subscribe: channel.subscribe,
      isGuest: () => false,
    });
    renderReel({ postId: imagePost.id, sessionId });
    const media = screen.getByTestId("reel-media-layer");
    const rail = screen.getByTestId("reel-rail");
    const mediaStyle = StyleSheet.flatten(media.props.style);
    const railStyle = StyleSheet.flatten(rail.props.style);
    // Raised above the media layer explicitly (not by render order alone).
    expect(railStyle.zIndex).toBeGreaterThan(mediaStyle.zIndex ?? 0);
    expect(railStyle.backgroundColor).toBeTruthy();
    // And rendered after it, so it also wins on platforms that ignore zIndex.
    // (findAll walks the tree depth-first, i.e. in render order.)
    type Node = { type: unknown; props: { testID?: string } };
    const order = screen.UNSAFE_root.findAll(
      (n: Node) =>
        typeof n.type === "string" &&
        ["reel-media-layer", "reel-rail"].includes(n.props.testID ?? ""),
    ).map((n: Node) => n.props.testID);
    expect(order).toEqual(["reel-media-layer", "reel-rail"]);
    // The zoomable image is beneath, but taps on the rail still land.
    expect(screen.getByLabelText(/image 1 of 1$/)).toBeTruthy();
    fireEvent.press(screen.getByLabelText("Upvote"));
    expect(viewerStateOf(signedInPost).userVote).toBe(Vote.Up);
    await settle();
  });

  it("opens at the tapped post from a params snapshot (no session)", async () => {
    renderReel({ posts: [imagePost, linkPost], postId: imagePost.id });
    expect(screen.getByText("A local image post")).toBeTruthy();
    expect(getLastReelActive()).toBe(imagePost.id);
    await settle();
  });

  it("keeps the clock readable on its black page, whatever the theme", async () => {
    renderReel({ posts: [imagePost], postId: imagePost.id });
    expect(screen.UNSAFE_getByType(StatusBar).props.style).toBe("light");
    await settle();
  });

  it("has nothing to show for link-only feeds", async () => {
    renderReel({ posts: [linkPost], postId: linkPost.id });
    expect(screen.getByText("No media to show")).toBeTruthy();
    await settle();
  });

  it("blurs spoilers (Blur spoilers is on by default)", async () => {
    renderReel({ posts: [spoilerPost], postId: spoilerPost.id });
    const cover = screen.getByLabelText("Spoiler. Tap to reveal.");
    fireEvent.press(cover);
    expect(screen.queryByLabelText("Spoiler. Tap to reveal.")).toBeNull();
    expect(
      screen.getByLabelText(/Ending revealed, image 1 of 1$/),
    ).toBeTruthy();
    await settle();
  });

  it("guests can't vote or save; downvote is hidden", async () => {
    renderReel({ posts: [imagePost], postId: imagePost.id });
    const up = screen.getByLabelText("Upvote (sign in to vote)");
    expect(up.props.accessibilityState.disabled).toBe(true);
    expect(screen.queryByLabelText("Downvote")).toBeNull();
    expect(screen.queryByLabelText("Save")).toBeNull();
    await settle();
  });

  it("starts a gallery post at the requested media index", async () => {
    renderReel({ posts: [galleryPost], postId: galleryPost.id, mediaIndex: 2 });
    const pager = screen
      .UNSAFE_getAllByType(ScrollView)
      .find((v) => v.props.horizontal);
    expect(pager?.props.contentOffset.x).toBeGreaterThan(0);
    expect(screen.getByLabelText(/Three photos, image 3 of 3/)).toBeTruthy();
    await settle();
  });

  describe("a gallery's slides", () => {
    const big: Post = {
      ...galleryPost,
      media: Array.from({ length: 8 }, (_, n) => ({
        ...galleryPost.media[0],
        url: `https://i.redd.it/big${n}.jpg`,
      })),
    };
    const loading = () =>
      screen.UNSAFE_root.findAll(
        (n: { type: unknown; props: Record<string, any> }) =>
          typeof n.type === "string" && /big\d/.test(n.props.source?.uri ?? ""),
      ).map((n: any) => /big(\d)/.exec(n.props.source.uri)![1]);
    const pageTo = (i: number) => {
      const pager = screen
        .UNSAFE_getAllByType(ScrollView)
        .find((v) => v.props.horizontal)!;
      const { width } = Dimensions.get("window");
      act(() =>
        pager.props.onMomentumScrollEnd({
          nativeEvent: { contentOffset: { x: i * width } },
        }),
      );
    };

    it("load as you page: the one on screen and its neighbours", async () => {
      renderReel({ posts: [big], postId: big.id, mediaIndex: 3 });
      expect(loading()).toEqual(["2", "3", "4"]);
      await settle();
    });

    it("are counted, not dotted, when there are many", async () => {
      const many: Post = {
        ...big,
        media: Array.from({ length: 20 }, () => big.media[0]),
      };
      renderReel({ posts: [many], postId: many.id });
      expect(screen.getByText("1 / 20")).toBeTruthy();
      pageTo(4);
      expect(screen.getByText("5 / 20")).toBeTruthy();
      await settle();
    });

    it("stay uncovered once you've uncovered them", async () => {
      const nsfw: Post = { ...big, isNSFW: true };
      renderReel({ posts: [nsfw], postId: nsfw.id });
      fireEvent.press(screen.getAllByLabelText("NSFW. Tap to reveal.")[0]);
      expect(screen.getByLabelText(/, image 1 of 8$/)).toBeTruthy();
      pageTo(4);
      expect(screen.queryByLabelText(/, image 1 of 8$/)).toBeNull();
      pageTo(0);
      expect(screen.getByLabelText(/, image 1 of 8$/)).toBeTruthy();
      await settle();
    });
  });

  it("shows what the poster wrote about a slide, once it's uncovered", async () => {
    const post: Post = {
      ...imagePost,
      isNSFW: true,
      media: [
        {
          ...imagePost.media[0],
          caption: "Before the storm",
          linkUrl: "https://example.com/print",
          alt: "A beach at dusk",
        },
      ],
    };
    renderReel({ posts: [post], postId: post.id });
    expect(screen.queryByText("Before the storm")).toBeNull();
    fireEvent.press(screen.getByLabelText("NSFW. Tap to reveal."));
    expect(screen.getByText("Before the storm")).toBeTruthy();
    expect(screen.getByLabelText("Open link: example.com")).toBeTruthy();
    // The image is named by its description, not the post's title.
    expect(screen.getByLabelText("A beach at dusk, image 1 of 1")).toBeTruthy();
    await settle();
  });

  it("is a live view over a registered session and syncs votes back", async () => {
    const unvoted: Post = { ...imagePost, userVote: Vote.None };
    const channel = createPostsChannel([unvoted]);
    const onActive = jest.fn();
    const sessionId = registerReelSession({
      getPosts: channel.get,
      subscribe: channel.subscribe,
      onActive,
      isGuest: () => false,
      allowDownvote: () => false,
    });
    renderReel({ postId: imagePost.id, sessionId });
    expect(onActive).toHaveBeenCalledWith(imagePost.id);
    // Instance disallows downvotes: hidden even for a signed-in user.
    expect(screen.queryByLabelText("Downvote")).toBeNull();
    fireEvent.press(screen.getByLabelText("Upvote"));
    expect(viewerStateOf(unvoted)).toMatchObject({
      userVote: Vote.Up,
      score: unvoted.score + 1,
    });
    // New pages from the feed show up without reopening.
    act(() => channel.set([unvoted, galleryPost]));
    expect(screen.UNSAFE_getByType(FlatList).props.data).toHaveLength(2);
    await settle();
  });

  it("a vote Reddit answers without a score keeps the one on screen, and drops the queued vote", async () => {
    const unvoted: Post = { ...imagePost, userVote: Vote.None };
    const channel = createPostsChannel([unvoted]);
    const sessionId = registerReelSession({
      getPosts: channel.get,
      subscribe: channel.subscribe,
      isGuest: () => false,
    });
    // Queued offline earlier; the vote sent now must not lose to its replay.
    enqueueVote(unvoted.id, Vote.Down);
    const vote = jest.fn(async () => ({ userVote: Vote.Up }));
    renderWithAdapters(
      <ReelScreen
        navigation={navigation as never}
        route={
          {
            key: "r",
            name: "Reel",
            params: { postId: unvoted.id, sessionId },
          } as never
        }
      />,
      { adapters: makeAdapters({ lemmy: { vote } }) },
    );
    await act(async () => {
      fireEvent.press(screen.getByLabelText("Upvote"));
    });
    expect(vote).toHaveBeenCalledWith(unvoted.id, Vote.Up);
    expect(viewerStateOf(unvoted)).toMatchObject({
      userVote: Vote.Up,
      score: unvoted.score + 1,
    });
    expect(queuedVoteFor(unvoted.id)).toBeNull();
    await settle();
  });

  it("never blanks or swaps content when the feed refreshes behind it", async () => {
    const channel = createPostsChannel([imagePost, galleryPost]);
    const sessionId = registerReelSession({
      getPosts: channel.get,
      subscribe: channel.subscribe,
    });
    renderReel({ postId: galleryPost.id, sessionId });
    // A refresh momentarily empties the feed: no "No media to show".
    act(() => channel.set([]));
    expect(screen.queryByText("No media to show")).toBeNull();
    expect(
      screen.UNSAFE_getByType(FlatList).props.data.map((p: Post) => p.id),
    ).toEqual([imagePost.id, galleryPost.id]);
    // The refreshed list drops the open post and adds a new one: the open
    // list stays put and only grows.
    act(() => channel.set([spoilerPost, imagePost]));
    expect(
      screen.UNSAFE_getByType(FlatList).props.data.map((p: Post) => p.id),
    ).toEqual([imagePost.id, galleryPost.id, spoilerPost.id]);
    expect(screen.getByText("Three photos")).toBeTruthy();
    await settle();
  });

  it("ignores a stale session id and falls back to params", async () => {
    registerReelSession({ getPosts: () => [galleryPost] });
    renderReel({
      posts: [imagePost],
      postId: imagePost.id,
      sessionId: "reel-old",
    });
    expect(screen.getByText("A local image post")).toBeTruthy();
    expect(screen.queryByText("Three photos")).toBeNull();
    await settle();
  });
  describe("feedback inside the Reel (its own toast layer)", () => {
    // The Reel is a native fullScreenModal covering the app's toast layer, so
    // these must render inside the Reel itself. No root ToastProvider here.
    afterEach(() => {
      act(() => __setOffline(false));
      __resetOffline();
    });

    function signedIn() {
      const channel = createPostsChannel([imagePost]);
      const sessionId = registerReelSession({
        getPosts: channel.get,
        subscribe: channel.subscribe,
        isGuest: () => false,
      });
      renderReel({ postId: imagePost.id, sessionId });
    }

    it("offline save is blocked with a visible message", async () => {
      signedIn();
      act(() => __setOffline(true));
      fireEvent.press(screen.getByLabelText("Save"));
      expect(screen.getByText(/You're offline/)).toBeTruthy();
      await settle();
    });

    it.each([
      ["saved", /Saved to Photos/],
      ["denied", /Allow Photos access/],
      ["failed", /Couldn't save the image/],
    ] as const)("save-to-Photos result %s is visible", async (result, text) => {
      const spy = jest
        .spyOn(shareMedia, "saveImageToLibrary")
        .mockResolvedValueOnce(result);
      renderReel({ posts: [imagePost], postId: imagePost.id });
      await act(async () => {
        fireEvent.press(screen.getByLabelText("Save to Photos"));
      });
      expect(screen.getByText(text)).toBeTruthy();
      // Denied offers the way out: a Settings shortcut.
      if (result === "denied")
        expect(screen.getByLabelText("Settings")).toBeTruthy();
      spy.mockRestore();
    });
  });
});

describe("ReelScreen gestures", () => {
  const swipe = (translationX: number, velocityX = 0) =>
    act(() =>
      fireGestureHandler(getByGestureTestId("reel-edge-swipe"), [
        { state: State.BEGAN, translationX: 0, velocityX: 0 },
        { state: State.ACTIVE, translationX: 10, velocityX: 0 },
        { state: State.ACTIVE, translationX, velocityX },
        { state: State.END, translationX, velocityX },
      ]),
    );

  it("closes on a swipe in from the left edge, from any post", async () => {
    renderReel({
      posts: [imagePost, galleryPost],
      postId: galleryPost.id,
      mediaIndex: 2,
    });
    swipe(60);
    expect(navigation.goBack).not.toHaveBeenCalled();
    swipe(140);
    expect(navigation.goBack).toHaveBeenCalledTimes(1);
    swipe(40, 900);
    expect(navigation.goBack).toHaveBeenCalledTimes(2);
    // Pulled back at the last moment.
    swipe(140, -500);
    expect(navigation.goBack).toHaveBeenCalledTimes(2);
    await settle();
  });

  it("leaves the edge to panning while zoomed in", async () => {
    renderReel({ posts: [imagePost], postId: imagePost.id });
    // Async: the detector picks up a changed gesture in a microtask.
    await act(async () =>
      fireGestureHandler(getByGestureTestId("zoom-double-tap"), [{}]),
    );
    swipe(200);
    expect(navigation.goBack).not.toHaveBeenCalled();
    await settle();
  });

  describe("dragging across a GIF", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { __players, __resetPlayers } = require("expo-video");
    const gif = {
      kind: "video" as const,
      url: "https://preview.redd.it/loop.mp4",
      isGif: true,
      isNSFW: false,
    };
    const open = (media: Post["media"]) => {
      __resetPlayers();
      const post = { ...imagePost, media };
      renderReel({ posts: [post], postId: post.id });
      __players[0].duration = 4;
      __players[0].currentTime = 1;
      return __players[0];
    };
    const { width } = Dimensions.get("window");
    const drag = () =>
      act(() =>
        fireGestureHandler(getByGestureTestId("reel-scrub"), [
          { state: State.BEGAN, translationX: 0 },
          { state: State.ACTIVE, translationX: 0 },
          { state: State.ACTIVE, translationX: width / 2 },
          { state: State.END, translationX: width / 2 },
        ]),
      );

    it("scrubs it, then lets it run on", async () => {
      const p = open([gif]);
      p.play.mockClear();
      drag();
      expect(p.currentTime).toBeCloseTo(3);
      expect(p.pause).toHaveBeenCalled();
      expect(p.play).toHaveBeenCalledTimes(1);
      await settle();
    });

    it("turns the page instead in a gallery", async () => {
      const p = open([gif, ...imagePost.media]);
      drag();
      expect(p.currentTime).toBe(1);
      await settle();
    });
  });
});

describe("ReelScreen share", () => {
  it("says so when the image can't be shared", async () => {
    const spy = jest
      .spyOn(shareMedia, "shareImage")
      .mockResolvedValueOnce(false);
    renderReel({ posts: [imagePost], postId: imagePost.id });
    await act(async () => {
      fireEvent.press(screen.getByLabelText("Share"));
    });
    expect(screen.getByText("Couldn't share the image.")).toBeTruthy();
    spy.mockRestore();
  });
});

describe("ReelScreen VoiceOver / Reduce Motion", () => {
  const { AccessibilityInfo } = jest.requireActual("react-native");
  const videoPost: Post = {
    ...imagePost,
    id: `${imagePost.id}-video` as Post["id"],
    title: "A clip",
    media: [
      {
        kind: "video" as const,
        url: "https://v.redd.it/clip.mp4",
        thumbnailUrl: "https://preview.redd.it/clip.jpg",
        isNSFW: false,
      },
    ],
  };

  it("the caption speaks title, community, author and spoken time (A32)", async () => {
    renderReel({ posts: [imagePost], postId: imagePost.id });
    const caption = screen.getByTestId("reel-caption");
    expect(caption.props.accessibilityLabel).toMatch(
      new RegExp(
        `^A local image post\\. .+ on .+, by ${imagePost.author.handle}, .+ ago$`,
      ),
    );
    expect(caption.props.accessibilityLabel).not.toMatch(/\b\d+[mhdwy]\b/);
    await settle();
  });

  it("the escape gesture closes the reel (A14)", async () => {
    renderReel({ posts: [imagePost], postId: imagePost.id });
    const root = screen.UNSAFE_root.findAll(
      (n: { props: Record<string, unknown> }) =>
        typeof n.props.onAccessibilityEscape === "function",
    )[0];
    root.props.onAccessibilityEscape();
    expect(navigation.goBack).toHaveBeenCalled();
    await settle();
  });

  it("under Reduce Motion a video waits behind a play button (A16)", async () => {
    const spy = jest
      .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
      .mockResolvedValue(true);
    try {
      renderReel({ posts: [videoPost], postId: videoPost.id });
      const play = await screen.findByLabelText("Play video");
      fireEvent.press(play);
      expect(screen.queryByLabelText("Play video")).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });

  it("without Reduce Motion the active video autoplays (no play button)", async () => {
    renderReel({ posts: [videoPost], postId: videoPost.id });
    await act(async () => {});
    expect(screen.queryByLabelText("Play video")).toBeNull();
  });
});

describe("ReelScreen sound (TikTok mode plays with sound)", () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const expoVideo = require("expo-video") as {
    __players: {
      source: unknown;
      muted: boolean;
      volume: number;
      audioMixingMode: string;
      addListener: jest.Mock;
    }[];
    __resetPlayers: () => void;
  };
  const audio = require("../mediaAudio") as typeof import("../mediaAudio");
  const { SettingsProvider } =
    require("../SettingsContext") as typeof import("../SettingsContext");
  const { DEFAULT_SETTINGS } =
    require("../../app/settingsStore") as typeof import("../../app/settingsStore");
  /* eslint-enable @typescript-eslint/no-require-imports */
  const { AccessibilityInfo } = jest.requireActual("react-native");

  const clip = (n: number, isGif?: boolean): Post => ({
    ...imagePost,
    id: `${imagePost.id}-clip${n}` as Post["id"],
    title: `Clip ${n}`,
    media: [
      {
        kind: "video" as const,
        url: `https://v.redd.it/c${n}/DASH_720.mp4`,
        hlsUrl: `https://v.redd.it/c${n}/HLSPlaylist.m3u8`,
        thumbnailUrl: `https://preview.redd.it/c${n}.jpg`,
        isGif,
        isNSFW: false,
      },
    ],
  });
  const native = {
    preparePlayback: jest.fn(async () => ({})),
    deactivate: jest.fn(async () => ({})),
    snapshot: jest.fn(() => ({})),
  };
  const lastPlayer = () => expoVideo.__players[expoVideo.__players.length - 1];

  function renderSoundReel(posts: Post[], reelStartsMuted = false) {
    return renderWithAdapters(
      <SettingsProvider initial={{ ...DEFAULT_SETTINGS, reelStartsMuted }}>
        <ReelScreen
          navigation={navigation as never}
          route={
            {
              key: "r",
              name: "Reel",
              params: { posts, postId: posts[0].id },
            } as never
          }
        />
      </SettingsProvider>,
    );
  }

  let info: jest.SpyInstance;
  beforeEach(() => {
    audio.__resetMediaAudio();
    audio.__setNativeAudio(native);
    expoVideo.__resetPlayers();
    info = jest.spyOn(console, "info").mockImplementation(() => {});
  });
  afterEach(() => {
    audio.__setNativeAudio(undefined);
    info.mockRestore();
  });

  it("plays unmuted at full volume, interrupting other audio only while audible", async () => {
    renderSoundReel([clip(1)]);
    await settle();
    const p = lastPlayer();
    expect(p.source).toBe("https://v.redd.it/c1/HLSPlaylist.m3u8");
    expect(p.muted).toBe(false);
    expect(p.volume).toBe(1);
    expect(p.audioMixingMode).toBe("auto");
  });

  it("prepares the playback session on open and hands audio back on close", async () => {
    jest.useFakeTimers();
    try {
      const view = renderSoundReel([clip(1)]);
      expect(native.preparePlayback).toHaveBeenCalledTimes(1);
      expect(audio.isReelOpen()).toBe(true);
      view.unmount();
      expect(native.deactivate).not.toHaveBeenCalled();
      await act(async () => {
        jest.advanceTimersByTime(audio.RELEASE_DELAY_MS);
      });
      expect(native.deactivate).toHaveBeenCalledTimes(1);
      await act(async () => {
        await audio.__flushAudioRelease();
      });
      expect(audio.isReelOpen()).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  it("opening the comments stops the clip and lets the thread's media play", async () => {
    jest.useFakeTimers();
    const on: Record<string, () => void> = {};
    const nav = {
      ...navigation,
      addListener: (e: string, fn: () => void) => {
        on[e] = fn;
        return () => {};
      },
    };
    try {
      const post = clip(1);
      renderWithAdapters(
        <ReelScreen
          navigation={nav as never}
          route={
            {
              key: "r",
              name: "Reel",
              params: { posts: [post], postId: post.id },
            } as never
          }
        />,
      );
      const p = lastPlayer() as ReturnType<typeof lastPlayer> & {
        play: jest.Mock;
        pause: jest.Mock;
      };
      expect(p.play).toHaveBeenCalledTimes(1);
      expect(audio.isReelOpen()).toBe(true);
      act(() => on.blur());
      expect(p.pause).toHaveBeenCalled();
      await act(async () => {
        jest.advanceTimersByTime(audio.RELEASE_DELAY_MS);
      });
      expect(native.deactivate).toHaveBeenCalledTimes(1);
      expect(audio.isReelOpen()).toBe(false);
      // Back from the comments: the clip carries on.
      act(() => on.focus());
      expect(p.play).toHaveBeenCalledTimes(2);
      expect(audio.isReelOpen()).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it("the rail's speaker button mutes and unmutes, and holds for the session", async () => {
    const view = renderSoundReel([clip(1)]);
    await settle();
    const p = lastPlayer();
    fireEvent.press(screen.getByLabelText("Mute"));
    expect(p.muted).toBe(true);
    expect(screen.getByLabelText("Unmute")).toBeTruthy();
    view.unmount();
    // Reopened later in the same app session: still muted.
    renderSoundReel([clip(2)]);
    await settle();
    expect(lastPlayer().muted).toBe(true);
    fireEvent.press(screen.getByLabelText("Unmute"));
    expect(lastPlayer().muted).toBe(false);
  });

  it("'Reel starts muted' opens muted; the button still unmutes", async () => {
    renderSoundReel([clip(1)], true);
    await settle();
    expect(lastPlayer().muted).toBe(true);
    fireEvent.press(screen.getByLabelText("Unmute"));
    expect(lastPlayer().muted).toBe(false);
  });

  it("AVKit's own mute button feeds the session choice", async () => {
    renderSoundReel([clip(1)]);
    await settle();
    const p = lastPlayer();
    const [, listener] = p.addListener.mock.calls.find(
      ([event]) => event === "mutedChange",
    )!;
    act(() => listener({ muted: true }));
    expect(screen.getByLabelText("Unmute")).toBeTruthy();
  });

  it("GIF clips stay silent and mix with other audio; no speaker button", async () => {
    renderSoundReel([clip(3, true)]);
    await settle();
    const p = lastPlayer();
    expect(p.muted).toBe(true);
    expect(p.audioMixingMode).toBe("mixWithOthers");
    expect(screen.queryByTestId("reel-mute")).toBeNull();
  });

  it("under Reduce Motion, tapping play always plays with sound", async () => {
    const spy = jest
      .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
      .mockResolvedValue(true);
    try {
      renderSoundReel([clip(1)], true);
      const play = await screen.findByLabelText("Play video");
      expect(lastPlayer().muted).toBe(true);
      fireEvent.press(play);
      expect(lastPlayer().muted).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });
});
