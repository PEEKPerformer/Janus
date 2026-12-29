import React from "react";
import { Platform, ScrollView, StyleSheet, Text } from "react-native";
import { act, render, fireEvent, screen } from "@testing-library/react-native";
import { State } from "react-native-gesture-handler";
import {
  fireGestureHandler,
  getByGestureTestId,
} from "react-native-gesture-handler/jest-utils";
import * as Reanimated from "react-native-reanimated";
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

  it("puts the title first in the tree, as a heading, with the grip drawn above it (A22/A23)", () => {
    render(
      <Sheet visible title="Sort by" onClose={jest.fn()} testID="sheet">
        <Text>Body</Text>
      </Sheet>,
    );
    const title = screen.getByRole("header", { name: "Sort by" });
    expect(title).toBeTruthy();
    // Tree order (VoiceOver's reading order): title, then the Dismiss grip…
    const json = JSON.stringify(screen.toJSON());
    expect(json.indexOf("Sort by")).toBeLessThan(json.indexOf("sheet-grip"));
    // …while column-reverse keeps the grip visually on top.
    expect(
      StyleSheet.flatten(screen.getByTestId("sheet-header").props.style),
    ).toMatchObject({
      flexDirection: "column-reverse",
    });
  });

  it("moves VoiceOver focus to the title when it opens (A23)", () => {
    jest.useFakeTimers();
    const { AccessibilityInfo } = jest.requireActual("react-native");
    const spy = AccessibilityInfo.sendAccessibilityEvent as jest.Mock;
    spy.mockClear();
    const { rerender } = render(
      <Sheet visible={false} title="Sort by" onClose={jest.fn()}>
        <Text>Body</Text>
      </Sheet>,
    );
    rerender(
      <Sheet visible title="Sort by" onClose={jest.fn()}>
        <Text>Body</Text>
      </Sheet>,
    );
    jest.advanceTimersByTime(400);
    expect(spy).toHaveBeenCalledWith(expect.anything(), "focus");
    // A custom header (no title) leaves focus alone.
    spy.mockClear();
    render(
      <Sheet visible header={<Text>Custom</Text>} onClose={jest.fn()}>
        <Text>Body</Text>
      </Sheet>,
    );
    jest.advanceTimersByTime(400);
    expect(spy).not.toHaveBeenCalled();
    jest.useRealTimers();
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

  it("a drag down closes it; one the system cuts short doesn't", () => {
    const onClose = jest.fn();
    render(
      <Sheet visible onClose={onClose}>
        <Text>Body</Text>
      </Sheet>,
    );
    const drag = (state: typeof State.END | typeof State.CANCELLED) =>
      act(() =>
        fireGestureHandler(getByGestureTestId("sheet-drag"), [
          { state: State.BEGAN, translationY: 0 },
          { state: State.ACTIVE, translationY: 160, velocityY: 0 },
          { translationY: 160, velocityY: 0 },
          { state, translationY: 160, velocityY: 0 },
        ]),
      );
    drag(State.CANCELLED);
    expect(onClose).not.toHaveBeenCalled();
    drag(State.END);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("a long one closes when its content is pulled past the top", () => {
    const onClose = jest.fn();
    render(
      <Sheet visible onClose={onClose}>
        <Text>Body</Text>
      </Sheet>,
    );
    const letGoAt = (y: number) =>
      fireEvent(screen.UNSAFE_getByType(ScrollView), "scrollEndDrag", {
        nativeEvent: { contentOffset: { x: 0, y } },
      });
    letGoAt(400);
    letGoAt(-20);
    expect(onClose).not.toHaveBeenCalled();
    letGoAt(-80);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("rises from its own height, not from wherever a taller one would start", () => {
    // Shared values that persist and remember what they were set to.
    const set: unknown[] = [];
    const shared = jest
      .spyOn(Reanimated, "useSharedValue")
      .mockImplementation(((init: unknown) => {
        const box = React.useRef<{ value: unknown } | null>(null);
        if (!box.current) {
          let now = init;
          box.current = {
            get value() {
              return now;
            },
            set value(v) {
              now = v;
              set.push(v);
            },
          };
        }
        return box.current;
      }) as never);
    render(
      <Sheet visible onClose={() => {}} testID="sheet">
        <Text>Body</Text>
      </Sheet>,
    );
    set.length = 0;
    const layout = (height: number) =>
      fireEvent(screen.getByTestId("sheet"), "layout", {
        nativeEvent: { layout: { height } },
      });
    layout(240);
    // Its height noted, put at its own edge, then in.
    expect(set).toEqual([240, 240, 0]);
    // Growing while it's open doesn't send it out and in again.
    set.length = 0;
    layout(300);
    expect(set).toEqual([300]);
    shared.mockRestore();
  });

  describe("where a slide in starts", () => {
    afterEach(() => jest.restoreAllMocks());

    /** Shared values that persist, and how far down each spring began. */
    function watchSprings() {
      const starts: number[] = [];
      let down = () => NaN;
      jest
        .spyOn(Reanimated, "useSharedValue")
        .mockImplementation(
          ((init: unknown) => React.useRef({ value: init }).current) as never,
        );
      jest.spyOn(Reanimated, "useAnimatedStyle").mockImplementation(((
        fn: () => { transform?: { translateY: number }[] },
      ) => {
        if (fn().transform) down = () => fn().transform![0].translateY;
        return {};
      }) as never);
      jest.spyOn(Reanimated, "withSpring").mockImplementation(((
        to: unknown,
      ) => {
        starts.push(down());
        return to;
      }) as never);
      return starts;
    }
    const layout = (height: number) =>
      screen
        .getByTestId("sheet")
        .props.onLayout({ nativeEvent: { layout: { height } } });
    const sheet = (visible: boolean, body: React.ReactNode = null) => (
      <Sheet visible={visible} onClose={() => {}} testID="sheet">
        {body}
      </Sheet>
    );

    it("one that comes back longer starts below its new height, not its old one", () => {
      const starts = watchSprings();
      const { rerender } = render(sheet(false));
      rerender(sheet(true));
      layout(200);
      expect(starts.at(-1)).toBe(200);
      rerender(sheet(false));
      starts.length = 0;
      rerender(sheet(true));
      layout(400);
      expect(starts.at(-1)).toBe(400);
      expect(Math.min(...starts)).toBe(400);
    });

    it("laid out the moment it mounts, it still opens only once", () => {
      const starts = watchSprings();
      // Fires before the sheet's own effects have run for this commit.
      const LaidOutAtOnce = () => {
        React.useLayoutEffect(() => layout(240), []);
        return null;
      };
      const { rerender } = render(sheet(false));
      rerender(sheet(true, <LaidOutAtOnce />));
      starts.length = 0;
      // The keyboard's spacer, or content that has loaded.
      layout(500);
      expect(starts).toEqual([]);
    });

    it("called back on its way out, it turns around where it is", () => {
      const starts = watchSprings();
      // A slide out that hasn't finished: a third of the way there.
      jest
        .spyOn(Reanimated, "withTiming")
        .mockImplementation(((to: number) => to / 3) as never);
      const { rerender } = render(sheet(true));
      layout(300);
      rerender(sheet(false));
      starts.length = 0;
      rerender(sheet(true));
      expect(starts).toEqual([100]);
    });
  });

  describe("I6: iPad layout", () => {
    afterEach(() => jest.restoreAllMocks());
    const sheetStyle = () =>
      StyleSheet.flatten(screen.getByTestId("sheet").props.style);

    it("a phone gets the full-width bottom sheet", () => {
      render(
        <Sheet visible onClose={() => {}} testID="sheet">
          <Text>Body</Text>
        </Sheet>,
      );
      const st = sheetStyle();
      expect(st).toMatchObject({ left: 0, right: 0, bottom: 0 });
      expect(st.width).toBeUndefined();
      expect(st.borderBottomLeftRadius).toBeUndefined();
    });

    // jest's window is 750pt wide: a pad window that size is "medium".
    it("a pad window gets a centered card, ≤540 wide, lifted, all corners round", () => {
      jest
        .spyOn(Platform as unknown as { isPad: boolean }, "isPad", "get")
        .mockReturnValue(true);
      render(
        <Sheet visible onClose={() => {}} testID="sheet">
          <Text>Body</Text>
        </Sheet>,
      );
      const st = sheetStyle();
      expect(st.width).toBe(540);
      expect(st.left).toBe((750 - 540) / 2);
      expect(st.right).toBeUndefined();
      expect(st.bottom).toBeGreaterThanOrEqual(24);
      expect(st.borderRadius).toBeGreaterThan(0);
      expect(st.borderTopLeftRadius).toBeUndefined();
    });
  });
});
