import React from "react";
import { fireEvent, render } from "@testing-library/react-native";

import { StatsScreen } from "../screens/StatsScreen";
import { ReadLaterScreen } from "../screens/ReadLaterScreen";
import { WatchResultsScreen } from "../screens/WatchResultsScreen";
import { CommunityAboutScreen } from "../screens/CommunityAboutScreen";
import type { Community } from "../../core/model";
import { buildId } from "../../core/ids";
import {
  makeAdapters,
  mockNavigation,
  mockRoute,
  renderWithAdapters,
  settle,
} from "./testUtils";

const nav = mockNavigation as unknown as { goBack: jest.Mock };

beforeEach(() => {
  nav.goBack.mockClear();
});

describe("secondary screens use the shared ScreenHeader", () => {
  it("Stats: left-aligned header with a Back button that pops", async () => {
    const { getByRole, getByLabelText, findByText } = render(
      <StatsScreen
        navigation={mockNavigation as never}
        route={mockRoute() as never}
      />,
    );
    getByRole("header", { name: "Your Janus" });
    fireEvent.press(getByLabelText("Back"));
    expect(nav.goBack).toHaveBeenCalledTimes(1);
    await findByText("Posts seen");
  });

  it("Read Later: empty queue shows the empty state and no Clear action", async () => {
    const { getByRole, findByText, queryByLabelText } = renderWithAdapters(
      <ReadLaterScreen
        navigation={mockNavigation as never}
        route={mockRoute() as never}
      />,
    );
    getByRole("header", { name: "Read Later" });
    await findByText("Nothing queued");
    expect(queryByLabelText("Clear Read Later")).toBeNull();
  });

  it("Watch results: a missing watch still renders the header and an empty state", async () => {
    const { getByRole, getByText } = renderWithAdapters(
      <WatchResultsScreen
        navigation={mockNavigation as never}
        route={mockRoute({ id: "does-not-exist" }) as never}
      />,
    );
    getByRole("header", { name: "Watch" });
    getByText("Watch not found");
    await settle();
  });

  it("Community about: titles the header with the handle and uses section headers", async () => {
    const community: Community = {
      id: buildId({
        source: "lemmy",
        instance: "lemmy.world",
        kind: "community",
        nativeId: "technology",
      }),
      source: "lemmy",
      instance: "lemmy.world",
      name: "technology",
      handle: "c/technology@lemmy.world",
      title: "Technology",
      subscriberCount: 1200,
      subscription: "none",
      description: { markdown: "All about tech." },
    } as unknown as Community;
    const adapters = makeAdapters({
      lemmy: { getCommunity: async () => community },
    });
    const { getByRole, findByRole } = renderWithAdapters(
      <CommunityAboutScreen
        navigation={mockNavigation as never}
        route={mockRoute({ community }) as never}
      />,
      { adapters },
    );
    getByRole("header", { name: "c/technology@lemmy.world" });
    await findByRole("header", { name: "About" });
  });
});
