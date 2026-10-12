import React from "react";
import { Text } from "react-native";
import { render, fireEvent, screen } from "@testing-library/react-native";
import { Sheet } from "../components/Sheet";

describe("Sheet", () => {
  it("renders children + title while visible; scrim tap requests close", () => {
    const onClose = jest.fn();
    render(
      <Sheet visible title="Sort by" onClose={onClose} testID="sheet">
        <Text>Body</Text>
      </Sheet>,
    );
    expect(screen.getByText("Body")).toBeTruthy();
    expect(screen.getByText("Sort by")).toBeTruthy();
    fireEvent.press(
      screen.getByTestId("sheet-scrim", { includeHiddenElements: true }),
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("the grip is VoiceOver's in-sheet dismiss button", () => {
    const onClose = jest.fn();
    render(
      <Sheet visible onClose={onClose} dismissLabel="Close sort menu">
        <Text>Body</Text>
      </Sheet>,
    );
    fireEvent(
      screen.getByRole("button", { name: "Close sort menu" }),
      "accessibilityTap",
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("is a VoiceOver modal whose escape gesture closes it", () => {
    const onClose = jest.fn();
    render(
      <Sheet visible onClose={onClose} testID="sheet">
        <Text>Body</Text>
      </Sheet>,
    );
    const sheet = screen.getByTestId("sheet");
    expect(sheet.props.accessibilityViewIsModal).toBe(true);
    fireEvent(sheet, "accessibilityEscape");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("fires onDismissed only after it has been closed (post-animation), then unmounts", () => {
    const onDismissed = jest.fn();
    const { rerender } = render(
      <Sheet visible onClose={() => {}} onDismissed={onDismissed}>
        <Text>Body</Text>
      </Sheet>,
    );
    expect(onDismissed).not.toHaveBeenCalled();
    rerender(
      <Sheet visible={false} onClose={() => {}} onDismissed={onDismissed}>
        <Text>Body</Text>
      </Sheet>,
    );
    expect(onDismissed).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Body")).toBeNull();
  });

  it("fires onDismissed only once the Modal has unmounted (not in the same commit)", () => {
    // iOS can silently refuse a Modal presented in the same commit as another
    // one's dismissal (QuickSwitch → "Add account" chooser).
    let bodyAtDismiss: unknown = "not called";
    const onDismissed = jest.fn(() => {
      bodyAtDismiss = screen.queryByText("Body");
    });
    const { rerender } = render(
      <Sheet visible onClose={() => {}} onDismissed={onDismissed}>
        <Text>Body</Text>
      </Sheet>,
    );
    rerender(
      <Sheet visible={false} onClose={() => {}} onDismissed={onDismissed}>
        <Text>Body</Text>
      </Sheet>,
    );
    expect(onDismissed).toHaveBeenCalledTimes(1);
    expect(bodyAtDismiss).toBeNull();
  });

  it("renders nothing when never opened", () => {
    const onDismissed = jest.fn();
    render(
      <Sheet visible={false} onClose={() => {}} onDismissed={onDismissed}>
        <Text>Body</Text>
      </Sheet>,
    );
    expect(screen.queryByText("Body")).toBeNull();
    expect(onDismissed).not.toHaveBeenCalled();
  });

  it("only keyboardAware sheets get the keyboard spacer", () => {
    const { rerender } = render(
      <Sheet visible onClose={() => {}}>
        <Text>Body</Text>
      </Sheet>,
    );
    expect(
      screen.queryByTestId("sheet-keyboard-spacer", {
        includeHiddenElements: true,
      }),
    ).toBeNull();
    rerender(
      <Sheet visible keyboardAware onClose={() => {}}>
        <Text>Body</Text>
      </Sheet>,
    );
    expect(
      screen.getByTestId("sheet-keyboard-spacer", {
        includeHiddenElements: true,
      }),
    ).toBeTruthy();
  });
});
