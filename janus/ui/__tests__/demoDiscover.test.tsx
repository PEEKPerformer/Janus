import React from "react";
import { fireEvent, screen } from "@testing-library/react-native";

import { SearchScreen } from "../screens/SearchScreen";
import {
  createDemoLemmyAdapter,
  createDemoRedditAdapter,
} from "../../sources/demo";
import { mockNavigation, mockRoute, renderWithAdapters } from "./testUtils";

/** Demo mode has something to show on every tab of Search. */
describe("Search in demo mode", () => {
  it("lists trending communities, then finds posts, comments, communities and people", async () => {
    renderWithAdapters(
      <SearchScreen
        navigation={mockNavigation as never}
        route={mockRoute() as never}
      />,
      {
        adapters: {
          reddit: createDemoRedditAdapter(),
          lemmy: createDemoLemmyAdapter("lemmy.world"),
        },
        initialScope: "all",
      },
    );
    const tab = (name: string) =>
      fireEvent.press(screen.getByRole("tab", { name }));
    tab("Communities");
    expect(await screen.findByText("Trending communities")).toBeTruthy();
    fireEvent.changeText(screen.getByTestId("search-input"), "linux");
    expect(await screen.findByText("Go to r/linux")).toBeTruthy();
    expect(
      (await screen.findAllByLabelText(/^r\/linux, .* members, Reddit$/))
        .length,
    ).toBeGreaterThan(0);
    tab("People");
    fireEvent.changeText(screen.getByTestId("search-input"), "demo_reader");
    expect(
      (await screen.findAllByLabelText(/demo_reader.*Reddit$/)).length,
    ).toBeGreaterThan(0);
    tab("Posts");
    expect(await screen.findByText("No results")).toBeTruthy();
    tab("Comments");
    fireEvent.changeText(screen.getByTestId("search-input"), "exactly this");
    expect(
      (await screen.findAllByLabelText(/^Comment by .*exactly this/)).length,
    ).toBeGreaterThan(0);
  });
});
