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

async function renderScreen(
  reddit: Partial<SourceAdapter>,
  hn?: Partial<SourceAdapter>,
) {
  renderWithAdapters(
    <ToastProvider>
      <BriefingScreen
        navigation={mockNavigation as never}
        route={mockRoute() as never}
      />
    </ToastProvider>,
    { adapters: makeAdapters({ reddit, hn }) },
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

  describe("undone after a refresh began", () => {
    const labels = () =>
      screen
        .getAllByRole("button", { name: /^More for / })
        .map((b) => b.props.accessibilityLabel.replace("More for ", ""));
    const ALL = ["Daily Question Thread", "Weekly Chat", "Weekly Wins"];
    const press = (name: string) =>
      fireEvent.press(screen.getByRole("button", { name }));
    const pull = () =>
      screen
        .getByTestId("briefing-list")
        .props.refreshControl.props.onRefresh() as void;
    const settle = () => act(() => new Promise((r) => setTimeout(r, 40)));

    /** Three series, with the network held back until `answer`. */
    async function renderThree() {
      follow(DAILY, 3);
      follow("Weekly Chat", 2);
      follow("Weekly Wins", 1);
      const asked: string[] = [];
      const held: Promise<void>[] = [];
      let answer = () => {};
      await renderScreen({
        ...online(),
        search: async (query: string) => {
          asked.push(query);
          await held[0];
          return { items: [post(DAILY, "today")] };
        },
      } as never);
      expect(labels()).toEqual(ALL);
      asked.length = 0;
      held.push(new Promise((r) => (answer = r)));
      return { asked, answer };
    }

    it("the card stays, and is checked too", async () => {
      const { asked, answer } = await renderThree();
      press("More for Weekly Chat");
      press("Unfollow series");
      act(pull);
      await settle();
      fireEvent.press(screen.getByText("Undo"));
      expect(labels()).toEqual(ALL);
      answer();
      await settle();
      expect(labels()).toEqual(ALL);
      expect(asked.some((q) => q.includes("Weekly Chat"))).toBe(true);
    });

    it("the card goes back where it was", async () => {
      const { answer } = await renderThree();
      press("More for Daily Question Thread");
      act(pull);
      answer();
      await settle();
      press("Unfollow series");
      expect(labels()).toEqual(ALL.slice(1));
      fireEvent.press(screen.getByText("Undo"));
      expect(labels()).toEqual(ALL);
    });
  });

  it("gives no points for comments whose score isn't shown", async () => {
    const ask = {
      id: "hn:news.ycombinator.com:community:ask",
      handle: "Ask HN",
    };
    const title = "Ask HN: Who is hiring? (December 2026)";
    followSeries({ title, source: "hn", community: ask }, 2);
    follow(DAILY, 1);
    const comment = (source: string, name: string, score: number) => ({
      id: `${source}:${name}`,
      source,
      score,
      scoreHidden: source === "hn",
      createdAt: Date.now() - 60_000,
      author: { handle: name },
      body: { text: "hello" },
    });
    await renderScreen(
      {
        ...online(),
        getComments: async () => ({ items: [comment("reddit", "u/bo", 7)] }),
      } as never,
      {
        search: async () => ({
          items: [
            {
              ...(post(title, "x") as object),
              id: "hn:news.ycombinator.com:post:1",
              source: "hn",
              instance: "news.ycombinator.com",
              community: ask,
            },
          ],
        }),
        getComments: async () => ({ items: [comment("hn", "ada", 0)] }),
      } as never,
    );
    expect(screen.getByText("New comments")).toBeTruthy();
    expect(screen.getByLabelText(/^ada, 1 minute ago\. hello/)).toBeTruthy();
    // Reddit's still have theirs.
    expect(screen.getByText("Top new threads")).toBeTruthy();
    expect(screen.getAllByText(/▲/)).toHaveLength(1);
    expect(screen.getByLabelText(/^u\/bo, 7 points, /)).toBeTruthy();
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
