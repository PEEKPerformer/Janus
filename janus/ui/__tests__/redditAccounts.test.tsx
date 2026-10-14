/**
 * Several Reddit accounts in the UI: the account switcher, Settings → Accounts
 * and the composer's "Posting as". Runs on demo mode's own wiring (fixture
 * adapters, the seeded accounts and the demo jar — the same setup the
 * simulator build uses), through a real AccountManager.
 */
import React, { useState } from "react";
import { Alert } from "react-native";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";

import { AccountManager } from "../../app/AccountManager";
import { AdapterProvider, useAdapters } from "../AdapterContext";
import { QuickSwitchSheet } from "../components/QuickSwitchSheet";
import { ToastProvider } from "../components/Toast";
import { AccountsPage } from "../screens/settings/AccountsPage";
import { ComposeScreen } from "../screens/ComposeScreen";
import { SettingsProvider } from "../SettingsContext";
import { DEFAULT_SETTINGS } from "../../app/settingsStore";
import {
  createDemoLemmyAdapter,
  createDemoRedditAdapter,
  demoRedditAccounts,
  demoRedditJar,
  DEMO_LEMMY_INSTANCE,
} from "../../sources/demo";
import { buildId } from "../../core/ids";
import type { Community } from "../../core/model";
import { mockNavigation, mockRoute } from "./testUtils";

async function demoManager() {
  const manager = new AccountManager({
    factories: {
      createReddit: () => createDemoRedditAdapter(),
      createLemmy: (i) => createDemoLemmyAdapter(i),
    },
    defaultLemmyInstance: DEMO_LEMMY_INSTANCE,
    ephemeral: true,
    redditJar: demoRedditJar,
    seedRedditAccounts: demoRedditAccounts(),
  });
  await manager.init();
  return manager;
}

let requested: string | null = null;
function LoginProbe() {
  requested = useAdapters().loginSource;
  return null;
}

async function renderIn(ui: React.ReactElement, manager: AccountManager) {
  const r = render(
    <AdapterProvider manager={manager} initialSource="reddit">
      <SettingsProvider initial={DEFAULT_SETTINGS}>
        <ToastProvider>
          <LoginProbe />
          {ui}
        </ToastProvider>
      </SettingsProvider>
    </AdapterProvider>,
  );
  await act(async () => {});
  return r;
}

function Switcher({
  onAddAccount = () => {},
}: {
  onAddAccount?: (s: "reddit" | "lemmy") => void;
}) {
  const [visible, setVisible] = useState(true);
  return (
    <QuickSwitchSheet
      visible={visible}
      onClose={() => setVisible(false)}
      onAddAccount={onAddAccount}
    />
  );
}

const checked = (testID: string) =>
  screen.getByTestId(testID).props.accessibilityState?.checked;

let alertSpy: jest.SpyInstance;
beforeEach(() => {
  requested = null;
  alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
});
afterEach(() => alertSpy.mockRestore());

describe("account switcher (QuickSwitchSheet)", () => {
  it("lists every Reddit account with the active one checked, plus Lemmy accounts", async () => {
    const manager = await demoManager();
    await renderIn(<Switcher />, manager);
    expect(screen.getByText("u/demo_reader")).toBeTruthy();
    expect(screen.getByText("u/night_owl_dev")).toBeTruthy();
    expect(screen.getByText("u/old_throwaway")).toBeTruthy();
    expect(checked("reddit-account-demo_reader")).toBe(true);
    expect(checked("reddit-account-night_owl_dev")).toBe(false);
    expect(
      screen.getByLabelText(`demo_reader on ${DEMO_LEMMY_INSTANCE}`),
    ).toBeTruthy();
    expect(screen.getByText(/one Reddit account at a time/)).toBeTruthy();
  });

  it("tapping another account switches the whole app and says so", async () => {
    const manager = await demoManager();
    const spy = jest.spyOn(manager, "switchReddit");
    await renderIn(<Switcher />, manager);
    fireEvent.press(screen.getByTestId("reddit-account-night_owl_dev"));
    // The switch runs once the sheet has slid away.
    await waitFor(() => expect(spy).toHaveBeenCalledWith("night_owl_dev"));
    expect(
      await screen.findByText("Now browsing as u/night_owl_dev"),
    ).toBeTruthy();
    expect(manager.reddit().account.username).toBe("night_owl_dev");
    expect(manager.accounts().map((a) => a.username)).toContain(
      "night_owl_dev",
    );
  });

  it("an expired session falls back, says why, and offers to sign in again", async () => {
    const manager = await demoManager();
    await renderIn(<Switcher />, manager);
    fireEvent.press(screen.getByTestId("reddit-account-old_throwaway"));
    expect(
      await screen.findByText(
        /old_throwaway.s session expired\. Still browsing as u\/demo_reader\./,
      ),
    ).toBeTruthy();
    expect(manager.reddit().account.username).toBe("demo_reader");
    expect(
      manager.redditAccounts().find((r) => r.username === "old_throwaway")
        ?.needsSignIn,
    ).toBe(true);
    fireEvent.press(screen.getByText("Sign in"));
    expect(requested).toBe("reddit");
  });

  it("'Add account' → Reddit says it adds another account", async () => {
    const onAddAccount = jest.fn();
    const manager = await demoManager();
    await renderIn(<Switcher onAddAccount={onAddAccount} />, manager);
    fireEvent.press(screen.getByText("Add account"));
    expect(
      screen.getByText("Add another account — switch between them any time"),
    ).toBeTruthy();
    fireEvent.press(screen.getByText("Reddit"));
    expect(onAddAccount).toHaveBeenCalledWith("reddit");
  });
});

