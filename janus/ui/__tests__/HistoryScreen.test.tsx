import React from "react";
import { Alert } from "react-native";
import { act, fireEvent, screen } from "@testing-library/react-native";

import { HistoryScreen } from "../screens/HistoryScreen";
import { listRecentSearches, rememberSearch } from "../../app/recentSearches";
import {
  __resetThreadVisits,
  initThreadVisits,
  listHistory,
  recordVisit,
} from "../../app/threadVisits";
import { mockNavigation, mockRoute, renderWithAdapters } from "./testUtils";

afterEach(() => __resetThreadVisits());

it("Clear history takes the recent searches with it, and says so", async () => {
  await initThreadVisits();
  recordVisit({
    id: "reddit:www.reddit.com:post:t3_a",
    title: "A cat",
    source: "reddit",
    community: { id: "reddit:www.reddit.com:community:aww", handle: "r/aww" },
    commentCount: 1,
  } as never);
  rememberSearch("something private");
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  renderWithAdapters(
    <HistoryScreen
      navigation={mockNavigation as never}
      route={mockRoute() as never}
    />,
  );
  expect(await screen.findByText("A cat")).toBeTruthy();
  fireEvent.press(screen.getByLabelText("Clear history"));
  const [, message, buttons] = alert.mock.calls[0];
  expect(message).toMatch(/recent searches/);
  await act(async () => buttons![1].onPress!());
  expect(listHistory()).toEqual([]);
  expect(listRecentSearches()).toEqual([]);
  alert.mockRestore();
});
