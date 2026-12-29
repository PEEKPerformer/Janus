import React from "react";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react-native";
import { buildPackDeps } from "../backgroundPack";
import { Markdown, picturesIn } from "../components/Markdown";
import { CrosspostCard } from "../components/CrosspostCard";
import { PostCard } from "../components/PostCard";
import { GalleryGrid } from "../components/GalleryGrid";
import { ZoomableImage } from "../components/ZoomableImage";
import { PostMedia } from "../screens/post/PostMedia";
import { SettingsProvider } from "../SettingsContext";
import { DEFAULT_SETTINGS } from "../../app/settingsStore";
import { mapLemmyPost } from "../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../sources/lemmy/__fixtures__/lemmySamples";
import { __resetOffline, __setOffline } from "../../app/offline";
import {
  beginPack,
  clearPack,
  getPackedItem,
  upsertPackedItem,
} from "../../app/offlinePack";
import { packImageTargets, runPack } from "../../app/packer";
import { getPackPrefs } from "../../app/packPrefs";
import {
  __setPackImageFs,
  clearPackImages,
  packImageFileUri,
  storePackImage,
  type PackImageFs,
} from "../../app/packImages";
import { COMMENTS_CACHE, commentsCacheKey } from "../../app/contentCaches";
import {
  packedSortFallback,
  useThreadComments,
} from "../screens/post/useThreadComments";
import { ReelScreen, reelSlides } from "../screens/ReelScreen";
import type { Post } from "../../core/model";
import { makeAdapters, renderWithAdapters, settle } from "./testUtils";

jest.mock("../../app/communityPrefs", () => ({
  getCommunitySort: jest.fn(async () => undefined),
  setCommunitySort: jest.fn(async () => {}),
}));

const imagePost = mapLemmyPost(lemmyListFixture.posts[0], "lemmy.world");
const image = imagePost.media[0];

const files = new Map<string, number>();
const fakeFs: PackImageFs = {
  download: async (_url, name) => {
    files.set(name, 10);
    return 10;
  },
  size: (name) => files.get(name) ?? null,
  uri: (name) => `file:///docs/pack-images/${name}`,
  remove: (name) => void files.delete(name),
  removeAll: () => files.clear(),
};

const packRow = (id = imagePost.id) => {
  beginPack(1);
  upsertPackedItem({
    id,
    title: imagePost.title,
    community: imagePost.community.handle,
    source: imagePost.source,
    commentCount: 0,
    origin: "feed",
    status: "packed",
    sort: "Top",
  });
};

/** The expo-image mock (a View carrying `source`). */
const imageNodes = () =>
  screen.UNSAFE_root.findAll(
    (n: { type: unknown; props: Record<string, any> }) =>
      typeof n.type === "string" &&
      typeof n.props.source?.uri === "string" &&
      "transition" in n.props,
  );
const fail = () =>
  act(() => {
    imageNodes()[0].props.onError?.();
  });
const missing = () =>
  screen.queryAllByTestId(/not-in-pack|gallery-missing/, {
    includeHiddenElements: true,
  });

beforeEach(() => {
  __setPackImageFs(fakeFs);
  files.clear();
});
afterEach(() => {
  act(() => __setOffline(false));
  __resetOffline();
  clearPack();
  clearPackImages();
});
afterAll(() => __setPackImageFs(null));

