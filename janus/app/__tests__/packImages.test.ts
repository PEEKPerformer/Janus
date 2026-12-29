import type { Post } from "../../core/model";
import {
  __setPackImageFs,
  clearPackImages,
  packImageFileName,
  packImageFileUri,
  packImageHeaders,
  packImagesBytes,
  packImageUrlsOf,
  releasePackImages,
  settlePackImages,
  storePackImage,
  type PackImageFs,
} from "../packImages";
import {
  beginPackSession,
  clearPack,
  finishPackSession,
  listPackedItems,
  packImagesOnCache,
  removePackedGroup,
  removePackedItem,
  upsertPackedItem,
  type PackedItem,
} from "../offlinePack";
import { runPack } from "../packer";
import { LEMMY_USER_AGENT } from "../../sources/lemmy/lemmy-adapter";

jest.mock("../communityPrefs", () => ({
  getCommunitySort: jest.fn(async () => undefined),
}));

/** In-memory file layer: name → bytes, plus a download log. */
function fakeFs(opts: { fail?: (url: string) => boolean } = {}) {
  const files = new Map<string, number>();
  const downloads: { url: string; name: string; headers: object }[] = [];
  const fs: PackImageFs = {
    download: jest.fn(async (url, name, headers) => {
      downloads.push({ url, name, headers });
      if (opts.fail?.(url)) throw new Error("UnableToDownload");
      const bytes = 1000 + url.length;
      files.set(name, bytes);
      return bytes;
    }),
    size: (name) => files.get(name) ?? null,
    uri: (name) => `file:///docs/pack-images/${name}`,
    remove: jest.fn((name) => {
      files.delete(name);
    }),
    removeAll: jest.fn(() => files.clear()),
  };
  return { fs, files, downloads };
}

const A = "https://i.redd.it/aaa.jpg";
const B = "https://i.redd.it/bbb.png";
const ML = "https://lemmy.ml/pictrs/image/xyz.webp";

let env: ReturnType<typeof fakeFs>;
beforeEach(() => {
  env = fakeFs();
  __setPackImageFs(env.fs);
  clearPack();
  clearPackImages();
});
afterAll(() => __setPackImageFs(null));

describe("packImageFileName / packImageHeaders", () => {
  it("is stable per URL, distinct across URLs, and keeps the image extension", () => {
    expect(packImageFileName(A)).toBe(packImageFileName(A));
    expect(packImageFileName(A)).not.toBe(packImageFileName(B));
    expect(packImageFileName(A)).toMatch(/^[0-9a-z]+\.jpg$/);
    expect(packImageFileName(`${B}?width=640&s=abc`)).toMatch(/\.png$/);
    expect(packImageFileName("https://x.test/image")).toMatch(/\.img$/);
  });

  it("sends Lemmy's UA to lemmy.ml and pictrs hosts (CFNetwork is dropped there), nothing elsewhere", () => {
    const ua = { "User-Agent": LEMMY_USER_AGENT };
    expect(packImageHeaders(ML)).toEqual(ua);
    expect(packImageHeaders("https://media.lemmy.ml/a.jpg")).toEqual(ua);
    expect(
      packImageHeaders("https://lemmy.world/pictrs/image/abc.jpeg"),
    ).toEqual(ua);
    expect(packImageHeaders(A)).toEqual({});
    expect(packImageHeaders("https://notlemmy.ml.evil.test/a.jpg")).toEqual({});
    expect(LEMMY_USER_AGENT).not.toMatch(/CFNetwork/);
  });
});

