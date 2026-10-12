import React from "react";
import { render, fireEvent, screen } from "@testing-library/react-native";
import { Chip } from "../components/Chip";
import { playHaptic } from "../haptics";

jest.mock("../haptics", () => ({
  ...jest.requireActual("../haptics"),
  playHaptic: jest.fn(),
}));

afterEach(() => jest.clearAllMocks());

describe("Chip", () => {
  it("fires onPress with a selection tick and exposes selected state", () => {
    const onPress = jest.fn();
    render(<Chip label="Top" selected onPress={onPress} />);
    const chip = screen.getByRole("button", { name: "Top" });
    expect(chip.props.accessibilityState).toMatchObject({ selected: true });
    fireEvent.press(chip);
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(playHaptic).toHaveBeenCalledWith("selection");
  });

  it("reports busy while loading (A31)", () => {
    render(<Chip label="Join" loading onPress={() => {}} />);
    expect(
      screen.getByRole("button", { name: "Join" }).props.accessibilityState,
    ).toMatchObject({ busy: true });
  });

  it("radio role reports checked instead of selected", () => {
    render(<Chip label="Week" role="radio" selected onPress={() => {}} />);
    const chip = screen.getByRole("radio", { name: "Week" });
    expect(chip.props.accessibilityState).toMatchObject({ checked: true });
  });

  it("pads its 32pt pill to a 44pt target with hitSlop", () => {
    render(<Chip label="Hot" onPress={() => {}} />);
    const chip = screen.getByLabelText("Hot");
    const flat = Object.assign({}, ...[chip.props.style].flat(3));
    expect(
      flat.minHeight + chip.props.hitSlop.top + chip.props.hitSlop.bottom,
    ).toBeGreaterThanOrEqual(44);
  });

  it("includes the count in its label", () => {
    render(<Chip label="lemmy.world" count={12} onPress={() => {}} />);
    expect(screen.getByLabelText("lemmy.world, 12")).toBeTruthy();
    expect(screen.getByText("12")).toBeTruthy();
  });

  it("can opt out of the haptic", () => {
    render(<Chip label="New" haptic={false} onPress={() => {}} />);
    fireEvent.press(screen.getByLabelText("New"));
    expect(playHaptic).not.toHaveBeenCalled();
  });
});