describe("durable pack files are served offline", () => {
  it("a packed post's image resolves to its file offline, the URL online", async () => {
    packRow();
    await storePackImage(image.url!, imagePost.id);
    render(<PostCard post={imagePost} onPress={() => {}} />);
    expect(imageNodes()[0].props.source.uri).toMatch(/^https:/);
    act(() => __setOffline(true));
    expect(imageNodes()[0].props.source.uri).toMatch(
      /^file:\/\/\/docs\/pack-images\//,
    );
    act(() => __setOffline(false));
    expect(imageNodes()[0].props.source.uri).toMatch(/^https:/);
  });

  // Neither draws with a `transition`, so not imageNodes().
  const drawn = () =>
    screen.UNSAFE_root.findAll(
      (n: { type: unknown; props: Record<string, any> }) =>
        typeof n.type === "string" && !!n.props.source?.uri,
    );
  const THUMB = "https://lemmy.world/pictrs/image/thumb.jpeg";

  it("a link post's thumbnail in the card feed, or the link glyph", async () => {
    const link: Post = {
      ...imagePost,
      community: { ...imagePost.community, icon: undefined },
      externalLink: "https://example.com/story",
      media: [
        {
          kind: "link",
          url: "https://example.com/story",
          thumbnailUrl: THUMB,
          isNSFW: false,
        },
      ],
    };
    packRow();
    await storePackImage(THUMB, link.id);
    render(<PostCard post={link} onPress={() => {}} />);
    expect(drawn()[0].props.source.uri).toMatch(/^https:.*thumbnail=\d+/);
    act(() => __setOffline(true));
    expect(drawn()[0].props.source.uri).toMatch(/^file:\/\/\/docs/);
    // Nothing to show: the link glyph, not an empty square.
    act(() => drawn()[0].props.onError());
    expect(drawn()).toHaveLength(0);
  });

  it("a crosspost's preview of the original", async () => {
    const original: Post = {
      ...imagePost,
      media: [{ ...image, thumbnailUrl: THUMB }],
    };
    await storePackImage(THUMB, "the-crosspost");
    render(<CrosspostCard post={original} />);
    expect(drawn()[0].props.source.uri).toBe(THUMB);
    act(() => __setOffline(true));
    expect(drawn()[0].props.source.uri).toMatch(/^file:\/\/\/docs/);
    act(() => drawn()[0].props.onError());
    expect(missing()).toHaveLength(1);
  });

  it("a pack made before durable files (no file) keeps the cached URL — lazy migration", () => {
    packRow();
    render(<PostCard post={imagePost} onPress={() => {}} />);
    act(() => __setOffline(true));
    expect(imageNodes()[0].props.source.uri).toBe(image.url);
  });
});

describe('"Not in your pack" placeholder', () => {
  it("offline: tries the source, then its placeholder, then shows the quiet placeholder", () => {
    render(<PostCard post={imagePost} onPress={() => {}} />);
    act(() => __setOffline(true));
    const first = imageNodes()[0].props.source.uri;
    fail();
    // The smaller cached rendition gets promoted to the source.
    expect(imageNodes()[0].props.source.uri).not.toBe(first);
    expect(missing()).toHaveLength(0);
    fail();
    expect(imageNodes()).toHaveLength(0);
    expect(missing()).toHaveLength(1);
    expect(
      screen.getByLabelText(/View image, image not in your pack/, {
        includeHiddenElements: true,
      }),
    ).toBeTruthy();
    // Back online: the real image is tried again, the placeholder goes.
    act(() => __setOffline(false));
    expect(missing()).toHaveLength(0);
    expect(imageNodes()).toHaveLength(1);
  });

  it("never shows online, even when a load fails", () => {
    render(<PostCard post={imagePost} onPress={() => {}} />);
    fail();
    fail();
    expect(missing()).toHaveLength(0);
    expect(imageNodes()).toHaveLength(1);
  });

  it("online, a resized Lemmy copy that fails falls back to the original", () => {
    render(<PostCard post={imagePost} onPress={() => {}} />);
    expect(imageNodes()[0].props.source.uri).toMatch(/thumbnail=\d+/);
    fail();
    expect(imageNodes()[0].props.source.uri).toBe(image.url);
    // Nothing left to try: the slot stays as it is.
    fail();
    expect(imageNodes()[0].props.source.uri).toBe(image.url);
  });

  it("compact thumbnails get the glyph-only placeholder", () => {
    render(<PostCard post={imagePost} onPress={() => {}} compact />);
    act(() => __setOffline(true));
    fail();
    fail();
    expect(missing()).toHaveLength(1);
    expect(screen.queryByText("Not in your pack")).toBeNull();
  });

  it("gallery cells", () => {
    render(
      <SettingsProvider initial={DEFAULT_SETTINGS}>
        <GalleryGrid
          posts={[imagePost]}
          onPressPost={() => {}}
          onEndReached={() => {}}
          refreshing={false}
          onRefresh={() => {}}
          atEnd
        />
      </SettingsProvider>,
    );
    act(() => __setOffline(true));
    fail();
    fail();
    expect(
      screen.getByTestId(`gallery-missing-${imagePost.id}`, {
        includeHiddenElements: true,
      }),
    ).toBeTruthy();
    // The cell (the VoiceOver element) says so.
    expect(screen.getByTestId("gallery-cell").props.accessibilityLabel).toMatch(
      /\. Image not in your pack$/,
    );
  });

  it("the thread header image (PostMedia)", () => {
    render(
      <PostMedia
        post={imagePost}
        blurNsfw={false}
        blurSpoilers={false}
        onOpenImage={() => {}}
      />,
    );
    act(() => __setOffline(true));
    fail();
    fail();
    expect(missing()).toHaveLength(1);
    expect(
      screen.getByLabelText("View image, image not in your pack"),
    ).toBeTruthy();
  });

  it("the Reel / image viewer page (ZoomableImage)", () => {
    render(
      <ZoomableImage
        uri="https://i.redd.it/full.jpg"
        accessibilityLabel="Image 1 of 3"
      />,
    );
    act(() => __setOffline(true));
    fail();
    expect(screen.getByTestId("zoomable-not-in-pack")).toBeTruthy();
    expect(
      screen.getByLabelText("Image 1 of 3, not in your pack"),
    ).toBeTruthy();
  });
});