describe("durable pack image files", () => {
  it("downloads once into the documents dir and serves the file URI", async () => {
    expect(packImageFileUri(A)).toBeUndefined();
    const bytes = await storePackImage(A, "p1");
    expect(bytes).toBe(1000 + A.length);
    expect(packImageFileUri(A)).toBe(
      `file:///docs/pack-images/${packImageFileName(A)}`,
    );
    // A refresh reuses the file — no second download.
    await storePackImage(A, "p1");
    expect(env.downloads).toHaveLength(1);
    expect(packImageUrlsOf("p1")).toEqual([A]);
    expect(packImagesBytes()).toBe(bytes);
  });

  it("downloads lemmy.ml images with LEMMY_USER_AGENT", async () => {
    await storePackImage(ML, "p1");
    expect(env.downloads[0].headers).toEqual({
      "User-Agent": LEMMY_USER_AGENT,
    });
  });

  it("re-downloads when the file went missing but the record survived", async () => {
    await storePackImage(A, "p1");
    env.files.clear();
    await storePackImage(A, "p1");
    expect(env.downloads).toHaveLength(2);
  });

  it("a failed download rejects and records nothing", async () => {
    env = fakeFs({ fail: () => true });
    __setPackImageFs(env.fs);
    await expect(storePackImage(A, "p1")).rejects.toThrow();
    expect(packImageFileUri(A)).toBeUndefined();
    expect(packImageUrlsOf("p1")).toEqual([]);
  });

  it("a file shared by two posts is deleted only when its last owner goes", async () => {
    await storePackImage(A, "p1");
    await storePackImage(A, "p2");
    await storePackImage(B, "p2");
    releasePackImages("p1");
    expect(packImageFileUri(A)).toBeDefined();
    expect(env.fs.remove).not.toHaveBeenCalled();
    releasePackImages("p2");
    expect(packImageFileUri(A)).toBeUndefined();
    expect(packImageFileUri(B)).toBeUndefined();
    expect(env.files.size).toBe(0);
  });

  it("settle drops what a re-pack no longer includes", async () => {
    await storePackImage(A, "p1");
    await storePackImage(B, "p1");
    settlePackImages("p1", [B]);
    expect(packImageFileUri(A)).toBeUndefined();
    expect(packImageFileUri(B)).toBeDefined();
    expect(packImageUrlsOf("p1")).toEqual([B]);
    // A text-only re-pack owns nothing.
    settlePackImages("p1", []);
    expect(env.files.size).toBe(0);
  });
});

const row = (id: string, over: Partial<PackedItem> = {}): PackedItem => ({
  id,
  title: id,
  community: "r/pics",
  source: "reddit",
  commentCount: 1,
  origin: "feed",
  status: "packed",
  packedAt: 10,
  ...over,
});

describe("pack deletion removes the files", () => {
  const seed = async () => {
    beginPackSession(10);
    upsertPackedItem(row("p1"));
    upsertPackedItem(
      row("p2", { community: "tech", source: "lemmy", packedAt: 10 }),
    );
    finishPackSession(20, { complete: true });
    await storePackImage(A, "p1");
    await storePackImage(B, "p2");
  };

  it("per-thread remove", async () => {
    await seed();
    removePackedItem("p1");
    expect(packImageFileUri(A)).toBeUndefined();
    expect(packImageFileUri(B)).toBeDefined();
  });

  it("per-community remove", async () => {
    await seed();
    expect(removePackedGroup("lemmy|tech")).toBe(1);
    expect(packImageFileUri(B)).toBeUndefined();
    expect(packImageFileUri(A)).toBeDefined();
  });

  it("delete pack / auto-delete (clearPack) wipes every file", async () => {
    await seed();
    clearPack();
    expect(env.fs.removeAll).toHaveBeenCalled();
    expect(packImageFileUri(A)).toBeUndefined();
    expect(packImageFileUri(B)).toBeUndefined();
  });

  it("a completed refresh prunes untouched rows and their files", async () => {
    await seed();
    beginPackSession(30);
    upsertPackedItem(row("p2", { packedAt: 30, source: "lemmy" }));
    finishPackSession(40, { complete: true });
    expect(listPackedItems().map((i) => i.id)).toEqual(["p2"]);
    expect(packImageFileUri(A)).toBeUndefined();
    expect(packImageFileUri(B)).toBeDefined();
  });

  it("packImagesOnCache flags rows packed before durable files (lazy migration)", async () => {
    const legacy = [row("old", { imagesPacked: 3 })];
    expect(packImagesOnCache(legacy)).toBe(true);
    // Text-only, failed and image-less rows don't count.
    expect(
      packImagesOnCache([
        row("t", { imagesSkipped: true }),
        row("f", { status: "failed" }),
        row("n", { imagesPacked: 0 }),
      ]),
    ).toBe(false);
    await storePackImage(A, "old");
    expect(packImagesOnCache(legacy)).toBe(false);
  });
});

