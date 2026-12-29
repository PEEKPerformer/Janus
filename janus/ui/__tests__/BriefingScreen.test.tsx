import React from "react";
import { act, fireEvent, screen } from "@testing-library/react-native";

import { BriefingScreen } from "../screens/BriefingScreen";
import { ToastProvider } from "../components/Toast";
import {
  __resetThreadSeries,
  followSeries,
  initThreadSeries,
  listAllSeries,
} from "../../app/threadSeries";
import { __resetThreadVisits } from "../../app/threadVisits";
import { __setOffline } from "../../app/offline";
import { ForbiddenError } from "../../core/errors";
import type { SourceAdapter } from "../../core/adapter";
import {
  makeAdapters,
  mockNavigation,
  mockRoute,
  renderWithAdapters,
} from "./testUtils";

// Rendered outside a navigator: run focus effects like plain effects.
jest.mock("@react-navigation/native", () => {
  const actual = jest.requireActual("@react-navigation/native");
  const { useEffect } = jest.requireActual("react");
  return {
    ...actual,
    useFocusEffect: (cb: () => void | (() => void)) => useEffect(cb, [cb]),
  };
});
// The pause between two series' requests.
jest.mock("../briefing", () => {
  const actual = jest.requireActual("../briefing");
  return {
    ...actual,
    buildBriefing: (ctx: unknown, opts: object) =>
      actual.buildBriefing(ctx, { ...opts, paceMs: 0 }),
  };
});

const COMMUNITY = {
  id: "reddit:www.reddit.com:community:churning",
  handle: "r/churning",
};
const post = (title: string, native: string) =>
  ({
    id: `reddit:www.reddit.com:post:${native}`,
    title,
    source: "reddit",
    instance: "www.reddit.com",
    community: { ...COMMUNITY, name: "churning" },
    commentCount: 42,
    createdAt: Date.now() - 3_600_000,
    media: [],
  }) as never;
const DAILY = "Daily Question Thread - June 10, 2026";
const follow = (title: string, at: number) =>
  followSeries({ title, source: "reddit", community: COMMUNITY }, at);

async function renderScreen(reddit: Partial<SourceAdapter>) {
  renderWithAdapters(
    <ToastProvider>
      <BriefingScreen
        navigation={mockNavigation as never}
        route={mockRoute() as never}
      />
    </ToastProvider>,
    { adapters: makeAdapters({ reddit }) },
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
}

const online = (): Partial<SourceAdapter> =>
  ({
    search: jest.fn(async () => ({ items: [post(DAILY, "today")] })),
    getFeed: jest.fn(async () => ({ items: [] })),
  }) as never;

beforeEach(async () => {
  mockNavigation.navigate.mockClear();
  mockNavigation.push.mockClear();
  await initThreadSeries();
});
afterEach(() => {
  __resetThreadSeries();
  __resetThreadVisits();
});

describe("Briefing", () => {
  it("a series with no edition left can be unfollowed from its card, and undone", async () => {
    follow(DAILY, 2);
    follow("Weekly Retired Thread", 1);
    await renderScreen(online());
    expect(screen.getByText("New edition · 42 comments")).toBeTruthy();
    // Nothing to open: a tap opens the menu instead of doing nothing.
    fireEvent.press(
      screen.getByRole("button", { name: /No recent edition found/ }),
    );
    fireEvent.press(screen.getByRole("button", { name: "Unfollow series" }));
    expect(listAllSeries().map((s) => s.label)).toEqual([
      "Daily Question Thread",
    ]);
    expect(screen.queryByText("Weekly Retired Thread")).toBeNull();
    fireEvent.press(screen.getByText("Undo"));
    expect(listAllSeries()).toHaveLength(2);
    expect(screen.getByText("Weekly Retired Thread")).toBeTruthy();
  });

  it("the ⋯ button has the same menu; opening the community pushes it", async () => {
    follow(DAILY, 1);
    const community = { id: COMMUNITY.id, name: "churning" };
    await renderScreen({
      ...online(),
      getCommunity: async () => community,
    } as never);
    fireEvent.press(
      screen.getByRole("button", { name: "More for Daily Question Thread" }),
    );
    await act(async () => {
      fireEvent.press(screen.getByRole("button", { name: "Open r/churning" }));
    });
    expect(mockNavigation.push).toHaveBeenCalledWith("Community", {
      community,
    });
  });

  it("offline says so, and checks again once you're back", async () => {
    follow(DAILY, 1);
    __setOffline(true);
    const reddit = online();
    await renderScreen(reddit);
    expect(screen.getByTestId("briefing-unchecked")).toBeTruthy();
    expect(screen.getByText("Couldn't check for a new edition")).toBeTruthy();
    expect(reddit.search).not.toHaveBeenCalled();
    await act(async () => {
      __setOffline(false);
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(screen.queryByTestId("briefing-unchecked")).toBeNull();
    expect(screen.getByText("New edition · 42 comments")).toBeTruthy();
  });

  it("names a community that's gone private", async () => {
    follow(DAILY, 1);
    const gone = async () => {
      throw new ForbiddenError("private");
    };
    await renderScreen({ search: gone, getFeed: gone } as never);
    expect(
      screen.getByText("Couldn't open r/churning. It may be private or gone."),
    ).toBeTruthy();
  });
});