describe("pictures in the text", () => {
  const ONE = "https://i.redd.it/one.png";
  const TWO = "https://lemmy.world/pictrs/image/two.png";
  const MOVES = "https://lemmy.world/pictrs/image/moves.gif";
  const body = [
    `Look:\n\n![one](${ONE})`,
    `> ![two](${TWO})`,
    `::: spoiler More\n![gif](${MOVES})\n:::`,
  ].join("\n\n");

  it("a post's own are packed as they are drawn", async () => {
    const post: Post = {
      ...imagePost,
      externalLink: undefined,
      media: [],
      thumbnail: undefined,
      body: { text: body },
    };
    const adapters = makeAdapters({
      lemmy: { getFeed: async () => ({ items: [post] }) },
    });
    await runPack(
      { readLater: false, series: false, feedSnapshot: true },
      buildPackDeps(
        {
          adapters,
          adapterForEntity: () => adapters.lemmy,
          settings: DEFAULT_SETTINGS,
        },
        getPackPrefs(),
        { sleep: async () => {} },
      ),
    );
    expect(getPackedItem(post.id)).toMatchObject({
      status: "packed",
      imagesPacked: 3,
    });
    render(<Markdown source={body} />);
    act(() => __setOffline(true));
    fireEvent.press(screen.getByLabelText("Spoiler: More"));
    expect(imageNodes()).toHaveLength(3);
    for (const n of imageNodes())
      expect(n.props.source.uri).toMatch(/^file:\/\/\/docs/);
    // The viewer, which asks for the originals, has them too.
    for (const uri of [ONE, TWO, MOVES])
      expect(packImageFileUri(uri)).toBeDefined();
  });

  it("stay within the cap, and the post's own picture packs once", () => {
    const many = Array.from({ length: 5 }, (_, i) => ({
      url: `https://i.redd.it/${i}.png`,
    }));
    const post: Post = { ...imagePost, media: [], thumbnail: undefined };
    expect(packImageTargets(post, 3, many)).toEqual(many.slice(0, 3));
    const own = packImageTargets(imagePost);
    expect(
      packImageTargets(imagePost, 10, picturesIn(`![](${image.url})`)),
    ).toEqual(own);
  });

  it("a comment's say so offline, and load once you're back", () => {
    render(<Markdown source={`![cat](${TWO})`} />);
    act(() => __setOffline(true));
    fail(); // the small copy
    fail(); // the original
    expect(screen.getByText("cat · not in your pack")).toBeTruthy();
    expect(screen.queryByText(/Open in browser/)).toBeNull();
    act(() => __setOffline(false));
    expect(imageNodes()[0].props.source.uri).toMatch(/thumbnail=1080/);
  });
});

