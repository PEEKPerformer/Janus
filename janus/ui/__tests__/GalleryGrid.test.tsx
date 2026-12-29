import React from "react";
import { Text } from "react-native";
import { fireEvent, render, screen } from "@testing-library/react-native";
import {
  GalleryGrid,
  cellImageWidth,
  columnsFor,
  galleryCells,
} from "../components/GalleryGrid";
import { SettingsProvider } from "../SettingsContext";
import { DEFAULT_SETTINGS, type JanusSettings } from "../../app/settingsStore";
import { mapLemmyPost } from "../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../sources/lemmy/__fixtures__/lemmySamples";
import type { Post } from "../../core/model";
import { __resetReelSession, reportReelActive } from "../reelSession";

const imagePost = mapLemmyPost(lemmyListFixture.posts[0], "lemmy.world"); // image
const linkPost = mapLemmyPost(lemmyListFixture.posts[1], "lemmy.world"); // link, no image
// A gif-as-mp4 post the way the Reddit mapper now produces them (r/gifs etc.)
const gifPost: Post = {
  ...imagePost,
  id: `${imagePost.id}-gif` as Post["id"],
  title: "A gif post",
  media: [
    {
      kind: "video" as const,
      url: "https://preview.redd.it/cat.mp4",
      thumbnailUrl: "https://preview.redd.it/cat-still.jpg",
      isGif: true,
      isNSFW: false,
    },
  ],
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
const nsfwPost: Post = {
  ...imagePost,
  id: `${imagePost.id}-nsfw` as Post["id"],
  title: "Spicy",
  isNSFW: true,
};

const noop = () => {};
function renderGrid(
  props: Partial<React.ComponentProps<typeof GalleryGrid>> & { posts: Post[] },
  settings?: Partial<JanusSettings>,
) {
  return render(
    <SettingsProvider initial={{ ...DEFAULT_SETTINGS, ...settings }}>
      <GalleryGrid
        onPressPost={noop}
        onEndReached={noop}
        refreshing={false}
        onRefresh={noop}
        atEnd
        {...props}
      />
    </SettingsProvider>,
  );
}

describe("galleryCells", () => {
  it("one cell per media post, keyed by post, with a media count", () => {
    const cells = galleryCells([imagePost, linkPost, galleryPost]);
    expect(cells.map((c) => c.key)).toEqual([imagePost.id, galleryPost.id]);
    expect(cells[1].count).toBe(3);
    expect(cells[1].media.url).toBe("https://i.redd.it/1.jpg");
  });

  it("excludes link posts even when they carry a preview image", () => {
    const linkWithPreview = {
      ...imagePost,
      externalLink: "https://example.com/story",
    };
    expect(galleryCells([linkWithPreview, linkPost])).toEqual([]);
  });

  it("includes gif posts, and videos without a poster (as a play tile)", () => {
    const bare: Post = {
      ...gifPost,
      id: "bare" as Post["id"],
      media: [{ kind: "video", url: "https://x/clip.mp4", isNSFW: false }],
    };
    expect(galleryCells([gifPost, bare]).map((c) => c.key)).toEqual([
      gifPost.id,
      "bare",
    ]);
  });
});

describe("grid geometry", () => {
  it("2 columns on phone, 3–5 on iPad, from the measured width", () => {
    expect(columnsFor(390)).toBe(2);
    expect(columnsFor(400)).toBe(2); // iPad split-view feed pane
    expect(columnsFor(768)).toBe(4);
    expect(columnsFor(1366)).toBe(5);
  });
  it("cell width accounts for outer + cell padding exactly", () => {
    // (400 - 2*2) / 2 - 2*2 = 194
    expect(cellImageWidth(400, 2)).toBe(194);
  });
});

describe("GalleryGrid", () => {
  it("renders a cell per media post with a descriptive label", () => {
    renderGrid({ posts: [imagePost, linkPost] });
    expect(
      screen.getByLabelText(/^image post: A local image post\. technology/),
    ).toBeTruthy();
    expect(screen.queryByLabelText(/A federated link post/)).toBeNull();
  });

  it("renders gif posts with a GIF badge and gif-labelled cell", () => {
    renderGrid({ posts: [gifPost] });
    expect(screen.getByLabelText(/GIF post: A gif post/)).toBeTruthy();
    expect(screen.getByText("GIF")).toBeTruthy();
  });

  it("shows a stack badge with the image count on multi-image posts", () => {
    renderGrid({ posts: [galleryPost] });
    expect(screen.getByLabelText(/Three photos.*3 images/)).toBeTruthy();
    expect(screen.getByText("3")).toBeTruthy();
  });

  it("blur follows Settings (NSFW chip only while Blur NSFW is on)", () => {
    const first = renderGrid({ posts: [nsfwPost] });
    expect(screen.getByLabelText(/^NSFW image post: Spicy/)).toBeTruthy();
    expect(screen.getByText("NSFW")).toBeTruthy();
    first.unmount();
    const off = renderGrid({ posts: [nsfwPost] }, { blurNsfw: false });
    expect(screen.getByLabelText(/^image post: Spicy/)).toBeTruthy();
    expect(screen.queryByText("NSFW")).toBeNull();
    off.unmount();
    // Hide NSFW covers what still turns up, whatever the other two say.
    renderGrid(
      { posts: [nsfwPost] },
      { hideNsfw: true, blurNsfw: false, revealNsfwInReel: true },
    );
    expect(screen.getByLabelText(/^NSFW image post: Spicy/)).toBeTruthy();
  });

  it("an obscured cell gets no (unblurred) placeholder", () => {
    // expo-image blurs only the main image, so a placeholder would show the
    // NSFW thumbnail sharp while the blurred source loads (or forever, if it fails).
    const first = renderGrid({ posts: [nsfwPost] });
    let img = screen.getByTestId(`gallery-img-${nsfwPost.id}`);
    expect(img.props.blurRadius).toBeGreaterThan(0);
    expect(img.props.placeholder).toBeUndefined();
    first.unmount();
    renderGrid({ posts: [nsfwPost] }, { blurNsfw: false });
    img = screen.getByTestId(`gallery-img-${nsfwPost.id}`);
    expect(img.props.blurRadius).toBe(0);
    expect(img.props.placeholder.uri).toBe(nsfwPost.media[0].thumbnailUrl);
  });

  it("opens the reel at media 0 on tap; long-press opens actions", () => {
    const onOpenReel = jest.fn();
    const onLongPressPost = jest.fn();
    renderGrid({ posts: [imagePost], onOpenReel, onLongPressPost });
    const cell = screen.getByLabelText(/A local image post/);
    fireEvent.press(cell);
    expect(onOpenReel).toHaveBeenCalledWith(imagePost, 0);
    fireEvent(cell, "longPress");
    expect(onLongPressPost).toHaveBeenCalledWith(imagePost);
  });

  it("VoiceOver actions open comments / the menu; the source is spoken (A25)", () => {
    const onPressPost = jest.fn();
    const onLongPressPost = jest.fn();
    renderGrid({
      posts: [imagePost],
      onPressPost,
      onLongPressPost,
      showSource: true,
    });
    const cell = screen.getByTestId("gallery-cell");
    expect(cell.props.accessibilityLabel).toMatch(
      /^image post: A local image post\. .*, on \S+$/,
    );
    expect(cell.props.accessibilityLabel).not.toMatch(/\dk\b/);
    expect(cell.props.accessibilityHint).toBe("Opens full screen.");
    expect(
      cell.props.accessibilityActions.map((a: { name: string }) => a.name),
    ).toEqual(["Open comments", "More actions"]);
    fireEvent(cell, "accessibilityAction", {
      nativeEvent: { actionName: "Open comments" },
    });
    expect(onPressPost).toHaveBeenCalledWith(imagePost);
    fireEvent(cell, "accessibilityAction", {
      nativeEvent: { actionName: "more" },
    });
    expect(onLongPressPost).toHaveBeenCalledWith(imagePost);
  });

  it("empty feed: explains and offers 'Show as list'", () => {
    const onSwitchToList = jest.fn();
    renderGrid({ posts: [linkPost], onSwitchToList });
    expect(screen.getByText("No images in this feed")).toBeTruthy();
    fireEvent.press(screen.getByLabelText("Show as list"));
    expect(onSwitchToList).toHaveBeenCalled();
  });

  it("an empty grid takes the feed's own explanation and still offers more", () => {
    const footer = <Text>Load more posts</Text>;
    const why = <Text>Your filters hide everything</Text>;
    const grid = renderGrid({
      posts: [],
      atEnd: false,
      emptyComponent: why,
      ListFooterComponent: footer,
    });
    expect(screen.getByText("Your filters hide everything")).toBeTruthy();
    expect(screen.queryByText("No images in this feed")).toBeNull();
    expect(screen.getByText("Load more posts")).toBeTruthy();
    grid.unmount();
    // At the end there's nothing more to offer.
    renderGrid({ posts: [], emptyComponent: why, ListFooterComponent: footer });
    expect(screen.queryByText("Load more posts")).toBeNull();
  });

  it("shows the grid skeleton while a sparse feed is still loading", () => {
    renderGrid({ posts: [linkPost], loadingMore: true });
    expect(screen.getByTestId("skeleton-grid")).toBeTruthy();
  });

  it("auto-loads more when images are sparse, bounded and not at the end", () => {
    const onEndReached = jest.fn();
    const view = renderGrid({ posts: [imagePost], onEndReached, atEnd: false });
    expect(onEndReached).toHaveBeenCalledTimes(1);
    // Same page, still loading-free: doesn't re-ask for the same page.
    view.rerender(
      <SettingsProvider initial={DEFAULT_SETTINGS}>
        <GalleryGrid
          posts={[imagePost]}
          onPressPost={noop}
          onEndReached={onEndReached}
          refreshing={false}
          onRefresh={noop}
          atEnd={false}
        />
      </SettingsProvider>,
    );
    expect(onEndReached).toHaveBeenCalledTimes(1);
  });

  it("does not auto-load at the end of the feed", () => {
    const onEndReached = jest.fn();
    renderGrid({ posts: [imagePost], onEndReached, atEnd: true });
    expect(onEndReached).not.toHaveBeenCalled();
  });

  it("draws a source dot only in mixed feeds", () => {
    const first = renderGrid({ posts: [imagePost] });
    expect(screen.queryByTestId("gallery-source-lemmy")).toBeNull();
    first.unmount();
    renderGrid({ posts: [imagePost], showSource: true });
    expect(screen.getByTestId("gallery-source-lemmy")).toBeTruthy();
  });

  it("sizes cells from the measured width, not the window", () => {
    renderGrid({ posts: [imagePost] });
    fireEvent(screen.getByTestId("gallery-grid"), "layout", {
      nativeEvent: { layout: { width: 400, height: 800 } },
    });
    const img = screen.getByTestId(`gallery-img-${imagePost.id}`);
    expect(img.props.style.width).toBe(194);
    // Lemmy pictrs gets a server-sized rendition, the thumb as placeholder.
    expect(img.props.source.uri).toMatch(/\?thumbnail=\d+&format=webp$/);
    expect(img.props.placeholder.uri).toBe(imagePost.media[0].thumbnailUrl);
  });
});

describe("GalleryGrid — following the reel", () => {
  afterEach(() => __resetReelSession());

  it("asks whose Reel reported, so a grid ignores another feed's Reel", () => {
    const follows = jest.fn((sid: string | undefined) => sid === "reel-mine");
    renderGrid({ posts: [imagePost], followsReelSession: follows });
    reportReelActive(imagePost.id, "reel-other");
    reportReelActive(imagePost.id, "reel-mine");
    expect(follows.mock.calls.map((c) => c[0])).toEqual([
      "reel-other",
      "reel-mine",
    ]);
  });
});