describe("the packer stores durable files", () => {
  const post = (n: string, media: unknown[]): Post =>
    ({
      id: `reddit:www.reddit.com:post:${n}`,
      dedupKey: `reddit:${n}`,
      source: "reddit",
      instance: "www.reddit.com",
      title: `Post ${n}`,
      community: {
        id: "reddit:www.reddit.com:community:pics",
        handle: "r/pics",
      },
      commentCount: 1,
      createdAt: 1,
      media,
    }) as unknown as Post;
  const adapter = (posts: Post[]) =>
    ({
      source: "reddit",
      capabilities: {
        sorts: { feed: [{ id: "hot" }], comment: [{ id: "top" }] },
      },
      getFeed: jest.fn(async () => ({ items: posts })),
      getComments: jest.fn(async () => ({ items: [] })),
    }) as any;
  const run = (posts: Post[], storeImage: any, over: object = {}) => {
    const reddit = adapter(posts);
    const lemmy = { ...adapter([]), source: "lemmy" };
    return runPack({ readLater: false, series: false, feedSnapshot: true }, {
      reddit,
      lemmy,
      adapterForEntity: () => reddit,
      resolveSort: async () => "top",
      prefetchImage: jest.fn(async () => true),
      storeImage,
      sleep: async () => {},
      now: () => 100,
      paceMs: 0,
      ...over,
    } as any);
  };

  it("measures real file bytes, records ownership, and counts failures as partial", async () => {
    const p = post("1", [
      { kind: "image", url: A, thumbnailUrl: B },
      { kind: "image", url: "https://bad.test/x.jpg" },
    ]);
    env = fakeFs({ fail: (u) => u.includes("bad.test") });
    __setPackImageFs(env.fs);
    const prefetch = jest.fn(async () => true);
    const summary = await run([p], storePackImage, { prefetchImage: prefetch });
    expect(prefetch).not.toHaveBeenCalled();
    const r = listPackedItems().find((i) => i.id === p.id)!;
    expect(r.status).toBe("partial");
    expect(r.imagesPacked).toBe(2);
    expect(r.imagesFailed).toBe(1);
    expect(r.imageBytes).toBe(1000 + A.length + 1000 + B.length);
    expect(summary.bytes).toBeGreaterThan(r.imageBytes!);
    expect(packImageUrlsOf(p.id).sort()).toEqual([A, B].sort());
    expect(packImageFileUri(A)).toMatch(/^file:\/\//);
  });

  describe("a server that won't make the smaller copy", () => {
    const WHOLE =
      "https://lemmy.ml/api/v3/image_proxy?url=https%3A%2F%2Fcdn.example%2Fa.jpg";
    const p = post("1", [{ kind: "image", url: WHOLE }]);
    const row = () => listPackedItems().find((i) => i.id === p.id)!;
    beforeEach(() => {
      env = fakeFs({ fail: (u) => u.includes("thumbnail=") });
      __setPackImageFs(env.fs);
    });

    it("packs the whole picture instead", async () => {
      await run([p], storePackImage);
      expect(row()).toMatchObject({
        status: "packed",
        imagesPacked: 1,
        imagesFailed: 0,
      });
      // What the offline card and thread ask for, and it stays on a re-pack.
      expect(packImageUrlsOf(p.id)).toEqual([WHOLE]);
      await run([p], storePackImage);
      expect(packImageFileUri(WHOLE)).toMatch(/^file:\/\//);
    });

    it("doesn't ask again once the signal is gone", async () => {
      let offline = false;
      const store = jest.fn(async () => {
        offline = true;
        throw new Error("network");
      });
      await run([p], store, { isOffline: () => offline });
      expect(store).toHaveBeenCalledTimes(1);
      expect(row()).toMatchObject({ status: "partial", imagesFailed: 1 });
    });
  });

  it("a re-pack releases images the post no longer has", async () => {
    await run(
      [post("1", [{ kind: "image", url: A, thumbnailUrl: B }])],
      storePackImage,
    );
    await run([post("1", [{ kind: "image", url: A }])], storePackImage);
    expect(packImageFileUri(B)).toBeUndefined();
    expect(packImageFileUri(A)).toBeDefined();
  });

  it("a stop mid-images keeps the files the post already had", async () => {
    await run(
      [post("1", [{ kind: "image", url: A, thumbnailUrl: B }])],
      storePackImage,
    );
    // Stop right after the first image of the re-pack lands.
    let stop = false;
    const storeThenStop = async (url: string, id: string) => {
      const n = await storePackImage(url, id);
      stop = true;
      return n;
    };
    const summary = await run(
      [post("1", [{ kind: "image", url: A, thumbnailUrl: B }])],
      storeThenStop,
      { shouldStop: () => stop },
    );
    expect(summary.interrupted).toBe("stopped");
    expect(packImageFileUri(A)).toBeDefined();
    expect(packImageFileUri(B)).toBeDefined();
  });
});

describe("screen-sized stills stand in for their originals", () => {
  const SMALL = "https://preview.redd.it/aaa.jpg?width=1080&s=x";

  it("serves the smaller file when a render asks for the original", async () => {
    await storePackImage(SMALL, "p1", A);
    expect(env.downloads.map((d) => d.url)).toEqual([SMALL]);
    expect(packImageFileUri(A)).toBe(packImageFileUri(SMALL));
    expect(packImageFileUri(A)).toMatch(/^file:\/\/\/docs\/pack-images\//);
  });

  it("drops the stand-in with the file", async () => {
    await storePackImage(SMALL, "p1", A);
    releasePackImages("p1");
    expect(packImageFileUri(A)).toBeUndefined();
    expect(packImageFileUri(SMALL)).toBeUndefined();
  });

  it("a re-pack replaces an old full-size file with the small one", async () => {
    await storePackImage(A, "p1"); // packed before stills were resized
    await storePackImage(SMALL, "p1", A);
    settlePackImages("p1", [SMALL]);
    expect(env.fs.remove).toHaveBeenCalledWith(packImageFileName(A));
    expect(packImageFileUri(A)).toBe(packImageFileUri(SMALL));
  });

  it("the packer hands storeImage the small copy and its original", async () => {
    const post = {
      id: "reddit:www.reddit.com:post:img",
      dedupKey: "reddit:img",
      source: "reddit",
      instance: "www.reddit.com",
      title: "Big photo",
      community: {
        id: "reddit:www.reddit.com:community:pics",
        handle: "r/pics",
      },
      commentCount: 0,
      createdAt: 1,
      media: [
        {
          kind: "image",
          url: A,
          width: 4032,
          thumbnailUrl: "https://preview.redd.it/aaa.jpg?width=108&s=t",
          variants: [
            {
              uri: "https://preview.redd.it/aaa.jpg?width=108&s=t",
              width: 108,
            },
            { uri: SMALL, width: 1080 },
          ],
          isNSFW: false,
        },
      ],
    } as unknown as Post;
    const storeImage = jest.fn(async () => 100);
    const reddit = {
      source: "reddit",
      instance: "www.reddit.com",
      capabilities: {
        sorts: { feed: [{ id: "hot" }], comment: [{ id: "top" }] },
      },
      getFeed: jest.fn(async () => ({ items: [post] })),
      getComments: jest.fn(async () => ({ items: [] })),
    } as any;
    const lemmy = {
      ...reddit,
      source: "lemmy",
      getFeed: async () => ({ items: [] }),
    };
    await runPack({ readLater: false, series: false, feedSnapshot: true }, {
      reddit,
      lemmy,
      adapterForEntity: () => reddit,
      resolveSort: async () => "top",
      prefetchImage: async () => true,
      storeImage,
      sleep: async () => {},
      now: () => 1_000,
      paceMs: 0,
    } as any);
    expect(storeImage.mock.calls).toEqual([
      ["https://preview.redd.it/aaa.jpg?width=108&s=t", post.id, undefined],
      [SMALL, post.id, A],
    ]);
  });
});
