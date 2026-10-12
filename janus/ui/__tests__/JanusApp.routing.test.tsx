import React from "react";
import { render, screen, waitFor } from "@testing-library/react-native";

import { AccountManager } from "../../app/AccountManager";
import {
  __resetFirstRunForTests,
  __simulateColdLaunchForTests,
  completeFirstRun,
  getFirstRun,
  shouldShowOnboarding,
} from "../../app/firstRun";
import { hasPriorSettings, migrateSettings } from "../../app/settingsStore";
import { makeMockAdapter } from "./testUtils";

// The two candidate initial routes, stubbed: this suite is about which one
// the navigator opens on, not what they render.
jest.mock("../screens/FeedScreen", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Text: T } = require("react-native");
  return { FeedScreen: () => <T>feed-screen</T> };
});
jest.mock("../screens/onboarding/OnboardingScreen", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Text: T } = require("react-native");
  return { OnboardingScreen: () => <T>onboarding-screen</T> };
});

// Native-only modules the shell imports but these tests never open.
jest.mock("../components/RedditLoginModal", () => ({
  RedditLoginModal: () => null,
}));
jest.mock("../../sources/reddit/RedditCookies", () => ({
  __esModule: true,
  default: {},
}));

// eslint-disable-next-line import/first
import { JanusRoot, prepareLaunch } from "../JanusApp";

const mockKeychain = new Map<string, string>();
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async (k: string) => mockKeychain.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => {
    mockKeychain.set(k, v);
  }),
  deleteItemAsync: jest.fn(async (k: string) => {
    mockKeychain.delete(k);
  }),
}));

function makeManager() {
  return new AccountManager({
    factories: {
      createReddit: () => makeMockAdapter("reddit"),
      createLemmy: (instance) =>
        ({ ...makeMockAdapter("lemmy"), instance }) as never,
    },
    defaultLemmyInstance: "hexbear.net",
  });
}

beforeEach(() => {
  mockKeychain.clear();
  __resetFirstRunForTests();
});

describe("prepareLaunch — evidence before migrations", () => {
  it("a fresh install is pending even though init() writes the accounts store", async () => {
    await prepareLaunch(makeManager());
    expect(getFirstRun().status).toBe("pending");
    expect(mockKeychain.has("janus.accounts.v1")).toBe(true);
    expect(shouldShowOnboarding()).toBe(true);
  });

  it("reads evidence before manager.init() runs", async () => {
    const order: string[] = [];
    const manager = {
      init: jest.fn(async () => {
        order.push(`init:${getFirstRun().status}`);
        // A migration writing its marker must not flip the decision.
        await migrateSettings();
      }),
    };
    await prepareLaunch(manager);
    expect(order).toEqual(["init:pending"]);
    expect(hasPriorSettings()).toBe(true);
    expect(getFirstRun().status).toBe("pending");
  });

  it("an existing install (MMKV settings) is legacy", async () => {
    await migrateSettings(); // a previous launch ran SettingsProvider
    await prepareLaunch(makeManager());
    expect(getFirstRun().status).toBe("legacy");
  });

  it("an upgrade from pre-MMKV settings (legacy Keychain key) is legacy", async () => {
    mockKeychain.set("janus.settings.v1", JSON.stringify({ hideNsfw: true }));
    await prepareLaunch(makeManager());
    expect(getFirstRun().status).toBe("legacy");
  });

  it("a reinstall that kept Keychain accounts is legacy", async () => {
    mockKeychain.set(
      "janus.accounts.v1",
      JSON.stringify([
        {
          ref: {
            id: "lemmy:lemmy.ml:user:alice",
            source: "lemmy",
            instance: "lemmy.ml",
            username: "alice",
            isGuest: false,
          },
          secret: { source: "lemmy", jwt: "x" },
        },
      ]),
    );
    await prepareLaunch(makeManager());
    expect(getFirstRun().status).toBe("legacy");
  });

  it("demo mode is done", async () => {
    await prepareLaunch(makeManager(), { demo: true });
    expect(getFirstRun().status).toBe("done");
  });

  it("never throws, even if init does", async () => {
    await expect(
      prepareLaunch({
        init: async () => {
          throw new Error("boom");
        },
      }),
    ).resolves.toBeUndefined();
  });
});

describe("JanusRoot initial route", () => {
  it("pending → Onboarding (the feed never mounts)", async () => {
    render(<JanusRoot manager={makeManager()} />);
    await waitFor(() =>
      expect(screen.getByText("onboarding-screen")).toBeTruthy(),
    );
    expect(screen.queryByText("feed-screen")).toBeNull();
  });

  it("legacy → Feed", async () => {
    await migrateSettings();
    render(<JanusRoot manager={makeManager()} />);
    await waitFor(() => expect(screen.getByText("feed-screen")).toBeTruthy());
    expect(screen.queryByText("onboarding-screen")).toBeNull();
  });

  it("a finished flow opens on the Feed next launch", async () => {
    await prepareLaunch(makeManager());
    completeFirstRun("done");
    __simulateColdLaunchForTests();
    render(<JanusRoot manager={makeManager()} />);
    await waitFor(() => expect(screen.getByText("feed-screen")).toBeTruthy());
  });
});
