import React from "react";
import { Text } from "react-native";
import { act, render, fireEvent, screen } from "@testing-library/react-native";
import {
  ToastHost,
  ToastProvider,
  showToast,
  hideToast,
} from "../components/Toast";
import { __setScreenReader } from "../a11y";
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

  it("a secondary action sits beside the primary; both are announced", () => {
    const undo = jest.fn();
    const review = jest.fn();
    render(<ToastProvider>{null}</ToastProvider>);
    act(() =>
      showToast({
        message: "Muted u/x",
        action: { label: "Undo", onPress: undo },
        secondaryAction: { label: "Review", onPress: review },
      }),
    );
    const said =
      (globalThis as { __announcements?: string[] }).__announcements ?? [];
    expect(said).toContain("Muted u/x. Undo and Review available.");
    fireEvent.press(screen.getByRole("button", { name: "Review" }));
    expect(review).toHaveBeenCalledTimes(1);
    expect(undo).not.toHaveBeenCalled();
    expect(screen.queryByText("Muted u/x")).toBeNull();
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

  it("hideToast(options) takes down that toast, never a newer one", () => {
    const { rerender } = render(<ToastProvider>{null}</ToastProvider>);
    const working = { message: "Refreshing…" };
    act(() => showToast(working));
    act(() => showToast({ message: "Muted r/foo" }));
    act(() => expect(hideToast(working)).toBe(false));
    expect(screen.getByText("Muted r/foo")).toBeTruthy();
    act(() => showToast(working));
    // A modal opened meanwhile has its own layer on top.
    rerender(
      <ToastProvider>
        <ToastHost />
      </ToastProvider>,
    );
    act(() => expect(hideToast(working)).toBe(true));
    expect(screen.queryByText("Refreshing…")).toBeNull();
    act(() => expect(hideToast(working)).toBe(false));
  });

  it("stops responding after the provider unmounts", () => {
    const { unmount } = render(<ToastProvider>{null}</ToastProvider>);
    unmount();
    expect(() => showToast({ message: "Late" })).not.toThrow();
  });

  describe("VoiceOver (A11)", () => {
    const spoken = () =>
      (globalThis as { __announcements?: string[] }).__announcements ?? [];

    it("announces queued, with the action named", () => {
      render(<ToastProvider>{null}</ToastProvider>);
      act(() =>
        showToast({
          message: "Muted r/foo",
          action: { label: "Undo", onPress: () => {} },
        }),
      );
      expect(spoken()).toContain("Muted r/foo. Undo available.");
    });

    it("keeps an actionable toast up ≥10 s while VoiceOver runs", () => {
      __setScreenReader(true);
      render(<ToastProvider>{null}</ToastProvider>);
      act(() =>
        showToast({
          message: "Muted r/foo",
          action: { label: "Undo", onPress: () => {} },
        }),
      );
      act(() => jest.advanceTimersByTime(6000));
      expect(screen.getByText("Muted r/foo")).toBeTruthy();
      act(() => jest.advanceTimersByTime(4100));
      expect(screen.queryByText("Muted r/foo")).toBeNull();
    });

    it("plain toasts keep their normal duration with VoiceOver on", () => {
      __setScreenReader(true);
      render(<ToastProvider>{null}</ToastProvider>);
      act(() => showToast({ message: "Link copied" }));
      act(() => jest.advanceTimersByTime(3100));
      expect(screen.queryByText("Link copied")).toBeNull();
    });

    it("the magic tap runs the action", () => {
      const undo = jest.fn();
      render(<ToastProvider>{null}</ToastProvider>);
      act(() =>
        showToast({
          message: "Muted r/foo",
          action: { label: "Undo", onPress: undo },
        }),
      );
      act(() => screen.getByTestId("toast").props.onMagicTap());
      expect(undo).toHaveBeenCalledTimes(1);
    });
  });
});
