import React, { useState } from "react";
import { act, screen, fireEvent } from "@testing-library/react-native";
import { QuickSwitchSheet } from "../components/QuickSwitchSheet";
import { useAdapters } from "../AdapterContext";
import { renderWithAdapters, makeAdapters } from "./testUtils";
import { buildId, type SourceKind } from "../../core/ids";

const lemmyUser = {
  id: buildId({
    source: "lemmy",
    instance: "lemmy.world",
    kind: "user",
    nativeId: "alice",
  }),
  source: "lemmy" as const,
  instance: "lemmy.world",
  username: "alice",
  isGuest: false,
};

function Harness({
  onAddAccount,
  onOpenSettings,
}: {
  onAddAccount: (s: SourceKind) => void;
  onOpenSettings?: () => void;
}) {
  const [visible, setVisible] = useState(true);
  return (
    <QuickSwitchSheet
      visible={visible}
      onClose={() => setVisible(false)}
      onAddAccount={onAddAccount}
      onOpenSettings={onOpenSettings}
    />
  );
}

// AdapterProvider loads feed groups asynchronously after mount; let that
// settle inside act() so its state updates don't warn.
const settle = () => act(async () => {});

describe("QuickSwitchSheet", () => {
  it("is an account switcher only — no feed-scope control (D16)", async () => {
    renderWithAdapters(<Harness onAddAccount={jest.fn()} />, {
      adapters: makeAdapters({ lemmy: { account: lemmyUser } }),
    });
    await settle();
    expect(screen.getByText("Accounts")).toBeTruthy();
    expect(screen.getByLabelText("alice on lemmy.world")).toBeTruthy();
    expect(screen.getByText("Sign in to Reddit")).toBeTruthy();
    expect(screen.getByText("Default instance for posting")).toBeTruthy();
    expect(screen.queryByText("BROWSE")).toBeNull();
    expect(screen.queryByLabelText("Everything")).toBeNull();
  });

  it("Add account asks Reddit or Lemmy, then reports the choice (D27)", async () => {
    const onAddAccount = jest.fn();
    renderWithAdapters(<Harness onAddAccount={onAddAccount} />);
    await settle();
    fireEvent.press(screen.getByText("Add account"));
    // The chooser opens once the first sheet has slid away.
    fireEvent.press(screen.getByText("Reddit"));
    expect(onAddAccount).toHaveBeenCalledWith("reddit");
  });

  it("marks the focused Lemmy instance as the default for posting", async () => {
    let focused = "";
    function Probe() {
      focused = useAdapters().lemmyInstance;
      return null;
    }
    renderWithAdapters(
      <>
        <Probe />
        <Harness onAddAccount={jest.fn()} />
      </>,
      { adapters: makeAdapters({ lemmy: { account: lemmyUser } }) },
    );
    await settle();
    const row = screen.getByRole("radio", { name: "lemmy.world" });
    expect(row.props.accessibilityState).toEqual(
      expect.objectContaining({ checked: true }),
    );
    expect(focused).toBe("lemmy.world");
  });

  it("offers Settings when the caller passes onOpenSettings", async () => {
    const onOpenSettings = jest.fn();
    renderWithAdapters(
      <Harness onAddAccount={jest.fn()} onOpenSettings={onOpenSettings} />,
    );
    await settle();
    fireEvent.press(screen.getByText("Settings"));
    expect(onOpenSettings).toHaveBeenCalled();
  });
});