describe("the Reel offline", () => {
  const THUMB = "https://preview.redd.it/clip.jpg?width=108";
  const clip: Post = {
    ...imagePost,
    id: `${imagePost.id}-clip` as Post["id"],
    media: [
      {
        kind: "video",
        url: "https://v.redd.it/clip/DASH_720.mp4",
        thumbnailUrl: THUMB,
        // What the grid shows online. The packer doesn't fetch it.
        variants: [
          { uri: "https://preview.redd.it/clip.jpg?width=640", width: 640 },
        ],
        isNSFW: false,
      },
    ],
  };
  const open = async (post: Post) => {
    packRow(post.id);
    await storePackImage(THUMB, post.id);
    act(() => __setOffline(true));
    renderWithAdapters(
      <ReelScreen
        navigation={{ goBack: jest.fn(), navigate: jest.fn() } as never}
        route={
          {
            key: "r",
            name: "Reel",
            params: { posts: [post], postId: post.id },
          } as never
        }
      />,
    );
    await settle();
  };
  const FILE = /^file:\/\/\/docs\/pack-images\//;

  it("a packed video keeps its still", async () => {
    await open(clip);
    expect(screen.getByTestId("video-poster").props.source.uri).toMatch(FILE);
  });

  it("so does a covered one, blurred", async () => {
    await open({ ...clip, isNSFW: true });
    const [still] = screen.UNSAFE_root.findAll(
      (n: { type: unknown; props: Record<string, any> }) =>
        typeof n.type === "string" && !!n.props.blurRadius,
    );
    expect(still.props.source.uri).toMatch(FILE);
  });

  it("a gallery page past what the pack holds in full has its small copy", () => {
    const page: Post = {
      ...clip,
      media: [
        {
          kind: "gallery",
          url: "https://i.redd.it/page11.jpg",
          thumbnailUrl: THUMB,
          isNSFW: false,
        },
      ],
    };
    const pack = { offline: true, packed: true };
    expect(reelSlides(page, 570, pack)[0].poster).toBe(THUMB);
    expect(reelSlides(page, 570)[0].poster).toBeUndefined();
  });
});

describe("offline comment sort falls back to the packed sort", () => {
  const sorts = [{ id: "Hot" }, { id: "Top" }, { id: "New" }];
  const seedPacked = () => {
    packRow(); // packed under "Top"
    COMMENTS_CACHE.write(
      commentsCacheKey(imagePost.source, imagePost.id, "Top"),
      { items: [{ id: "c-top" }] },
      1,
    );
  };

  it("packedSortFallback: only when the current sort misses and the packed one hits", () => {
    expect(
      packedSortFallback(imagePost.source, imagePost.id, "Hot", sorts),
    ).toBeNull(); // not packed
    seedPacked();
    expect(
      packedSortFallback(imagePost.source, imagePost.id, "Hot", sorts),
    ).toBe("Top");
    expect(
      packedSortFallback(imagePost.source, imagePost.id, "Top", sorts),
    ).toBeNull(); // same sort
    // Browsing cached the current sort too: it wins.
    COMMENTS_CACHE.write(
      commentsCacheKey(imagePost.source, imagePost.id, "Hot"),
      { items: [] },
      1,
    );
    expect(
      packedSortFallback(imagePost.source, imagePost.id, "Hot", sorts),
    ).toBeNull();
  });

  const hook = (getComments = jest.fn(async () => ({ items: [] }))) =>
    renderHook(() =>
      useThreadComments({
        post: imagePost,
        adapter: {
          capabilities: { sorts: { comment: sorts } },
          getComments,
          loadMoreComments: jest.fn(),
        } as any,
        defaultSortSetting: "hot",
        rememberCommunitySort: false,
        collapseAutoModerator: false,
        focused: true,
      }),
    );

  it("offline, the thread opens under the packed sort with the packed comments", () => {
    seedPacked();
    act(() => __setOffline(true));
    const { result } = hook();
    expect(result.current.commentSort).toBe("Top");
    expect(result.current.allComments.map((c) => c.id)).toEqual(["c-top"]);
  });

  it("online, the user's default stands", async () => {
    seedPacked();
    const { result } = hook();
    expect(result.current.commentSort).toBe("Hot");
    await settle();
  });

  it("an explicit sort choice offline wins over the fallback", async () => {
    seedPacked();
    act(() => __setOffline(true));
    const { result } = hook();
    act(() => result.current.setCommentSort("New"));
    expect(result.current.commentSort).toBe("New");
    act(() => result.current.setCommentSort("Hot"));
    expect(result.current.commentSort).toBe("Hot");
    await settle();
  });
});
