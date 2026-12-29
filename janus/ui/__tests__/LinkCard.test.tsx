import React from "react";
import { act, render, screen } from "@testing-library/react-native";
import { LinkCard } from "../screens/post/LinkCard";
import { PostCard } from "../components/PostCard";
import { isVideoLink } from "../videoHosts";
import type { Post } from "../../core/model";
import { mapLemmyPost } from "../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../sources/lemmy/__fixtures__/lemmySamples";
import { __resetOffline, __setOffline } from "../../app/offline";

const raw = lemmyListFixture.posts[1];
const PROXIED =
  "https://lemmy.ml/api/v3/image_proxy?url=https%3A%2F%2Fcdn.example%2Fhero.jpg";
const linkPost = mapLemmyPost(
  { ...raw, post: { ...raw.post, thumbnail_url: PROXIED } },
  "lemmy.ml",
);

type Node = { type: unknown; props: Record<string, any> };
const sources = () =>
  screen.UNSAFE_root.findAll(
    (n: Node) => typeof n.type === "string" && !!n.props.source?.uri,
  ).map((n: Node) => n.props.source.uri);

const card = (post: Post, url = "https://example.com/story") => (
  <LinkCard post={post} url={url} />
);

afterEach(() => {
  act(() => __setOffline(false));
  __resetOffline();
});

describe("a Lemmy link's preview", () => {
  it("the link card draws a small copy of the picture, not the article URL", () => {
    render(card(linkPost));
    expect(sources()).toEqual([
      expect.stringMatching(
        /^https:\/\/lemmy\.ml.*&thumbnail=\d+&format=webp$/,
      ),
    ]);
  });

  it("the feed card and the compact thumbnail do too", () => {
    render(<PostCard post={linkPost} onPress={() => {}} />);
    expect(sources()).toEqual([expect.stringMatching(/&thumbnail=\d+/)]);
    screen.rerender(<PostCard post={linkPost} onPress={() => {}} compact />);
    expect(sources()).toEqual([expect.stringMatching(/&thumbnail=\d+/)]);
  });

  it("no preview: the link glyph, no request for the article", () => {
    render(card(mapLemmyPost(raw, "lemmy.ml")));
    expect(sources()).toEqual([]);
  });

  it("offline with nothing cached: back to the glyph", () => {
    render(card(linkPost));
    act(() => __setOffline(true));
    const fail = () =>
      act(() => {
        screen.UNSAFE_root.find(
          (n: Node) => typeof n.type === "string" && !!n.props.source?.uri,
        ).props.onError();
      });
    fail();
    fail();
    expect(sources()).toEqual([]);
  });
});

describe("a link to a video", () => {
  const WATCH = "https://www.youtube.com/watch?v=aqz-KE-bpKQ";
  // As Reddit sends one: an outside link with the video's still.
  const youtube: Post = {
    ...linkPost,
    externalLink: WATCH,
    media: [
      {
        kind: "image",
        url: "https://external-preview.redd.it/still.jpg",
        isNSFW: false,
      },
    ],
  };
  const PLAY = /play|video-link/;

  it("has a play button on its still in the post", () => {
    render(card(youtube, WATCH));
    expect(screen.getByLabelText("Open video: youtube.com")).toBeTruthy();
    expect(screen.getByTestId("link-card-play")).toBeTruthy();
  });

  it("and in the feed, unless it's covered", () => {
    render(<PostCard post={youtube} onPress={() => {}} />);
    const badge = () =>
      screen.queryByTestId("post-card-video-link", {
        includeHiddenElements: true,
      });
    expect(badge()).toBeTruthy();
    screen.rerender(
      <PostCard post={{ ...youtube, isNSFW: true }} onPress={() => {}} />,
    );
    expect(badge()).toBeNull();
  });

  it("an article doesn't", () => {
    render(card({ ...youtube, externalLink: "https://example.com/story" }));
    expect(screen.queryByTestId(PLAY)).toBeNull();
  });

  it.each([
    ["https://youtu.be/6GtUaMGUAlE", true],
    ["https://m.youtube.com/watch?v=x", true],
    ["https://clips.twitch.tv/abc", true],
    ["https://tankie.tube/w/oEdi2WNeMrgup71wnVqRd1", true],
    ["https://video.example/videos/watch/1b2c", true],
    ["https://notyoutube.com/watch", false],
    ["https://en.wikipedia.org/w/index.php?title=Cat", false],
    [undefined, false],
  ])("isVideoLink(%s) = %s", (url, is) => {
    expect(isVideoLink(url)).toBe(is);
  });
});

it("a covered post's link preview is blurred", () => {
  render(<LinkCard post={linkPost} url="https://example.com" blurred />);
  const [still] = screen.UNSAFE_root.findAll(
    (n: Node) => typeof n.type === "string" && !!n.props.source?.uri,
  );
  expect(still.props.blurRadius).toBeGreaterThan(0);
});
