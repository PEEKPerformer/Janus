import React from "react";
import { act, render, screen } from "@testing-library/react-native";
import { LinkCard } from "../screens/post/LinkCard";
import { PostCard } from "../components/PostCard";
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

const card = (post: Post) => (
  <LinkCard post={post} url="https://example.com/story" />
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
