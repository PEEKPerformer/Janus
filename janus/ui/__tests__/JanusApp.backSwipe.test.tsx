import React from "react";
import { act, render, screen, waitFor } from "@testing-library/react-native";

import { AccountManager } from "../../app/AccountManager";
import { __resetFirstRunForTests } from "../../app/firstRun";
import {
  DEFAULT_COMMENT_SWIPE,
  migrateSettings,
  updateSettings,
} from "../../app/settingsStore";
import { makeMockAdapter } from "./testUtils";

// This suite is about where a swipe back may start on each screen, not about
// what the screens draw: each stub only hands out its navigation.
let mockNav: {
  navigate: (name: string, params?: object) => void;
  setOptions: (options: object) => void;
};
function mockStub(name: string) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Text: T } = require("react-native");
  return function Stub({ navigation }: { navigation: typeof mockNav }) {
    mockNav = navigation;
    return <T>{name}</T>;
  };
}
jest.mock("../screens/FeedScreen", () => ({
  FeedScreen: mockStub("feed-screen"),
}));
jest.mock("../screens/PostScreen", () => ({
  PostScreen: mockStub("post-screen"),
}));
jest.mock("../screens/InboxScreen", () => ({
  InboxScreen: mockStub("inbox-screen"),
}));
jest.mock("../screens/SettingsScreen", () => ({
  SettingsScreen: mockStub("settings-screen"),
}));

jest.mock("../components/RedditLoginModal", () => ({
  RedditLoginModal: () => null,
}));
jest.mock("../../sources/reddit/RedditCookies", () => ({
  __esModule: true,
  default: {},
}));

// eslint-disable-next-line import/first
import { JanusRoot } from "../JanusApp";

/**
 * What the native screen on top is told ("undefined": its own default, from
 * anywhere since iOS 26).
 */
function backFromAnywhere(): string {
  const told = screen.UNSAFE_root.findAll(
    (n: any) => "fullScreenSwipeEnabled" in n.props,
  );
  return told[told.length - 1].props.fullScreenSwipeEnabled;
}

async function open(name: string, params?: object) {
  await waitFor(() => expect(screen.getByText("feed-screen")).toBeTruthy());
  act(() => mockNav.navigate(name, params));
}

const launch = () =>
  render(
    <JanusRoot
      manager={
        new AccountManager({
          factories: {
            createReddit: () => makeMockAdapter("reddit"),
            createLemmy: (instance) =>
              ({ ...makeMockAdapter("lemmy"), instance }) as never,
          },
          defaultLemmyInstance: "hexbear.net",
        })
      }
    />,
  );

beforeEach(async () => {
  __resetFirstRunForTests();
  await migrateSettings();
});

describe("where a swipe back starts", () => {
  it.each(["Post", "Community", "Inbox"])(
    "%s: at the edge, so a row's swipe to the right is the row's",
    async (name) => {
      launch();
      await open(name, { post: { id: "p" }, community: { id: "c" } });
      expect(backFromAnywhere()).toBe("false");
    },
  );

  it("screens without row swipes keep iOS's own", async () => {
    launch();
    await open("Settings");
    expect(backFromAnywhere()).toBe("undefined");
  });

  // Which communities do is FeedScreen.test.tsx's.
  it("a community whose rows don't swipe can say so itself", async () => {
    launch();
    await open("Community", { community: { id: "c" } });
    await waitFor(() => expect(backFromAnywhere()).toBe("false"));
    act(() => mockNav.setOptions({ fullScreenGestureEnabled: true }));
    expect(backFromAnywhere()).toBe("true");
  });

  it("a thread whose right swipes do nothing gives the drag back to iOS", async () => {
    await updateSettings({
      commentSwipe: {
        ...DEFAULT_COMMENT_SWIPE,
        rightShort: "none",
        rightLong: "none",
      },
    });
    launch();
    await open("Post", { post: { id: "p" } });
    expect(backFromAnywhere()).toBe("true");
  });
});