describe("Settings → Accounts & Instances", () => {
  it("manages every Reddit account: switch, remove, add", async () => {
    const manager = await demoManager();
    await renderIn(
      <AccountsPage navigation={mockNavigation as any} />,
      manager,
    );
    expect(screen.getByLabelText("Reddit, u/demo_reader, active")).toBeTruthy();
    expect(screen.getByText(/one account at a time/)).toBeTruthy();

    fireEvent.press(screen.getByTestId("account-reddit-night_owl_dev"));
    fireEvent.press(screen.getByLabelText("Switch to u/night_owl_dev"));
    expect(
      await screen.findByText("Now browsing as u/night_owl_dev"),
    ).toBeTruthy();

    fireEvent.press(screen.getByTestId("account-reddit-demo_reader"));
    fireEvent.press(screen.getByLabelText("Remove from this device"));
    expect(alertSpy).toHaveBeenLastCalledWith(
      "Remove u/demo_reader?",
      expect.stringContaining("forgets u/demo_reader's session"),
      expect.any(Array),
    );
    const remove = alertSpy.mock.calls
      .at(-1)[2]
      .find((b: { text: string }) => b.text === "Remove");
    await act(async () => remove.onPress());
    await waitFor(() =>
      expect(manager.redditAccounts().map((r) => r.username)).toEqual([
        "night_owl_dev",
        "old_throwaway",
      ]),
    );

    fireEvent.press(screen.getByLabelText("Add another Reddit account"));
    expect(requested).toBe("reddit");
  });
});

describe("composer: Posting as (Reddit)", () => {
  const pics = {
    id: buildId({
      source: "reddit",
      instance: "www.reddit.com",
      kind: "community",
      nativeId: "pics",
    }),
    dedupKey: "reddit:pics",
    source: "reddit",
    instance: "www.reddit.com",
    name: "pics",
    title: "pics",
    handle: "r/pics",
    ext: { source: "reddit" },
  } as unknown as Community;

  it("offers the other Reddit accounts as an explicit, confirmed app-wide switch", async () => {
    const manager = await demoManager();
    await renderIn(
      <ComposeScreen
        navigation={mockNavigation as any}
        route={mockRoute({ presetCommunity: pics }) as any}
      />,
      manager,
    );
    const row = await screen.findByTestId("posting-as");
    expect(screen.getByLabelText("Posting as u/demo_reader")).toBeTruthy();
    fireEvent.press(row);
    // Each other (not needs-sign-in) Reddit account is a confirmed switch.
    fireEvent.press(screen.getByText("Switch to u/night_owl_dev…"));
    expect(alertSpy).toHaveBeenLastCalledWith(
      "Post as u/night_owl_dev?",
      expect.stringContaining("everywhere"),
      expect.any(Array),
    );
    const go = alertSpy.mock.calls
      .at(-1)[2]
      .find((b: { text: string }) => b.text === "Switch");
    await act(async () => go.onPress());
    await waitFor(() =>
      expect(screen.getByLabelText("Posting as u/night_owl_dev")).toBeTruthy(),
    );
  });
});
