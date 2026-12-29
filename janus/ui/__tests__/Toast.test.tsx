import React from "react";
import { DeviceEventEmitter, StyleSheet, Text, View } from "react-native";
import { act, render, fireEvent, screen } from "@testing-library/react-native";
import { State } from "react-native-gesture-handler";
import {
  fireGestureHandler,
  getByGestureTestId,
} from "react-native-gesture-handler/jest-utils";
import * as Reanimated from "react-native-reanimated";
import {
  ToastHost,
  ToastProvider,
  showToast,
  hideToast,
  useToastsAbove,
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

  describe("dragging it", () => {
    const drag = (
      translationY: number,
      velocityY = 0,
      end: typeof State.END | typeof State.CANCELLED = State.END,
    ) =>
      act(() =>
        fireGestureHandler(getByGestureTestId("toast-drag"), [
          { state: State.BEGAN, translationY: 0 },
          { state: State.ACTIVE, translationY, velocityY },
          { translationY, velocityY },
          { state: end, translationY, velocityY },
        ]),
      );
    const up = () => screen.queryByText("Link copied") !== null;
    beforeEach(() => {
      render(<ToastProvider>{null}</ToastProvider>);
      act(() => showToast({ message: "Link copied", durationMs: 1000 }));
    });

    it("down, or a flick down, puts it away", () => {
      drag(40);
      expect(up()).toBe(false);
      act(() => showToast({ message: "Link copied" }));
      drag(10, 900);
      expect(up()).toBe(false);
    });

    it("a finger resting on it keeps it up, for its time again after", () => {
      // One report at a time: `fireGestureHandler` plays a gesture through to
      // its end.
      const { handlerTag } = getByGestureTestId("toast-drag");
      const touch = (state: State, oldState: State) =>
        act(() => {
          DeviceEventEmitter.emit("onGestureHandlerStateChange", {
            handlerTag,
            state,
            oldState,
          });
        });
      act(() => jest.advanceTimersByTime(900));
      touch(State.BEGAN, State.UNDETERMINED);
      act(() => jest.advanceTimersByTime(5000));
      expect(up()).toBe(true);
      touch(State.FAILED, State.BEGAN);
      act(() => jest.advanceTimersByTime(900));
      expect(up()).toBe(true);
      act(() => jest.advanceTimersByTime(200));
      expect(up()).toBe(false);
    });

    it("a nudge, or a drag the system cuts short, leaves it up for its time again", () => {
      act(() => jest.advanceTimersByTime(900));
      drag(10);
      act(() => jest.advanceTimersByTime(900));
      expect(up()).toBe(true);
      drag(60, 0, State.CANCELLED);
      act(() => jest.advanceTimersByTime(900));
      expect(up()).toBe(true);
      act(() => jest.advanceTimersByTime(200));
      expect(up()).toBe(false);
    });
  });

  it("sits above the keyboard while that's up", () => {
    const style = jest
      .spyOn(Reanimated, "useAnimatedStyle")
      .mockImplementation(((fn: () => object) => fn()) as never);
    const keyboard = jest
      .spyOn(
        jest.requireMock("react-native-keyboard-controller"),
        "useReanimatedKeyboardAnimation",
      )
      .mockReturnValue({ height: { value: -300 } } as never);
    render(<ToastProvider>{null}</ToastProvider>);
    act(() => showToast({ message: "Not sent" }));
    const lifted = screen.UNSAFE_root.findAll((n: any) =>
      JSON.stringify(n.props.style ?? null).includes('"translateY":-300'),
    );
    expect(lifted.length).toBeGreaterThan(0);
    style.mockRestore();
    keyboard.mockRestore();
  });

  describe("over a bar the screen keeps at the bottom", () => {
    const Screen = ({ name, focused }: { name: string; focused: boolean }) => (
      <View testID={name} onLayout={useToastsAbove(focused)} />
    );
    const layOut = (name: string, height: number) =>
      fireEvent(screen.getByTestId(name), "layout", {
        nativeEvent: { layout: { height } },
      });
    /** How far up the toast's layer starts (the insets are 0 here). */
    const bottom = () =>
      StyleSheet.flatten(screen.getByTestId("toast-layer").props.style).bottom;
    const app = (screens: React.ReactNode) => (
      <ToastProvider>{screens}</ToastProvider>
    );

    it("it sits above it, as tall as it gets", () => {
      render(app(<Screen name="chat" focused />));
      act(() => showToast({ message: "Not sent" }));
      const alone = bottom();
      layOut("chat", 90);
      expect(bottom()).toBeGreaterThanOrEqual(90);
      layOut("chat", 150);
      expect(bottom()).toBeGreaterThanOrEqual(150);
      screen.rerender(app(null));
      expect(bottom()).toBe(alone);
    });

    it("only while that screen is in front", () => {
      const { rerender } = render(app(<Screen name="chat" focused />));
      act(() => showToast({ message: "Not sent" }));
      const alone = bottom();
      layOut("chat", 90);
      rerender(app(<Screen name="chat" focused={false} />));
      expect(bottom()).toBe(alone);
      rerender(app(<Screen name="chat" focused />));
      expect(bottom()).toBeGreaterThanOrEqual(90);
    });

    it("never in a modal's own layer, which covers the bar", () => {
      const chat = <Screen key="chat" name="chat" focused />;
      const { rerender } = render(app([chat]));
      layOut("chat", 90);
      // "Select text", say, over the conversation.
      rerender(app([chat, <ToastHost key="modal" />]));
      act(() => showToast({ message: "Copied" }));
      expect(bottom()).toBeLessThan(90);
    });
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
