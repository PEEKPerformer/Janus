import React from "react";
import {
  Dimensions,
  PixelRatio,
  StyleSheet,
  type ViewStyle,
} from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { PostCard } from "../components/PostCard";
import { PaneWidth } from "../layout";
import { PostMedia } from "../screens/post/PostMedia";
import type { Post } from "../../core/model";
import { mapLemmyPost } from "../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../sources/lemmy/__fixtures__/lemmySamples";

const imagePost = mapLemmyPost(lemmyListFixture.posts[0], "lemmy.world");
const original = imagePost.media[0].url;

type Node = { type: unknown; props: Record<string, any> };
const image = () =>
  screen.UNSAFE_root.find(
    (n: Node) => typeof n.type === "string" && !!n.props.source?.uri,
  );

function renderMedia(
  post: Post,
  over: Partial<React.ComponentProps<typeof PostMedia>> = {},
) {
  const onOpenImage = jest.fn();
  render(
    <PostMedia
      post={post}
      blurNsfw
      blurSpoilers
      onOpenImage={onOpenImage}
      {...over}
    />,
  );
  return onOpenImage;
}

describe("a blurred image in the post", () => {
  const nsfw: Post = { ...imagePost, isNSFW: true };

  it("never shows a sharp placeholder, and doesn't fetch the original yet", () => {
    renderMedia(nsfw);
    expect(image().props.blurRadius).toBeGreaterThan(0);
    // expo-image draws the placeholder unblurred.
    expect(image().props.placeholder).toBeUndefined();
    expect(image().props.source.uri).toMatch(/thumbnail=\d+&format=webp$/);
  });

  it("the first tap reveals the original over the feed's copy", () => {
    const onOpenImage = renderMedia(nsfw);
    fireEvent.press(screen.getByLabelText(/^NSFW image, hidden/));
    expect(onOpenImage).not.toHaveBeenCalled();
    expect(image().props.blurRadius).toBe(0);
    expect(image().props.source.uri).toBe(original);
    expect(image().props.placeholder.uri).toMatch(/thumbnail=\d+/);
  });
});

describe("coming from the feed", () => {
  const PLAIN = "https://lemmy.world/pictrs/image/a.jpeg";
  const PROXIED =
    "https://lemmy.ml/api/v3/image_proxy?url=https%3A%2F%2Fcdn.example%2Fa.jpg";
  afterEach(() => jest.restoreAllMocks());

  it.each([PLAIN, PROXIED])("paints the card's own copy first: %s", (url) => {
    // A 393pt phone at 3x: under the pixel cap, where the width matters.
    jest.spyOn(PixelRatio, "get").mockReturnValue(3);
    const post: Post = {
      ...imagePost,
      community: { ...imagePost.community, icon: undefined },
      media: [{ kind: "image", url, isNSFW: false }],
    };
    render(
      <PaneWidth width={393}>
        <PostCard post={post} onPress={() => {}} />
      </PaneWidth>,
    );
    const drawn = image().props.source.uri;
    expect(drawn).toContain("thumbnail=1005");
    screen.rerender(
      <PaneWidth width={393}>
        <PostMedia post={post} blurNsfw blurSpoilers onOpenImage={() => {}} />
      </PaneWidth>,
    );
    expect(image().props.source.uri).toBe(url);
    expect(image().props.placeholder.uri).toBe(drawn);
  });
});

