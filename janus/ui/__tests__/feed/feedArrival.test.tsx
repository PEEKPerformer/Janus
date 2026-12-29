import React from "react";
import { render, screen } from "@testing-library/react-native";
import * as Reanimated from "react-native-reanimated";

import { FeedBody, type FeedBodyProps } from "../../screens/feed/FeedBody";
import { mapLemmyPost } from "../../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../../sources/lemmy/__fixtures__/lemmySamples";

jest.mock("../../screens/feed/FeedRow", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Text: T } = require("react-native");
  return {
    FeedRow: ({ entry }: { entry: { post: { title: string } } }) => (
      <T>{entry.post.title}</T>
    ),
  };
});

const post = mapLemmyPost(lemmyListFixture.posts[0], "lemmy.world");

const body = (loading: boolean) => (
  <FeedBody
    {...({
      feed: {
        items: loading ? [] : [post],
        loading,
        refresh: () => {},
        loadMore: () => {},
      },
      viewMode: "list",
      muted: { ids: [] },
      footer: <></>,
      listHeader: null,
      rows: {
        entries: loading ? [] : [{ post }],
        galleryPosts: [],
        effectivePost: (p: unknown) => p,
        adapterForEntity: () => ({ account: { isGuest: true } }),
        allowDownvote: () => true,
        aiFeedVerdicts: new Map(),
        isAiPending: () => false,
      },
    } as unknown as FeedBodyProps)}
  />
);

/** What the feed's opacity started from, newest last. */
function startsFrom() {
  const starts: unknown[] = [];
  jest.spyOn(Reanimated, "useSharedValue").mockImplementation(((
    init: unknown,
  ) => {
    const first = React.useRef(true);
    if (first.current) starts.push(init);
    first.current = false;
    return { value: init };
  }) as never);
  return starts;
}

afterEach(() => jest.restoreAllMocks());

it("posts fade in over the skeleton they replace", () => {
  const starts = startsFrom();
  const { rerender } = render(body(true));
  starts.length = 0;
  rerender(body(false));
  expect(screen.getByText(post.title)).toBeTruthy();
  expect(starts).toEqual([0]);
});

it("posts already on disk are just there", () => {
  const starts = startsFrom();
  render(body(false));
  expect(screen.getByText(post.title)).toBeTruthy();
  expect(starts).toEqual([1]);
});
