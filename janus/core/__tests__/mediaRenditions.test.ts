import type { MediaItem } from "../model";
import { PACK_IMAGE_PX, packRenditionUrl } from "../mediaRenditions";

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
