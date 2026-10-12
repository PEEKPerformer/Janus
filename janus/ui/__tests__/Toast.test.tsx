import React from "react";
import { Text } from "react-native";
import { act, render, fireEvent, screen } from "@testing-library/react-native";
import { ToastProvider, showToast, hideToast } from "../components/Toast";
import { playHaptic } from "../haptics";

jest.mock("../haptics", () => ({
  ...jest.requireActual("../haptics"),
  playHaptic: jest.fn(),
}));

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  jest.useRealTimers();
  jest.clearAllMocks();
});

describe("Toast", () => {
  it("is a silent no-op without a provider", () => {
    expect(() => showToast({ message: "Hello" })).not.toThrow();
  });

  it("shows a message, plays its haptic, and auto-hides", () => {
    render(
      <ToastProvider>
        <Text>App</Text>
      </ToastProvider>,
    );
    expect(screen.getByText("App")).toBeTruthy();
    act(() =>
      showToast({
        message: "Link copied",
        haptic: "success",
        durationMs: 1000,
      }),
    );
    expect(screen.getByText("Link copied")).toBeTruthy();
    expect(playHaptic).toHaveBeenCalledWith("success");
    act(() => jest.advanceTimersByTime(1001));
    expect(screen.queryByText("Link copied")).toBeNull();
  });

  it("runs the action and hides", () => {
    const undo = jest.fn();
    render(<ToastProvider>{null}</ToastProvider>);
    act(() =>
      showToast({
        message: "Muted r/foo",
        action: { label: "Undo", onPress: undo },
      }),
    );
    fireEvent.press(screen.getByRole("button", { name: "Undo" }));
    expect(undo).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Muted r/foo")).toBeNull();
  });

  it("a new toast replaces the current one; hideToast dismisses early", () => {
    render(<ToastProvider>{null}</ToastProvider>);
    act(() => showToast({ message: "One" }));
    act(() => showToast({ message: "Two" }));
    expect(screen.queryByText("One")).toBeNull();
    expect(screen.getByText("Two")).toBeTruthy();
    act(() => hideToast());
    expect(screen.queryByText("Two")).toBeNull();
  });

  it("stops responding after the provider unmounts", () => {
    const { unmount } = render(<ToastProvider>{null}</ToastProvider>);
    unmount();
    expect(() => showToast({ message: "Late" })).not.toThrow();
  });
});
