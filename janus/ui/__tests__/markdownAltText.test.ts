/** W14: alt text for inline markdown images. */
import { imageAt, imagesIn, sanitizeAlt, setImageAlt } from "../markdownEditor";

describe("imagesIn / imageAt", () => {
  const text =
    "Look ![](https://x/a.png) and ![cat](https://x/b.png) " +
    '![wave](https://x/e.png "emoji wave") ![Uploading image 1…]()';

  it("lists real images, skipping custom emoji and upload placeholders", () => {
    const imgs = imagesIn(text);
    expect(imgs.map((i) => i.url)).toEqual([
      "https://x/a.png",
      "https://x/b.png",
    ]);
    expect(imgs[1].alt).toBe("cat");
  });

  it("finds the image the caret is in or touching", () => {
    const start = text.indexOf("![cat]");
    expect(imageAt(text, { start: start + 3, end: start + 3 })?.alt).toBe(
      "cat",
    );
    expect(imageAt(text, { start: 2, end: 2 })).toBeNull();
    expect(imageAt(text, { start, end: start + 4 })).toBeNull();
  });
});

describe("setImageAlt", () => {
  it("writes the alt text and puts the caret after the image", () => {
    const text = "a ![](https://x/a.png) b";
    const r = setImageAlt(text, { start: 2, url: "https://x/a.png" }, "A cat");
    expect(r?.text).toBe("a ![A cat](https://x/a.png) b");
    expect(r?.selection.start).toBe("a ![A cat](https://x/a.png)".length);
  });

  it("keeps an image title and finds a moved image by url", () => {
    const text = 'xx ![old](https://x/a.png "t")';
    const r = setImageAlt(text, { start: 0, url: "https://x/a.png" }, "new");
    expect(r?.text).toBe('xx ![new](https://x/a.png "t")');
  });

  it("returns null when the image is gone", () => {
    expect(setImageAlt("no images", { start: 0, url: "u" }, "x")).toBeNull();
  });

  it("sanitizes alt text so it can't break the syntax", () => {
    expect(sanitizeAlt("  a [b]\nc  ")).toBe("a (b) c");
  });
});
