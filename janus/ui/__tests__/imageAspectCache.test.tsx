import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { createMMKV } from "react-native-mmkv";
import {
  IMAGE_ASPECT_CAP,
  __resetImageAspects,
  flushImageAspects,
  peekImageAspect,
  rememberImageAspect,
} from "../imageAspectCache";
import {
  knownAspectRatio,
  measureAspectOnLoad,
  mediaAspectRatio,
} from "../mediaSize";
import { GalleryGrid } from "../components/GalleryGrid";
import { SettingsProvider } from "../SettingsContext";
import { DEFAULT_SETTINGS } from "../../app/settingsStore";
import { mapLemmyPost } from "../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../sources/lemmy/__fixtures__/lemmySamples";
import type { MediaItem, Post } from "../../core/model";

const img = (over: Partial<MediaItem> = {}): MediaItem => ({
  kind: "image",
  url: "https://i.example/a.jpg",
  isNSFW: false,
  ...over,
});

describe("imageAspectCache", () => {
  it("remembers a measured ratio per URL", () => {
    expect(peekImageAspect("https://x/1.png")).toBeUndefined();
    rememberImageAspect("https://x/1.png", 1200, 800);
    expect(peekImageAspect("https://x/1.png")).toBe(1.5);
    expect(peekImageAspect("https://x/2.png")).toBeUndefined();
  });

  it("ignores junk sizes", () => {
    rememberImageAspect("https://x/1.png", 0, 800);
    rememberImageAspect("https://x/2.png", 1, 1000); // 1px tracking strip
    rememberImageAspect(undefined, 10, 10);
    expect(peekImageAspect("https://x/1.png")).toBeUndefined();
    expect(peekImageAspect("https://x/2.png")).toBeUndefined();
  });

  it("persists compactly and survives a restart", () => {
    rememberImageAspect("https://x/1.png", 400, 300);
    flushImageAspects();
    const raw = createMMKV({ id: "janus.imageAspect.v1" }).getString("lru");
    expect(raw).not.toContain("https://"); // hashed keys only
    __resetImageAspects(); // "relaunch": the in-memory mirror is gone
    expect(peekImageAspect("https://x/1.png")).toBeCloseTo(1.333, 3);
  });

  it("evicts least-recently-used entries past the cap", () => {
    for (let i = 0; i < IMAGE_ASPECT_CAP; i++)
      rememberImageAspect(`https://x/${i}.png`, 2, 1);
    // Touch the oldest so it survives; #1 becomes the oldest.
    expect(peekImageAspect("https://x/0.png")).toBe(2);
    rememberImageAspect("https://x/new.png", 1, 2);
    expect(peekImageAspect("https://x/new.png")).toBe(0.5);
    expect(peekImageAspect("https://x/0.png")).toBe(2);
    expect(peekImageAspect("https://x/1.png")).toBeUndefined();
    flushImageAspects();
    __resetImageAspects();
    expect(peekImageAspect("https://x/1.png")).toBeUndefined();
    expect(peekImageAspect("https://x/new.png")).toBe(0.5);
  });
});

describe("mediaSize aspect helpers", () => {
  it("prefers the post data, then the remembered measurement", () => {
    expect(knownAspectRatio(img({ aspectRatio: 1.25 }))).toBe(1.25);
    expect(knownAspectRatio(img({ width: 300, height: 600 }))).toBe(0.5);
    expect(mediaAspectRatio(img())).toBeUndefined();
    rememberImageAspect("https://i.example/a.jpg", 900, 300);
    expect(mediaAspectRatio(img())).toBe(3);
    expect(mediaAspectRatio(img({ aspectRatio: 1 }))).toBe(1);
  });

  it("only measures images whose post data lacks a shape", () => {
    expect(measureAspectOnLoad(img({ aspectRatio: 1.5 }))).toBeUndefined();
    expect(
      measureAspectOnLoad(img({ kind: "video", url: "https://v/x.mp4" })),
    ).toBeUndefined();
    const onLoad = measureAspectOnLoad(img())!;
    onLoad({ source: { width: 640, height: 480 } });
    expect(mediaAspectRatio(img())).toBeCloseTo(1.333, 3);
  });

  it("keys a thumbnail-only item by its thumbnail", () => {
    const thumbOnly = img({ url: "", thumbnailUrl: "https://t/1.jpg" });
    measureAspectOnLoad(thumbOnly)!({ source: { width: 100, height: 200 } });
    expect(mediaAspectRatio(thumbOnly)).toBe(0.5);
  });
});

describe("GalleryGrid uses remembered ratios deterministically", () => {
  const base = mapLemmyPost(lemmyListFixture.posts[0], "lemmy.world");
  const post: Post = {
    ...base,
    id: `${base.id}-nodims` as Post["id"],
    media: [
      {
        kind: "image",
        url: "https://i.example/tall.jpg",
        thumbnailUrl: "https://i.example/tall-t.jpg",
        isNSFW: false,
      },
    ],
  };
  const noop = () => {};
  const grid = (posts: Post[]) => (
    <SettingsProvider initial={DEFAULT_SETTINGS}>
      <GalleryGrid
        posts={posts}
        onPressPost={noop}
        onEndReached={noop}
        refreshing={false}
        onRefresh={noop}
        atEnd
      />
    </SettingsProvider>
  );
  const heightOf = () =>
    screen.getByTestId(`gallery-img-${post.id}`).props.style.height;
  const widthOf = () =>
    screen.getByTestId(`gallery-img-${post.id}`).props.style.width;

  it("sizes an undimensioned cell from a measurement made on an earlier visit", () => {
    rememberImageAspect("https://i.example/tall.jpg", 600, 1000);
    render(grid([post]));
    expect(heightOf()).toBeCloseTo(widthOf() / 0.6, 5);
  });

  it("a measurement landing mid-session doesn't resize the laid-out cell", () => {
    const view = render(grid([post]));
    const before = heightOf();
    expect(before).toBeCloseTo(widthOf(), 5); // unknown → square
    fireEvent(screen.getByTestId(`gallery-img-${post.id}`), "load", {
      source: { width: 600, height: 1000 },
    });
    expect(peekImageAspect("https://i.example/tall.jpg")).toBe(0.6);
    view.rerender(grid([post, { ...post, id: "other" as Post["id"] }]));
    expect(heightOf()).toBe(before);
    // …but the next visit (a fresh grid) uses it.
    view.unmount();
    render(grid([post]));
    expect(heightOf()).toBeCloseTo(widthOf() / 0.6, 5);
  });
});
