import { sniffImageType, shareImage, saveImageToLibrary } from "../shareMedia";
import { Image } from "expo-image";
import * as Sharing from "expo-sharing";
import * as MediaLibrary from "expo-media-library";
import { __resetOffline, __setOffline } from "../../app/offline";
import {
  __setPackImageFs,
  clearPackImages,
  storePackImage,
} from "../../app/packImages";

// A disk: path → bytes. The cache path the expo-image mock hands out is
// /tmp/cache/img, a file with no extension.
const mockDisk = new Map<string, Uint8Array>();
jest.mock("expo-file-system", () => {
  class File {
    uri: string;
    constructor(...parts: string[]) {
      this.uri = parts.join("/");
    }
    get exists() {
      return mockDisk.has(this.uri);
    }
    open() {
      const bytes = mockDisk.get(this.uri);
      if (!bytes) throw new Error("no such file");
      return { readBytes: (n: number) => bytes.slice(0, n), close: () => {} };
    }
    copy(to: File) {
      if (to.exists) throw new Error("already exists");
      mockDisk.set(to.uri, mockDisk.get(this.uri)!);
    }
    delete() {
      mockDisk.delete(this.uri);
    }
  }
  return { File, Directory: File, Paths: { cache: "file:///cache" } };
});

const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const PNG = Uint8Array.from([0x89, ...ascii("PNG\r\n\u001a\n"), 0, 0, 0, 13]);
const GIF = ascii("GIF89a__________");
const CACHED = "file:///tmp/cache/img";

describe("shareImage", () => {
  beforeEach(() => jest.clearAllMocks());

  it("prefetches then shares the cached file as an image", async () => {
    const ok = await shareImage("https://img.example/cat.jpg");
    expect(ok).toBe(true);
    expect(Image.prefetch).toHaveBeenCalledWith("https://img.example/cat.jpg");
    expect(Sharing.shareAsync).toHaveBeenCalledWith(
      expect.stringMatching(/^file:\/\//),
      expect.objectContaining({ UTI: "public.image" }),
    );
  });

  it("returns false when sharing is unavailable", async () => {
    (Sharing.isAvailableAsync as jest.Mock).mockResolvedValueOnce(false);
    expect(await shareImage("https://img.example/cat.jpg")).toBe(false);
    expect(Sharing.shareAsync).not.toHaveBeenCalled();
  });

  it("returns false for an empty url", async () => {
    expect(await shareImage("")).toBe(false);
  });

  it("returns false when the file can't be resolved", async () => {
    (Image.getCachePathAsync as jest.Mock).mockResolvedValueOnce(null);
    expect(await shareImage("https://img.example/cat.jpg")).toBe(false);
  });
});

describe("saveImageToLibrary", () => {
  beforeEach(() => jest.clearAllMocks());

  it("saves the cached file to the library when permission is granted", async () => {
    expect(await saveImageToLibrary("https://img.example/cat.jpg")).toBe(
      "saved",
    );
    expect(MediaLibrary.saveToLibraryAsync).toHaveBeenCalledWith(
      expect.stringMatching(/^file:\/\//),
    );
  });

  it("returns 'denied' without saving when permission is refused", async () => {
    (MediaLibrary.requestPermissionsAsync as jest.Mock).mockResolvedValueOnce({
      granted: false,
    });
    expect(await saveImageToLibrary("https://img.example/cat.jpg")).toBe(
      "denied",
    );
    expect(MediaLibrary.saveToLibraryAsync).not.toHaveBeenCalled();
  });
});

describe("a cached file with no extension (lemmy.ml's image proxy)", () => {
  const url =
    "https://lemmy.ml/api/v3/image_proxy?url=https%3A%2F%2Fx.test%2Fa.png";
  beforeEach(() => {
    jest.clearAllMocks();
    mockDisk.clear();
  });

  it("is saved under the type its bytes say, every time", async () => {
    mockDisk.set(CACHED, PNG);
    expect(await saveImageToLibrary(url)).toBe("saved");
    expect(await saveImageToLibrary(url)).toBe("saved");
    expect(MediaLibrary.saveToLibraryAsync).toHaveBeenLastCalledWith(
      expect.stringMatching(/^file:\/\/\/cache\/janus-\w+\.png$/),
    );
  });

  it("is shared the same way, with the right MIME type", async () => {
    mockDisk.set(CACHED, GIF);
    expect(await shareImage(url)).toBe(true);
    expect(Sharing.shareAsync).toHaveBeenCalledWith(
      expect.stringMatching(/\.gif$/),
      expect.objectContaining({ mimeType: "image/gif" }),
    );
  });

  it("a named file is passed on as it is, unless it's a GIF in disguise", async () => {
    const jpg = "/tmp/cache/abc.jpg";
    const cache = Image.getCachePathAsync as jest.Mock;
    mockDisk.set(`file://${jpg}`, ascii("RIFF____WEBPVP8 "));
    cache.mockResolvedValueOnce(jpg);
    await saveImageToLibrary("https://x.test/abc.jpg");
    expect(MediaLibrary.saveToLibraryAsync).toHaveBeenLastCalledWith(
      `file://${jpg}`,
    );
    mockDisk.set(`file://${jpg}`, GIF);
    cache.mockResolvedValueOnce(jpg);
    await saveImageToLibrary("https://x.test/abc.jpg");
    expect(MediaLibrary.saveToLibraryAsync).toHaveBeenLastCalledWith(
      expect.stringMatching(/\.gif$/),
    );
  });
});

describe("offline", () => {
  const url = "https://i.redd.it/packed.jpg";
  beforeEach(() => {
    jest.clearAllMocks();
    __setPackImageFs({
      download: async () => 10,
      size: () => 10,
      uri: (name) => `file:///docs/pack-images/${name}`,
      remove: () => {},
      removeAll: () => {},
    });
  });
  afterEach(() => {
    __setOffline(false);
    __resetOffline();
    clearPackImages();
    __setPackImageFs(null);
  });

  it("saves the pack's own copy", async () => {
    await storePackImage(url, "p1");
    __setOffline(true);
    expect(await saveImageToLibrary(url)).toBe("saved");
    expect(MediaLibrary.saveToLibraryAsync).toHaveBeenCalledWith(
      expect.stringMatching(/^file:\/\/\/docs\/pack-images\/\w+\.jpg$/),
    );
    expect(Image.prefetch).not.toHaveBeenCalled();
  });

  it("falls back to it when the network copy can't be had", async () => {
    await storePackImage(url, "p1");
    (Image.getCachePathAsync as jest.Mock).mockResolvedValueOnce(null);
    expect(await shareImage(url)).toBe(true);
    expect(Sharing.shareAsync).toHaveBeenCalledWith(
      expect.stringMatching(/pack-images/),
      expect.anything(),
    );
  });
});

describe("sniffImageType", () => {
  it.each([
    ["jpg", Uint8Array.from([0xff, 0xd8, 0xff, 0xe0])],
    ["png", PNG],
    ["gif", GIF],
    ["webp", ascii("RIFF____WEBPVP8 ")],
    ["avif", ascii("____ftypavif")],
    ["heic", ascii("____ftypheic")],
    [null, ascii("<!DOCTYPE html>")],
    [null, new Uint8Array(0)],
  ])("%s", (type, bytes) => {
    expect(sniffImageType(bytes)).toBe(type);
  });
});
