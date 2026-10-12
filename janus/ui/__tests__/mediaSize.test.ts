import {
  gridSource,
  imgurSized,
  isMediaPost,
  MAX_SIZED_PX,
  pickVariant,
  pictrsSized,
  targetPixels,
} from "../mediaSize";
import type { MediaItem, Post } from "../../core/model";
import { mapLemmyPost } from "../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../sources/lemmy/__fixtures__/lemmySamples";

const variants = [108, 216, 320, 640, 960, 1080].map((w) => ({
  uri: `https://preview.redd.it/a.jpg?width=${w}`,
  width: w,
  height: w,
}));

const redditImage: MediaItem = {
  kind: "image",
  url: "https://preview.redd.it/a.jpg?source",
  thumbnailUrl: variants[0].uri,
  variants,
  isNSFW: false,
};

describe("targetPixels", () => {
  it("converts points to device pixels, capped", () => {
    expect(targetPixels(190, 3)).toBe(570);
    expect(targetPixels(500, 3)).toBe(MAX_SIZED_PX);
    expect(targetPixels(0, 3)).toBe(MAX_SIZED_PX);
  });
});

describe("pickVariant", () => {
  it("picks the smallest variant at least as wide as the target", () => {
    expect(pickVariant(variants, 570)?.width).toBe(640);
    expect(pickVariant(variants, 100)?.width).toBe(108);
  });
  it("falls back to the largest when none is wide enough", () => {
    expect(pickVariant(variants.slice(0, 3), 900)?.width).toBe(320);
  });
  it("returns undefined without usable variants", () => {
    expect(pickVariant(undefined, 300)).toBeUndefined();
    expect(pickVariant([{ uri: "nope" }], 300)).toBeUndefined();
  });
});

describe("gridSource", () => {
  it("Reddit: a sharp variant, with the cached 108px thumbnail as placeholder", () => {
    expect(gridSource(redditImage, 570)).toEqual({
      uri: variants[3].uri,
      placeholder: variants[0].uri,
    });
  });

  it("Lemmy pictrs: asks the server for a sized webp", () => {
    const m: MediaItem = {
      kind: "image",
      url: "https://lemmy.world/pictrs/image/abc.jpeg",
      thumbnailUrl: "https://lemmy.world/pictrs/image/abc-thumb.jpeg",
      isNSFW: false,
    };
    expect(gridSource(m, 400)).toEqual({
      uri: "https://lemmy.world/pictrs/image/abc.jpeg?thumbnail=400&format=webp",
      placeholder: "https://lemmy.world/pictrs/image/abc-thumb.jpeg",
    });
  });

  it("offline: only the packed urls (url / thumbnailUrl) are used", () => {
    expect(gridSource(redditImage, 570, { offline: true })?.uri).toBe(
      redditImage.url,
    );
    const poster: MediaItem = {
      kind: "video",
      url: "https://v.redd.it/x.mp4",
      thumbnailUrl: "https://preview.redd.it/still.jpg",
      variants,
      isNSFW: false,
    };
    expect(gridSource(poster, 570, { offline: true })?.uri).toBe(
      "https://preview.redd.it/still.jpg",
    );
  });

  it("videos draw a (sized) poster; none without one", () => {
    const v: MediaItem = {
      kind: "video",
      url: "https://v.redd.it/x.mp4",
      thumbnailUrl: variants[0].uri,
      variants,
      isNSFW: false,
    };
    expect(gridSource(v, 300)?.uri).toBe(variants[2].uri); // 320 ≥ 300
    expect(
      gridSource(
        { kind: "video", url: "https://x/clip.mp4", isNSFW: false },
        300,
      ),
    ).toBeUndefined();
  });

  it("an un-varianted GIF shows its still unless asked to animate", () => {
    const gif: MediaItem = {
      kind: "image",
      url: "https://lemmy.world/pictrs/image/cat.gif",
      thumbnailUrl: "https://lemmy.world/pictrs/image/cat-still.jpeg",
      isNSFW: false,
    };
    expect(gridSource(gif, 400)?.uri).toBe(gif.thumbnailUrl);
    expect(gridSource(gif, 400, { animate: true })?.uri).toBe(gif.url);
  });

  it("falls back to the original url (no placeholder when it's the same)", () => {
    const m: MediaItem = {
      kind: "image",
      url: "https://example.com/photo.png",
      isNSFW: false,
    };
    expect(gridSource(m, 400)).toEqual({ uri: m.url, placeholder: undefined });
  });
});

describe("url sizing helpers", () => {
  it("pictrsSized replaces an existing thumbnail/format query", () => {
    expect(
      pictrsSized(
        "https://x.y/pictrs/image/a.png?thumbnail=96&format=jpg",
        640,
      ),
    ).toBe("https://x.y/pictrs/image/a.png?thumbnail=640&format=webp");
  });
  it("imgurSized adds a size suffix to bare ids only", () => {
    expect(imgurSized("https://i.imgur.com/AbCdEfG.jpg", 500)).toBe(
      "https://i.imgur.com/AbCdEfGl.jpg",
    );
    expect(imgurSized("https://i.imgur.com/AbCdEfG.jpg", 900)).toBe(
      "https://i.imgur.com/AbCdEfGh.jpg",
    );
    expect(imgurSized("https://i.imgur.com/AbCdEfGh.jpg", 900)).toBeUndefined();
  });
});

describe("isMediaPost", () => {
  const imagePost = mapLemmyPost(lemmyListFixture.posts[0], "lemmy.world");
  const linkPost = mapLemmyPost(lemmyListFixture.posts[1], "lemmy.world");
  it("accepts image posts and rejects link posts", () => {
    expect(isMediaPost(imagePost)).toBe(true);
    expect(isMediaPost(linkPost)).toBe(false);
  });
  it("rejects a link post even when it carries a preview image", () => {
    const withPreview: Post = {
      ...imagePost,
      externalLink: "https://example.com/story",
    };
    expect(isMediaPost(withPreview)).toBe(false);
  });
});
