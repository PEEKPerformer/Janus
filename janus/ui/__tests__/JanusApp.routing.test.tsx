import React from "react";
import { Appearance, StyleSheet } from "react-native";
import { render, screen, waitFor } from "@testing-library/react-native";

import { AccountManager } from "../../app/AccountManager";
import type { AccountRef } from "../../core/adapter";
import {
  __resetFirstRunForTests,
  __simulateColdLaunchForTests,
  completeFirstRun,
  getFirstRun,
  shouldShowOnboarding,
} from "../../app/firstRun";
import {
  hasPriorSettings,
  migrateSettings,
  updateSettings,
} from "../../app/settingsStore";
import { __resetAppearance } from "../systemScheme";
import { makeMockAdapter } from "./testUtils";
import { COMMENTS_CACHE } from "../../app/contentCaches";
import { markHintSeen } from "../../app/hints";

// The two candidate initial routes, stubbed: this suite is about which one
// the navigator opens on, not what they render.
jest.mock("../screens/FeedScreen", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Text: T } = require("react-native");
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { useAdapters } = require("../AdapterContext");
  const FeedScreen = () => {
    const { accounts, accountVersion } = useAdapters();
    return (
      <>
        <T>feed-screen</T>
        <T>{`${accounts[0]?.displayName}, version ${accountVersion}`}</T>
      </>
    );
  };
  return { FeedScreen };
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

const mockHideSplash = jest.fn(async () => {});
jest.mock("expo-splash-screen", () => ({
  preventAutoHideAsync: async () => true,
  hideAsync: () => mockHideSplash(),
}));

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
  __resetAppearance();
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

  // A 0.5.x guest never changed a setting, so there's no settings blob —
  // only the traces browsing left behind.
  it("a 0.5.x guest who opened a thread (comments cache) is legacy", async () => {
    COMMENTS_CACHE.write("lemmy:lemmy:1:Hot", { items: [] }, Date.now());
    await prepareLaunch(makeManager());
    expect(getFirstRun().status).toBe("legacy");
  });

  it("a 0.5.x guest with only Keychain history (seen posts) is legacy", async () => {
    mockKeychain.set("janus.seenPosts.v1", JSON.stringify(["reddit:t3_a"]));
    await prepareLaunch(makeManager());
    expect(getFirstRun().status).toBe("legacy");
  });

  it("a 0.5.x guest who dismissed a hint is legacy", async () => {
    markHintSeen("feed.longPress");
    await prepareLaunch(makeManager());
    expect(getFirstRun().status).toBe("legacy");
  });

  it("a fresh install stays pending through a full launch, and the traces the session writes don't flip it", async () => {
    render(<JanusRoot manager={makeManager()} />);
    await waitFor(() =>
      expect(screen.getByText("onboarding-screen")).toBeTruthy(),
    );
    // This session browses (writes caches/history), then relaunches.
    COMMENTS_CACHE.write("lemmy:lemmy:1:Hot", { items: [] }, Date.now());
    mockKeychain.set("janus.seenPosts.v1", "[]");
    __simulateColdLaunchForTests();
    await prepareLaunch(makeManager());
    expect(getFirstRun().status).toBe("pending");
  });

  it("demo mode is done even with usage traces", async () => {
    markHintSeen("feed.longPress");
    await prepareLaunch(makeManager(), { demo: true });
    expect(getFirstRun().status).toBe("done");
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

describe("JanusRoot while accounts load", () => {
  it("waits in the user's own theme, not iOS's", async () => {
    await migrateSettings();
    // A light phone (jest's default), Janus set to true black.
    await updateSettings({ appearance: "dark", oledBlack: true });
    const manager = {
      init: () => new Promise<void>(() => {}),
    } as never as AccountManager;
    render(<JanusRoot manager={manager} />);
    const waiting = screen.getByTestId("janus-loading");
    expect(StyleSheet.flatten(waiting.props.style).backgroundColor).toBe(
      "#000000",
    );
  });

  it("takes the splash down once the first screen is up, not before", async () => {
    mockHideSplash.mockClear();
    await migrateSettings();
    render(<JanusRoot manager={makeManager()} />);
    expect(mockHideSplash).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByText("feed-screen")).toBeTruthy());
    await waitFor(() => expect(mockHideSplash).toHaveBeenCalled());
  });

  it("forces the window's scheme so the keyboard and alerts follow", async () => {
    const set = jest.spyOn(Appearance, "setColorScheme").mockReturnValue();
    await migrateSettings();
    await updateSettings({ appearance: "dark" });
    render(<JanusRoot manager={makeManager()} />);
    await waitFor(() => expect(set).toHaveBeenCalledWith("dark"));
    set.mockRestore();
  });
});

describe("JanusRoot asking about the sessions it launched with", () => {
  const ref = {
    id: "lemmy:hexbear.net:user:1",
    source: "lemmy",
    instance: "hexbear.net",
    username: "alice",
    displayName: "Alice",
    isGuest: false,
  };
  /** Launch as Alice, the server then giving `answer`. */
  const launch = async (answer: object) => {
    await migrateSettings();
    mockKeychain.set(
      "janus.accounts.v1",
      JSON.stringify([{ ref, secret: { source: "lemmy", jwt: "x" } }]),
    );
    const adapter = {
      ...makeMockAdapter("lemmy"),
      instance: "hexbear.net",
      restoreOffline(_: unknown, account: AccountRef) {
        return (adapter.account = account);
      },
      async restore() {
        return (adapter.account = { ...ref, ...answer } as AccountRef);
      },
    };
    const manager = new AccountManager({
      factories: {
        createReddit: () => makeMockAdapter("reddit"),
        createLemmy: () => adapter,
      },
      defaultLemmyInstance: "hexbear.net",
    });
    render(<JanusRoot manager={manager} />);
  };

  it("a new name is shown without a reload of the feed", async () => {
    await launch({ displayName: "Alice B." });
    expect(await screen.findByText("Alice B., version 0")).toBeTruthy();
  });

  it("somebody signed out reloads it", async () => {
    await launch({ id: "lemmy:hexbear.net:user:__guest__", isGuest: true });
    expect(await screen.findByText("undefined, version 1")).toBeTruthy();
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
