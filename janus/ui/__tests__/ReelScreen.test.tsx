import React from "react";
import { FlatList, ScrollView } from "react-native";
import { act, fireEvent, screen } from "@testing-library/react-native";
import { ReelScreen, reelSlides } from "../screens/ReelScreen";
import { renderWithAdapters } from "./testUtils";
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
  it("carries spoiler state and the thumbnail as a placeholder", () => {
    const [s] = reelSlides(spoilerPost);
    expect(s.isSpoiler).toBe(true);
    expect(s.poster).toBe(imagePost.media[0].thumbnailUrl);
  });
});

describe("ReelScreen", () => {
  it("opens at the tapped post from a params snapshot (no session)", () => {
    renderReel({ posts: [imagePost, linkPost], postId: imagePost.id });
    expect(screen.getByText("A local image post")).toBeTruthy();
    expect(getLastReelActive()).toBe(imagePost.id);
  });

  it("has nothing to show for link-only feeds", () => {
    renderReel({ posts: [linkPost], postId: linkPost.id });
    expect(screen.getByText("No media to show")).toBeTruthy();
  });

  it("blurs spoilers (Blur spoilers is on by default)", () => {
    renderReel({ posts: [spoilerPost], postId: spoilerPost.id });
    const cover = screen.getByLabelText("Spoiler. Tap to reveal.");
    fireEvent.press(cover);
    expect(screen.queryByLabelText("Spoiler. Tap to reveal.")).toBeNull();
    expect(
      screen.getByLabelText(
        /Ending revealed, image 1 of 1. Double-tap to zoom/,
      ),
    ).toBeTruthy();
  });

  it("guests can't vote or save; downvote is hidden", () => {
    renderReel({ posts: [imagePost], postId: imagePost.id });
    const up = screen.getByLabelText("Upvote (sign in to vote)");
    expect(up.props.accessibilityState.disabled).toBe(true);
    expect(screen.queryByLabelText("Downvote")).toBeNull();
    expect(screen.queryByLabelText("Save")).toBeNull();
  });

  it("starts a gallery post at the requested media index", () => {
    renderReel({ posts: [galleryPost], postId: galleryPost.id, mediaIndex: 2 });
    const pager = screen
      .UNSAFE_getAllByType(ScrollView)
      .find((v) => v.props.horizontal);
    expect(pager?.props.contentOffset.x).toBeGreaterThan(0);
    expect(screen.getByLabelText(/Three photos, image 3 of 3/)).toBeTruthy();
  });

  it("is a live view over a registered session and syncs votes back", () => {
    const unvoted: Post = { ...imagePost, userVote: Vote.None };
    const channel = createPostsChannel([unvoted]);
    const onVote = jest.fn();
    const onActive = jest.fn();
    const sessionId = registerReelSession({
      getPosts: channel.get,
      subscribe: channel.subscribe,
      onVote,
      onActive,
      isGuest: () => false,
      allowDownvote: () => false,
    });
    renderReel({ postId: imagePost.id, sessionId });
    expect(onActive).toHaveBeenCalledWith(imagePost.id);
    // Instance disallows downvotes: hidden even for a signed-in user.
    expect(screen.queryByLabelText("Downvote")).toBeNull();
    fireEvent.press(screen.getByLabelText("Upvote"));
    expect(onVote).toHaveBeenCalledWith(
      imagePost.id,
      expect.objectContaining({ userVote: Vote.Up, score: unvoted.score + 1 }),
    );
    // New pages from the feed show up without reopening.
    act(() => channel.set([unvoted, galleryPost]));
    expect(screen.UNSAFE_getByType(FlatList).props.data).toHaveLength(2);
  });

  it("ignores a stale session id and falls back to params", () => {
    registerReelSession({ getPosts: () => [galleryPost] });
    renderReel({
      posts: [imagePost],
      postId: imagePost.id,
      sessionId: "reel-old",
    });
    expect(screen.getByText("A local image post")).toBeTruthy();
    expect(screen.queryByText("Three photos")).toBeNull();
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

    it("offline save is blocked with a visible message", () => {
      signedIn();
      act(() => __setOffline(true));
      fireEvent.press(screen.getByLabelText("Save"));
      expect(screen.getByText(/You're offline/)).toBeTruthy();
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
