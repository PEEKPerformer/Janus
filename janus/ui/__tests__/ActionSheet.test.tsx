import React, { useState } from "react";
import { Pressable, Text } from "react-native";
import { render, fireEvent, screen } from "@testing-library/react-native";
import { ActionSheet, type ActionItem } from "../components/ActionSheet";
import { playHaptic } from "../haptics";

jest.mock("../haptics", () => ({
  ...jest.requireActual("../haptics"),
  playHaptic: jest.fn(),
}));

afterEach(() => jest.clearAllMocks());

describe("ActionSheet", () => {
  it("runs the item's action only after the sheet has closed (X12)", () => {
    const log: string[] = [];
    const share = jest.fn(() => log.push("share"));
    function Host() {
      const [open, setOpen] = useState(true);
      return (
        <ActionSheet
          visible={open}
          title="Post title"
          items={
            open
              ? [{ label: "Share", icon: "share-outline", onPress: share }]
              : []
          }
          onClose={() => {
            log.push("close");
            setOpen(false);
          }}
        />
      );
    }
    render(<Host />);
    expect(screen.getByText("Post title")).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Share" }));
    expect(share).toHaveBeenCalledTimes(1);
    expect(log).toEqual(["close", "share"]);
    expect(playHaptic).toHaveBeenCalledWith("selection");
    // Unmounted after the slide-out.
    expect(screen.queryByText("Share")).toBeNull();
  });

  it("doesn't run the action while the caller keeps it visible", () => {
    const act = jest.fn();
    const onClose = jest.fn();
    render(
      <ActionSheet
        visible
        items={[{ label: "Hide", icon: "eye-off-outline", onPress: act }]}
        onClose={onClose}
      />,
    );
    fireEvent.press(screen.getByLabelText("Hide"));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(act).not.toHaveBeenCalled();
  });

  it("role checkbox/radio report checked; the check sits only on checkable rows (A24)", () => {
    const items: ActionItem[] = [
      {
        label: "Cards",
        icon: "reorder-two-outline",
        onPress: () => {},
        selected: true,
        hint: "Feed layout",
      },
      {
        label: "Hide read posts",
        icon: "checkmark-done-outline",
        onPress: () => {},
        selected: false,
        role: "checkbox",
      },
      { label: "Settings", icon: "settings-outline", onPress: () => {} },
    ];
    render(<ActionSheet visible items={items} onClose={() => {}} />);
    const cards = screen.getByLabelText("Cards");
    expect(cards.props.accessibilityRole).toBe("button");
    expect(cards.props.accessibilityState).toMatchObject({ selected: true });
    expect(cards.props.accessibilityHint).toBe("Feed layout");
    const hide = screen.getByLabelText("Hide read posts");
    expect(hide.props.accessibilityRole).toBe("checkbox");
    expect(hide.props.accessibilityState).toMatchObject({ checked: false });
    // A plain action row gets no (empty) check column.
    const settings = screen.getByLabelText("Settings");
    expect(settings.props.accessibilityState?.checked).toBeUndefined();
  });

  it("selected items show checked state; destructive items render", () => {
    const items: ActionItem[] = [
      {
        label: "Hot",
        icon: "flame-outline",
        onPress: () => {},
        selected: true,
        testID: "sort-option-hot",
      },
      {
        label: "New",
        icon: "time-outline",
        onPress: () => {},
        selected: false,
      },
      {
        label: "Report",
        icon: "flag-outline",
        onPress: () => {},
        destructive: true,
      },
    ];
    render(<ActionSheet visible items={items} onClose={() => {}} />);
    expect(screen.getByLabelText("Hot").props.accessibilityState).toMatchObject(
      {
        selected: true,
      },
    );
    expect(screen.getByLabelText("New").props.accessibilityState).toMatchObject(
      {
        selected: false,
      },
    );
    expect(screen.getByLabelText("Report")).toBeTruthy();
    // An item's testID lands on its row (UI automation targets).
    expect(screen.getByTestId("sort-option-hot")).toBe(
      screen.getByLabelText("Hot"),
    );
  });

  it("keeps its legacy 'Dismiss menu' label (grip) and scrim-tap close", () => {
    const onClose = jest.fn();
    render(<ActionSheet visible items={[]} onClose={onClose} />);
    fireEvent(screen.getByLabelText("Dismiss menu"), "accessibilityTap");
    fireEvent.press(
      screen.getByTestId("sheet-scrim", { includeHiddenElements: true }),
    );
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("an item may open a second sheet from its action", () => {
    function Host() {
      const [first, setFirst] = useState(true);
      const [second, setSecond] = useState(false);
      return (
        <>
          <ActionSheet
            visible={first}
            items={[
              {
                label: "Add to multi",
                icon: "add",
                onPress: () => setSecond(true),
              },
            ]}
            onClose={() => setFirst(false)}
          />
          <ActionSheet
            visible={second}
            title="Choose a multireddit"
            items={[
              { label: "pics-ish", icon: "albums-outline", onPress: () => {} },
            ]}
            onClose={() => setSecond(false)}
          />
          <Pressable accessibilityLabel="noop">
            <Text>x</Text>
          </Pressable>
        </>
      );
    }
    render(<Host />);
    fireEvent.press(screen.getByLabelText("Add to multi"));
    expect(screen.getByText("Choose a multireddit")).toBeTruthy();
    expect(screen.queryByLabelText("Add to multi")).toBeNull();
  });
});
