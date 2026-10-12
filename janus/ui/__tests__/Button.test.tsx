import React from "react";
import { render, fireEvent, screen } from "@testing-library/react-native";
import { Button } from "../components/Button";
import { palettes } from "../theme";

describe("Button", () => {
  it("presses, and labels itself with its title", () => {
    const onPress = jest.fn();
    render(<Button title="Save" onPress={onPress} />);
    fireEvent.press(screen.getByRole("button", { name: "Save" }));
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("accepts an accessibilityLabel override", () => {
    render(
      <Button
        title="Try again"
        accessibilityLabel="Retry"
        onPress={() => {}}
      />,
    );
    expect(screen.getByLabelText("Retry")).toBeTruthy();
    expect(screen.getByText("Try again")).toBeTruthy();
  });

  it("primary uses accentActive fill with onAccent ink", () => {
    render(<Button title="Go" onPress={() => {}} />);
    const btn = screen.getByLabelText("Go");
    const flat = Object.assign({}, ...[btn.props.style].flat(3));
    const p = palettes.dark; // jest's color scheme defaults to non-light
    expect([palettes.dark.accentActive, palettes.light.accentActive]).toContain(
      flat.backgroundColor,
    );
    expect(flat.minHeight).toBeGreaterThanOrEqual(44);
    const label = screen.getByText("Go");
    const labelStyle = Object.assign({}, ...[label.props.style].flat(3));
    expect([p.onAccent, palettes.light.onAccent]).toContain(labelStyle.color);
  });

  it("does not fire while disabled or loading", () => {
    const onPress = jest.fn();
    const { rerender } = render(
      <Button title="Send" disabled onPress={onPress} />,
    );
    fireEvent.press(screen.getByLabelText("Send"));
    rerender(<Button title="Send" loading onPress={onPress} />);
    const btn = screen.getByLabelText("Send");
    expect(btn.props.accessibilityState).toMatchObject({
      busy: true,
      disabled: true,
    });
    fireEvent.press(btn);
    expect(onPress).not.toHaveBeenCalled();
  });

  it("destructive uses the danger colour for its label", () => {
    render(<Button title="Delete" variant="destructive" onPress={() => {}} />);
    const label = screen.getByText("Delete");
    const s = Object.assign({}, ...[label.props.style].flat(3));
    expect([palettes.dark.danger, palettes.light.danger]).toContain(s.color);
  });
});
