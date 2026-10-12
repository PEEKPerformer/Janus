import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";

import { SplitDetailPane } from "../../screens/feed/SplitDetailPane";
import { FeedRow, type FeedRowActions } from "../../screens/feed/FeedRow";
import { mapLemmyPost } from "../../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../../sources/lemmy/__fixtures__/lemmySamples";
import { DEFAULT_SETTINGS } from "../../../app/settingsStore";
import type { Post } from "../../../core/model";

// Capture what the detail pane hands the embedded Post screen.
const mockPostScreen: { props: any } = { props: null };
jest.mock("../../screens/PostScreen", () => ({
  PostScreen: (props: unknown) => {
    mockPostScreen.props = props;
    return null;
  },
}));

const posts: Post[] = lemmyListFixture.posts.map((pv: unknown) =>
  mapLemmyPost(pv, "lemmy.world"),
);

describe("SplitDetailPane", () => {
  beforeEach(() => (mockPostScreen.props = null));

  it("renders the post embedded, with its companions", () => {
    render(
      <SplitDetailPane
        navigation={{ navigate: jest.fn() } as any}
        detailPost={posts[0]}
        companions={[posts[1]]}
      />,
    );
    expect(mockPostScreen.props.route).toMatchObject({
      name: "Post",
      params: { post: posts[0], embedded: true, companions: [posts[1]] },
    });
  });

  it("without companions it still embeds (and omits them)", () => {
    render(
      <SplitDetailPane
        navigation={{ navigate: jest.fn() } as any}
        detailPost={posts[0]}
        companions={[]}
      />,
    );
    expect(mockPostScreen.props.route.params).toEqual({
      post: posts[0],
      embedded: true,
    });
  });

  it("shows the placeholder when nothing is selected", () => {
    render(
      <SplitDetailPane
        navigation={{ navigate: jest.fn() } as any}
        detailPost={null}
        companions={[]}
      />,
    );
    expect(screen.getByText("Select a post to read it here")).toBeTruthy();
    expect(mockPostScreen.props).toBeNull();
  });
});

describe("FeedRow", () => {
  it("opening a card hands its companion posts to actions.open", () => {
    const actions = {
      open: jest.fn(),
      menu: jest.fn(),
      vote: jest.fn(),
      save: jest.fn(),
      openCommunity: jest.fn(),
      openMerged: jest.fn(),
      openLinkedPost: jest.fn(),
      openImage: jest.fn(),
    } as FeedRowActions;
    render(
      <FeedRow
        entry={{ post: posts[0], companions: [posts[1]] }}
        shown={posts[0]}
        guest
        allowDownvote
        swipe={DEFAULT_SETTINGS.swipe}
        haptics={false}
        compact
        showSource={false}
        showHumanChip={false}
        aiPending={false}
        actions={actions}
      />,
    );
    fireEvent.press(screen.getByText(posts[0].title));
    expect(actions.open).toHaveBeenCalledWith(posts[0], [posts[1]]);
  });
});
