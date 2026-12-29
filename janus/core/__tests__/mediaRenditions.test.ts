import type { MediaItem } from "../model";
import {
  isPictrsUrl,
  PACK_IMAGE_PX,
  packRenditionUrl,
  pictrsOriginal,
  pictrsSized,
} from "../mediaRenditions";

const still = (over: Partial<MediaItem>): MediaItem => ({
  kind: "image",
  url: "https://i.redd.it/orig.jpg",
  isNSFW: false,
  ...over,
});
const v = (w: number) => ({
  uri: `https://preview.redd.it/orig.jpg?width=${w}&s=x`,
  width: w,
});

describe("packRenditionUrl (what a pack stores for a still)", () => {
  it("picks the smallest Reddit preview at least a phone screen wide", () => {
    expect(PACK_IMAGE_PX).toBe(1080);
    expect(
      packRenditionUrl(
        still({ width: 4032, variants: [v(108), v(640), v(1080)] }),
      ),
    ).toBe(v(1080).uri);
  });

  it("keeps an original that's no bigger than the target", () => {
    expect(
      packRenditionUrl(still({ width: 900, variants: [v(108), v(640)] })),
    ).toBe("https://i.redd.it/orig.jpg");
    expect(
      packRenditionUrl(still({ url: "https://x.test/a.jpg", width: 800 })),
    ).toBe("https://x.test/a.jpg");
  });

  it("settles for a 960px preview, never a lone thumbnail", () => {
    expect(
      packRenditionUrl(still({ width: 4000, variants: [v(108), v(960)] })),
    ).toBe(v(960).uri);
    expect(packRenditionUrl(still({ width: 4000, variants: [v(108)] }))).toBe(
      "https://i.redd.it/orig.jpg",
    );
  });

  it("resizes pictrs and imgur, keeps GIFs and unknown hosts whole", () => {
    expect(
      packRenditionUrl(
        still({ url: "https://lemmy.world/pictrs/image/a.png" }),
      ),
    ).toBe("https://lemmy.world/pictrs/image/a.png?thumbnail=1080&format=webp");
    expect(
      packRenditionUrl(still({ url: "https://i.imgur.com/AbCdEfG.jpg" })),
    ).toBe("https://i.imgur.com/AbCdEfGh.jpg");
    const gif = still({
      kind: "gallery",
      url: "https://i.redd.it/a.gif",
      isGif: true,
      variants: [v(1080)],
    });
    expect(packRenditionUrl(gif)).toBe("https://i.redd.it/a.gif");
    expect(packRenditionUrl(still({ url: "https://x.test/big.jpg" }))).toBe(
      "https://x.test/big.jpg",
    );
  });
});

describe("an instance's image proxy (lemmy.ml's federated images)", () => {
  const proxied =
    "https://lemmy.ml/api/v3/image_proxy?url=https%3A%2F%2Flemmy.world%2Fpictrs%2Fimage%2Fba55.jpeg";
  // pictrs answers 500 to any resize of these, 200 to the plain URL.
  const withQuery =
    "https://lemmy.ml/api/v3/image_proxy?url=https%3A%2F%2Fpreview.redd.it%2Fa.png%3Fwidth%3D1200";

  it("is resized like a pictrs image, the inner URL untouched", () => {
    expect(isPictrsUrl(proxied)).toBe(true);
    expect(pictrsSized(proxied, 640)).toBe(
      `${proxied}&thumbnail=640&format=webp`,
    );
    expect(packRenditionUrl(still({ url: proxied }))).toBe(
      `${proxied}&thumbnail=1080&format=webp`,
    );
  });

  it("is left alone when the inner URL has its own query", () => {
    expect(isPictrsUrl(withQuery)).toBe(false);
    expect(packRenditionUrl(still({ url: withQuery }))).toBe(withQuery);
  });

  it("pictrsOriginal undoes a resize, and only a resize", () => {
    const hosted = "https://lemmy.world/pictrs/image/a.png";
    expect(pictrsOriginal(pictrsSized(proxied, 640))).toBe(proxied);
    expect(pictrsOriginal(pictrsSized(hosted, 640))).toBe(hosted);
    expect(pictrsOriginal(hosted)).toBeUndefined();
    expect(
      pictrsOriginal("https://x.test/a.png?thumbnail=1&format=webp"),
    ).toBeUndefined();
    expect(pictrsOriginal(undefined)).toBeUndefined();
  });
});

describe("images from Lemmy 1.0 (checked on voyager.lemmy.ml)", () => {
  const own = "https://voyager.lemmy.ml/api/v4/image/521c3e96.jpeg";
  const proxied =
    "https://voyager.lemmy.ml/api/v4/image/proxy?url=https%3A%2F%2Ffeddit.it%2Fpictrs%2Fimage%2F64bd.jpeg";

  it("are resized with 1.0's own names for it", () => {
    expect(isPictrsUrl(own)).toBe(true);
    expect(pictrsSized(own, 640)).toBe(`${own}?max_size=640&file_type=webp`);
    expect(isPictrsUrl(proxied)).toBe(true);
    // Some arrive with a size of the server's choosing.
    expect(pictrsSized(`${proxied}&max_size=512`, 640)).toBe(
      `${proxied}&max_size=640&file_type=webp`,
    );
    expect(pictrsOriginal(pictrsSized(own, 640))).toBe(own);
    expect(pictrsOriginal(pictrsSized(proxied, 640))).toBe(proxied);
  });

  it("another site's /api/v4 isn't an image", () => {
    expect(isPictrsUrl("https://gitlab.com/api/v4/projects/1")).toBe(false);
  });
});
