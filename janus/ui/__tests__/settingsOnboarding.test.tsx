import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";

import { AdapterProvider } from "../AdapterContext";
import { ToastProvider } from "../components/Toast";
import { SettingsProvider, useSettings } from "../SettingsContext";
import { AccountManager } from "../../app/AccountManager";
import { DEFAULT_SETTINGS, type JanusSettings } from "../../app/settingsStore";
import {
  __resetFirstRunForTests,
  completeFirstRun,
  getFirstRun,
  initFirstRun,
} from "../../app/firstRun";
import { searchSettings } from "../settingsIndex";
import { makeMockAdapter, mockNavigation } from "./testUtils";
import { PrivacyPage } from "../screens/settings/PrivacyPage";
import { FeedPage } from "../screens/settings/FeedPage";
import { AccountsPage } from "../screens/settings/AccountsPage";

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

const nav = mockNavigation as never;
let current: JanusSettings = DEFAULT_SETTINGS;
function Spy() {
  current = useSettings().settings;
  return null;
}

async function renderPage(ui: React.ReactElement, manager?: AccountManager) {
  const m =
    manager ??
    AccountManager.fromAdapters({
      reddit: makeMockAdapter("reddit"),
      lemmy: makeMockAdapter("lemmy"),
    });
  render(
    <AdapterProvider manager={m}>
      <SettingsProvider initial={{ ...DEFAULT_SETTINGS }}>
        <ToastProvider>
          <Spy />
          {ui}
        </ToastProvider>
      </SettingsProvider>
    </AdapterProvider>,
  );
  await act(async () => {});
}

beforeEach(() => {
  mockKeychain.clear();
  mockNavigation.navigate.mockClear();
  __resetFirstRunForTests();
});

it("Privacy → Show welcome again resets first-run and opens Onboarding", async () => {
  initFirstRun({
    priorSettings: true,
    legacyKeychainSettings: false,
    storedAccounts: 0,
  });
  completeFirstRun("done");
  await renderPage(<PrivacyPage navigation={nav} />);
  fireEvent.press(screen.getByTestId("show-welcome-again"));
  expect(getFirstRun()).toMatchObject({ status: "pending", reentry: true });
  expect(mockNavigation.navigate).toHaveBeenCalledWith("Onboarding");
});

it("Feed → Start with writes defaultScope", async () => {
  await renderPage(<FeedPage navigation={nav} />);
  expect(current.defaultScope).toBe("all");
  fireEvent.press(screen.getByLabelText("Start with: Lemmy"));
  expect(current.defaultScope).toBe("lemmy");
});

it("Accounts: the home row says so; another instance can become home", async () => {
  const lemmy = (instance: string) =>
    ({ ...makeMockAdapter("lemmy"), instance }) as never;
  const manager = new AccountManager({
    factories: {
      createReddit: () => makeMockAdapter("reddit"),
      createLemmy: lemmy,
    },
    defaultLemmyInstance: "hexbear.net",
  });
  await manager.init();
  await manager.addBrowseInstance("lemmy.world");
  await renderPage(<AccountsPage navigation={nav} />, manager);
  expect(screen.getByText("Home instance")).toBeTruthy();
  fireEvent.press(screen.getByLabelText("lemmy.world, guest"));
  await act(async () => {
    fireEvent.press(screen.getByLabelText("Make home instance"));
  });
  await act(async () => {});
  expect(manager.defaultLemmy).toBe("lemmy.world");
  // The old home stays browsable.
  expect(
    manager
      .lemmyAdapters()
      .map((a) => a.instance)
      .sort(),
  ).toEqual(["hexbear.net", "lemmy.world"]);
});

it("Settings search finds the new rows", () => {
  expect(searchSettings("welcome")[0].id).toBe("privacy.showWelcome");
  expect(searchSettings("onboarding").map((e) => e.id)).toContain(
    "privacy.showWelcome",
  );
  expect(searchSettings("start with")[0].id).toBe("feed.defaultScope");
  expect(searchSettings("home instance")[0].id).toBe("accounts.homeInstance");
});
