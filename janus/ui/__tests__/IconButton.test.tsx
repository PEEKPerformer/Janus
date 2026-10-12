import React from "react";
import { render, fireEvent, screen } from "@testing-library/react-native";
import { IconButton, badgeText } from "../components/IconButton";
import { playHaptic } from "../haptics";

jest.mock("../haptics", () => ({
  ...jest.requireActual("../haptics"),
  playHaptic: jest.fn(),
}));

afterEach(() => jest.clearAllMocks());

describe("IconButton", () => {
  it("is a labelled 44pt button that fires onPress", () => {
    const onPress = jest.fn();
    render(<IconButton icon="search" label="Search" onPress={onPress} />);
    const btn = screen.getByRole("button", { name: "Search" });
    const flat = Object.assign({}, ...[btn.props.style].flat(3));
    expect(flat.minWidth).toBeGreaterThanOrEqual(44);
    expect(flat.minHeight).toBeGreaterThanOrEqual(44);
    fireEvent.press(btn);
    expect(onPress).toHaveBeenCalledTimes(1);
    // No haptic unless asked for.
    expect(playHaptic).not.toHaveBeenCalled();
  });

  it("plays the requested haptic", () => {
    render(
      <IconButton
        icon="star"
        label="Favorite"
        haptic="light"
        onPress={() => {}}
      />,
    );
    fireEvent.press(screen.getByLabelText("Favorite"));
    expect(playHaptic).toHaveBeenCalledWith("light");
  });

  it("exposes selected / disabled state", () => {
    const onPress = jest.fn();
    render(
      <IconButton
        icon="star"
        label="Pin"
        selected
        disabled
        onPress={onPress}
      />,
    );
    const btn = screen.getByLabelText("Pin");
    expect(btn.props.accessibilityState).toMatchObject({
      selected: true,
      disabled: true,
    });
    fireEvent.press(btn);
    expect(onPress).not.toHaveBeenCalled();
  });

  it("renders a capped count badge and reports it as a value", () => {
    render(
      <IconButton icon="mail" label="Inbox" badge={250} onPress={() => {}} />,
    );
    expect(screen.getByText("99+")).toBeTruthy();
    expect(screen.getByLabelText("Inbox").props.accessibilityValue).toEqual({
      text: "99+ new",
    });
  });

  it("badgeText", () => {
    expect(badgeText(undefined)).toBeNull();
    expect(badgeText(true)).toBeNull();
    expect(badgeText(0)).toBeNull();
    expect(badgeText(7)).toBe("7");
    expect(badgeText(100)).toBe("99+");
  });
});
