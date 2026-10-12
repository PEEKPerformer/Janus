import React from "react";
import { render, fireEvent, screen } from "@testing-library/react-native";
import { Banner } from "../components/Banner";

describe("Banner", () => {
  it("exposes text, primary, secondary and dismiss as separate elements", () => {
    const primary = jest.fn();
    const secondary = jest.fn();
    const dismiss = jest.fn();
    render(
      <Banner
        tone="success"
        title="You're approved"
        message="r/foo accepted your request."
        primaryAction={{ label: "Open", onPress: primary }}
        secondaryAction={{ label: "Not now", onPress: secondary }}
        onDismiss={dismiss}
      />,
    );
    expect(
      screen.getByLabelText("You're approved. r/foo accepted your request."),
    ).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Open" }));
    fireEvent.press(screen.getByRole("button", { name: "Not now" }));
    fireEvent.press(
      screen.getByRole("button", { name: "Dismiss You're approved" }),
    );
    expect(primary).toHaveBeenCalledTimes(1);
    expect(secondary).toHaveBeenCalledTimes(1);
    expect(dismiss).toHaveBeenCalledTimes(1);
  });

  it("dismiss doesn't trigger the banner's own onPress", () => {
    const onPress = jest.fn();
    const dismiss = jest.fn();
    render(
      <Banner
        message="Offline — reading from your pack"
        compact
        onPress={onPress}
        onDismiss={dismiss}
        dismissLabel="Hide offline notice"
      />,
    );
    fireEvent.press(screen.getByLabelText("Hide offline notice"));
    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(onPress).not.toHaveBeenCalled();
    fireEvent.press(
      screen.getByRole("button", { name: "Offline — reading from your pack" }),
    );
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});
