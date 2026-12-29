import React, { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";

import { AdapterProvider, useAdapters } from "../AdapterContext";
import { ToastProvider } from "../components/Toast";
import { SettingsProvider } from "../SettingsContext";
import { QuickSwitchSheet } from "../components/QuickSwitchSheet";
import { AccountsPage } from "../screens/settings/AccountsPage";
import { AccountManager } from "../../app/AccountManager";
import { DEFAULT_SETTINGS } from "../../app/settingsStore";
import { lid } from "../../sources/lemmy/mappers";
import { makeAdapters, mockNavigation } from "./testUtils";

/** A Lemmy account whose session ended: named, not just "Guest". */
async function renderWithLapsed(
  ui: React.ReactElement,
  adapters: Parameters<typeof AccountManager.fromAdapters>[0] = makeAdapters(),
) {
  const manager = AccountManager.fromAdapters(adapters);
  let gone = false;
  jest.spyOn(manager, "lapsedLemmy").mockImplementation((instance) =>
    gone
      ? undefined
      : {
          id: lid(instance, "user", 42),
          source: "lemmy",
          instance,
          username: "alice",
          isGuest: false,
        },
  );
  const forget = jest
    .spyOn(manager, "forgetLapsedLemmy")
    .mockImplementation(async () => {
      gone = true;
    });
  render(
    <AdapterProvider manager={manager}>
      <SettingsProvider initial={DEFAULT_SETTINGS}>
        <ToastProvider>{ui}</ToastProvider>
      </SettingsProvider>
    </AdapterProvider>,
  );
  await act(async () => {});
  return { forget };
}

it("Accounts & Instances names it, and can forget it", async () => {
  const { forget } = await renderWithLapsed(
    <AccountsPage navigation={mockNavigation as never} />,
  );
  expect(screen.getByText("Session expired — sign in again")).toBeTruthy();
  fireEvent.press(screen.getByLabelText("lemmy.world, alice, session expired"));
  expect(screen.getByLabelText("Sign in")).toBeTruthy();
  await act(async () => {
    fireEvent.press(screen.getByLabelText("Forget alice"));
  });
  expect(forget).toHaveBeenCalledWith("lemmy.world");
  expect(screen.getByLabelText("lemmy.world, guest")).toBeTruthy();
});

it("the account switcher offers to sign in to it again, and changes nothing else", async () => {
  const onAddAccount = jest.fn();
  const seen = new Set<string>();
  function Harness() {
    const [visible, setVisible] = useState(true);
    const { lemmyInstance, accountVersion } = useAdapters();
    seen.add(`${lemmyInstance} ${accountVersion}`);
    return (
      <QuickSwitchSheet
        visible={visible}
        onClose={() => setVisible(false)}
        onAddAccount={onAddAccount}
      />
    );
  }
  const { reddit, lemmy } = makeAdapters();
  await renderWithLapsed(<Harness />, {
    reddit,
    lemmy: [lemmy, { ...lemmy, instance: "hexbear.net" }],
  });
  expect(screen.queryByText(/No Lemmy account yet/)).toBeNull();
  await act(async () => {
    fireEvent.press(
      screen.getByLabelText("alice on hexbear.net, session expired"),
    );
  });
  // The server goes along with the request. The posting default stays, and
  // the feeds aren't reloaded, in case you close the login again.
  expect(onAddAccount).toHaveBeenCalledWith("lemmy", "hexbear.net");
  expect([...seen]).toEqual(["lemmy.world 0"]);
});