describe("opening the viewer from the post", () => {
  it("brings every page's small copy, and what the poster wrote", () => {
    const gallery: Post = {
      ...imagePost,
      media: [1, 2].map((n) => ({
        kind: "gallery" as const,
        url: `https://i.redd.it/${n}.jpg`,
        thumbnailUrl: `https://preview.redd.it/${n}-108.jpg`,
        caption: n === 2 ? "After" : undefined,
        linkUrl: n === 2 ? "https://example.com/paint" : undefined,
        isNSFW: false,
      })),
    };
    const onOpenImage = renderMedia(gallery);
    fireEvent.press(screen.getByLabelText(/^Gallery, 2 images/));
    expect(onOpenImage).toHaveBeenCalledWith(
      ["https://i.redd.it/1.jpg", "https://i.redd.it/2.jpg"],
      0,
      [
        "https://preview.redd.it/1-108.jpg",
        "https://preview.redd.it/2-108.jpg",
      ],
      {
        alts: undefined,
        captions: ["", "After"],
        links: ["", "https://example.com/paint"],
      },
    );
  });

  it("alt text names the image, for VoiceOver and the viewer", () => {
    const post: Post = {
      ...imagePost,
      media: [{ ...imagePost.media[0], alt: "A cat on a keyboard" }],
    };
    const onOpenImage = renderMedia(post);
    fireEvent.press(screen.getByLabelText("View image: A cat on a keyboard"));
    expect(onOpenImage.mock.calls[0][3].alts).toEqual(["A cat on a keyboard"]);
  });
});

describe("the picture's box", () => {
  const shaped = (width?: number, height?: number): Post => ({
    ...imagePost,
    media: [
      {
        kind: "image",
        url: "https://i.redd.it/shape.jpg",
        width,
        height,
        isNSFW: false,
      },
    ],
  });
  const style = () => StyleSheet.flatten(image().props.style);
  const box = () => screen.getByTestId("post-media-box");
  /** The column's width, which is all layout decides. */
  const layout = (width: number) =>
    fireEvent(box(), "layout", {
      nativeEvent: { layout: { width, height: 0 } },
    });
  /** Every aspectRatio and maxHeight in the picture, view by view. */
  const sizes = () =>
    screen.UNSAFE_root.findAll((n: Node) => typeof n.type === "string")
      .map((n: Node) => StyleSheet.flatten(n.props.style) ?? {})
      .filter((s: ViewStyle) => s.aspectRatio || s.maxHeight)
      .map((s: ViewStyle) => [s.aspectRatio, s.maxHeight]);
  const maxHeight = Dimensions.get("window").height * 0.75;

  it("is the picture's own shape, portrait or not", () => {
    renderMedia(shaped(3000, 4000));
    layout(400);
    expect(sizes()).toEqual([
      [undefined, maxHeight],
      [0.75, undefined],
    ]);
    expect(screen.queryByText("Tap for full image")).toBeNull();
  });

  it("cuts a very tall one at the bottom, and says there's more", () => {
    renderMedia(shaped(1000, 9000));
    layout(400);
    // Two views. On one, layout keeps the ratio by narrowing the box, and the
    // picture ends up a thin strip against the left edge.
    expect(sizes()).toEqual([
      [undefined, maxHeight],
      [1 / 9, undefined],
    ]);
    expect(StyleSheet.flatten(box().props.style)).toMatchObject({
      width: "100%",
      overflow: "hidden",
    });
    expect(image().props.contentFit).toBe("cover");
    expect(image().props.contentPosition).toBe("top");
    expect(screen.getByText("Tap for full image")).toBeTruthy();
  });

  it("shows a picture of unknown shape whole, without grey bars once loaded", () => {
    renderMedia(shaped());
    layout(400);
    expect(image().props.contentFit).toBe("contain");
    expect(style().backgroundColor).toBeTruthy();
    act(() => image().props.onLoad({ source: { width: 300, height: 900 } }));
    expect(style().backgroundColor).toBeUndefined();
    expect(screen.queryByText("Tap for full image")).toBeNull();
  });

  it("a strip longer than any box still fills the column", () => {
    renderMedia(shaped(1000, 30000));
    layout(400);
    expect(image().props.contentFit).toBe("cover");
    expect(screen.getByText("Tap for full image")).toBeTruthy();
  });

  it("offers another try when it won't load", () => {
    const onOpenImage = renderMedia(shaped(3000, 4000));
    act(() => image().props.onError());
    fireEvent.press(screen.getByText("Try again"));
    expect(screen.queryByText("Couldn't load this image.")).toBeNull();
    expect(onOpenImage).not.toHaveBeenCalled();
  });
});
