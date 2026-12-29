import React from "react";
import { fireEvent, screen } from "@testing-library/react-native";

import { FeedHeader } from "../../screens/feed/FeedHeader";
import { FEED_ROUTE_CAPS } from "../../screens/feed/feedRoute";
import type { Multireddit } from "../../../core/model";
import { mockNavigation, renderWithAdapters, settle } from "../testUtils";

const news = { id: "m1", name: "News", communities: [] } as unknown;

const header = async (multi: Multireddit | null) => {
  mockNavigation.navigate.mockClear();
  renderWithAdapters(
    <FeedHeader
      caps={FEED_ROUTE_CAPS.root}
      navigation={mockNavigation as never}
      community={null}
      multi={multi}
      title="News"
      subtitle="Multireddit"
      sortLabel="Hot"
      sortA11yLabel="Sort: Hot"
      showFollow={false}
      onFollow={() => {}}
      showInbox={false}
      onMore={() => {}}
      onOpenDrawer={() => {}}
      onOpenDrawerSearch={() => {}}
    />,
  );
  await settle();
};

describe("the feed header's search button", () => {
  it("stays inside the multireddit you're reading", async () => {
    await header(news as Multireddit);
    fireEvent.press(screen.getByLabelText("Search in News"));
    expect(mockNavigation.navigate).toHaveBeenCalledWith("Search", {
      multireddit: news,
    });
  });

  it("searches everywhere from any other feed", async () => {
    await header(null);
    fireEvent.press(screen.getByLabelText("Search"));
    expect(mockNavigation.navigate).toHaveBeenCalledWith("Search", undefined);
  });
});
