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

  it("Lemmy image posts name the original as their thumbnail: no placeholder", () => {
    // As a placeholder it would download the full-size file beside the copy.
    const url = "https://lemmy.world/pictrs/image/abc.jpeg";
    const m: MediaItem = {
      kind: "image",
      url,
      thumbnailUrl: url,
      isNSFW: false,
    };
    expect(gridSource(m, 180)).toEqual({
      uri: `${url}?thumbnail=180&format=webp`,
      placeholder: undefined,
    });
  });

  it("a Lemmy link's preview is sized too, but not from the pack", () => {
    const m: MediaItem = {
      kind: "link",
      url: "https://example.com/story",
      thumbnailUrl:
        "https://lemmy.ml/api/v3/image_proxy?url=https%3A%2F%2Fcdn.example%2Fhero.jpg",
      isNSFW: false,
    };
    expect(gridSource(m, 180)).toEqual({
      uri: `${m.thumbnailUrl}&thumbnail=180&format=webp`,
    });
    expect(gridSource(m, 180, { offline: true, packed: true })?.uri).toBe(
      m.thumbnailUrl,
    );
    const plain = { ...m, thumbnailUrl: "https://cdn.example/hero.jpg" };
    expect(gridSource(plain, 180)?.uri).toBe(plain.thumbnailUrl);
  });

  it("offline + packed: exactly what the packer cached (url / thumbnailUrl)", () => {
    const packedOffline = { offline: true, packed: true };
    expect(gridSource(redditImage, 570, packedOffline)?.uri).toBe(
      redditImage.url,
    );
    // A thumbnail-sized box uses the small packed thumbnail, not the original.
    expect(gridSource(redditImage, 180, packedOffline)?.uri).toBe(
      redditImage.thumbnailUrl,
    );
    const poster: MediaItem = {
      kind: "video",
      url: "https://v.redd.it/x.mp4",
      thumbnailUrl: "https://preview.redd.it/still.jpg",
      variants,
      isNSFW: false,
    };
    expect(gridSource(poster, 570, packedOffline)?.uri).toBe(
      "https://preview.redd.it/still.jpg",
    );
  });

  it("offline but not packed: keeps the online rendition (the one in the disk cache)", () => {
    expect(gridSource(redditImage, 570, { offline: true })).toEqual(
      gridSource(redditImage, 570),
    );
    // `packed` alone (online) changes nothing.
    expect(gridSource(redditImage, 570, { packed: true })).toEqual(
      gridSource(redditImage, 570),
    );
  });

  it("the source itself competes when no variant is wide enough", () => {
    // A 600px Reddit image: resolutions stop at 320.
    const narrow: MediaItem = {
      ...redditImage,
      width: 600,
      height: 600,
      variants: variants.slice(0, 3),
    };
    expect(gridSource(narrow, 567)?.uri).toBe(narrow.url);
    // …but a huge original never beats a variant for a smaller box.
    const huge: MediaItem = { ...redditImage, width: 4000, height: 3000 };
    expect(gridSource(huge, 570)?.uri).toBe(variants[3].uri);
    expect(
      gridSource({ ...huge, variants: variants.slice(0, 5) }, 1080)?.uri,
    ).toBe(variants[4].uri); // 960 upscale beats a 4000px original
  });

  it("a 440pt phone's gallery cell takes the 640px copy, not the 960px one", () => {
    // Two columns: 214pt a cell, 642 device pixels.
    expect(gridSource(redditImage, targetPixels(214, 3))?.uri).toBe(
      variants[3].uri,
    );
    // A clip's still too.
    const clip: MediaItem = { ...redditImage, kind: "video" };
    expect(gridSource(clip, 642)?.uri).toBe(variants[3].uri);
    // A tenth is the limit: a full-width card still gets the 1080px one.
    expect(gridSource(redditImage, 1080)?.uri).toBe(variants[5].uri);
  });

  it("an original barely wider than its largest copy isn't fetched for it", () => {
    const png: MediaItem = {
      ...redditImage,
      width: 1000,
      height: 1000,
      variants: variants.slice(0, 5),
    };
    expect(gridSource(png, 1080)?.uri).toBe(variants[4].uri);
  });

  it("small targets prefer thumbnail-sized renditions over a raw original", () => {
    const plain: MediaItem = {
      kind: "image",
      url: "https://example.com/photo.png",
      thumbnailUrl: "https://example.com/photo-thumb.png",
      isNSFW: false,
    };
    expect(gridSource(plain, 180)?.uri).toBe(plain.thumbnailUrl);
    expect(gridSource(plain, 600)?.uri).toBe(plain.url);
    expect(gridSource(redditImage, 180)?.uri).toBe(variants[1].uri); // 216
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
    expect(imgurSized("https://i.imgur.com/AbCdEfG.jpg", 180)).toBe(
      "https://i.imgur.com/AbCdEfGm.jpg",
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
