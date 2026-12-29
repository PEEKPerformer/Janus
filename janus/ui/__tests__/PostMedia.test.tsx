import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";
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
        labels: undefined,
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
    expect(onOpenImage.mock.calls[0][3].labels).toEqual([
      "A cat on a keyboard",
    ]);
  });
});
