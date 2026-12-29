import React from "react";
import { Text } from "react-native";
import { act, render, screen } from "@testing-library/react-native";
import { FlashList } from "@shopify/flash-list";
import { FeedList } from "../../screens/feed/FeedBody";
import { useOnStage } from "../../mediaStage";
import { mapLemmyPost } from "../../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../../sources/lemmy/__fixtures__/lemmySamples";

// The row is a stand-in: only what FeedList tells the clips inside it matters.
jest.mock("../../screens/feed/FeedRow", () => ({
  FeedRow: ({ entry }: { entry: { post: { id: string } } }) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Row = require("./feedListStage.test").StageRow;
    return <Row id={entry.post.id} />;
  },
}));

export function StageRow({ id }: { id: string }) {
  return <Text testID={id}>{useOnStage(id) ? "on" : "off"}</Text>;
}

const entries = lemmyListFixture.posts.map((pv: unknown) => ({
  post: mapLemmyPost(pv, "lemmy.world"),
}));

let isGuest = true;
const show = () =>
  render(
    <FeedList
      feed={
        { refreshing: false, refresh: () => {}, loadMore: () => {} } as never
      }
      rows={
        {
          entries,
          galleryPosts: [],
          effectivePost: (p: unknown) => p,
          adapterForEntity: () => ({ account: { isGuest }, capabilities: {} }),
          allowDownvote: () => true,
          aiFeedVerdicts: new Map(),
          isAiPending: () => false,
        } as never
      }
      showSource={false}
      listHeader={null}
      footer={<></>}
      bottomInset={0}
      emptyComponent={<></>}
    />,
  );

describe("FeedList", () => {
  it("tells the clips in its rows when they scroll off screen", () => {
    show();
    const state = (i: number) =>
      screen.getByTestId(entries[i].post.id).props.children;
    expect([state(0), state(1)]).toEqual(["on", "on"]);
    const [pair] =
      screen.UNSAFE_getByType(FlashList).props.viewabilityConfigCallbackPairs;
    act(() =>
      pair.onViewableItemsChanged({ viewableItems: [{ item: entries[1] }] }),
    );
    expect([state(0), state(1)]).toEqual(["off", "on"]);
  });

  it("never reuses a guest's row, which can't be swiped, for a signed-in one", () => {
    show();
    const { getItemType } = screen.UNSAFE_getByType(FlashList).props as any;
    const asGuest = getItemType(entries[0], 0);
    isGuest = false;
    expect(getItemType(entries[0], 0)).not.toBe(asGuest);
  });
});
