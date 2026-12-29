import React from "react";
import { StyleSheet } from "react-native";
import { render, fireEvent, screen } from "@testing-library/react-native";
import * as Reanimated from "react-native-reanimated";
import { SegmentedControl } from "../components/SegmentedControl";

const OPTIONS = [
  { id: "all", label: "All sources" },
  { id: "reddit", label: "Reddit" },
  { id: "lemmy", label: "Lemmy" },
] as const;

describe("SegmentedControl", () => {
  it("marks the active segment selected and reports changes", () => {
    const onChange = jest.fn();
    render(
      <SegmentedControl
        label="Sources"
        options={OPTIONS}
        value="all"
        onChange={onChange}
      />,
    );
    expect(
      screen.getByLabelText("Sources: All sources").props.accessibilityState,
    ).toMatchObject({ selected: true });
    expect(
      screen.getByLabelText("Sources: Reddit").props.accessibilityState,
    ).toMatchObject({ selected: false });
    fireEvent.press(screen.getByLabelText("Sources: Lemmy"));
    expect(onChange).toHaveBeenCalledWith("lemmy");
  });

  it("has one fill, that slides to the picked segment", () => {
    // Shared values that persist, and springs seen for what they are.
    const shared = jest
      .spyOn(Reanimated, "useSharedValue")
      .mockImplementation(
        ((init: unknown) => React.useRef({ value: init }).current) as never,
      );
    const animated = jest
      .spyOn(Reanimated, "useAnimatedStyle")
      .mockImplementation(((fn: () => object) => fn) as never);
    const spring = jest.spyOn(Reanimated, "withSpring");
    const control = (value: "all" | "reddit" | "lemmy") => (
      <SegmentedControl
        options={OPTIONS}
        value={value}
        onChange={() => {}}
        testID="track"
      />
    );
    const { rerender } = render(control("all"));
    fireEvent(screen.getByTestId("track"), "layout", {
      nativeEvent: {
        // Three 100pt segments inside the inset and the border.
        layout: { width: 304 + 2 * StyleSheet.hairlineWidth, height: 40 },
      },
    });
    const x = () =>
      screen.getByTestId("segment-thumb").props.style.at(-1)().transform[0]
        .translateX;
    expect(x()).toBe(0);
    rerender(control("lemmy"));
    expect(spring).toHaveBeenCalledTimes(1);
    expect(x()).toBeCloseTo(200);
    // The fill is the thumb's alone, or two would show on the way.
    expect(
      StyleSheet.flatten(screen.getByLabelText("Lemmy").props.style)
        .backgroundColor,
    ).toBe("transparent");
    [shared, animated, spring].forEach((m) => m.mockRestore());
  });

  it("the fill is first drawn under what's picked, not under the first segment", () => {
    // Reanimated draws a view's first frame with the first style function the
    // hook was given, however many renders ago that was.
    const first = jest
      .spyOn(Reanimated, "useAnimatedStyle")
      .mockImplementation(
        ((fn: () => object) => React.useRef(fn).current) as never,
      );
    render(
      <SegmentedControl
        options={OPTIONS}
        value="lemmy"
        onChange={() => {}}
        testID="track"
      />,
    );
    fireEvent(screen.getByTestId("track"), "layout", {
      nativeEvent: {
        layout: { width: 304 + 2 * StyleSheet.hairlineWidth, height: 40 },
      },
    });
    const drawn = screen.getByTestId("segment-thumb").props.style.at(-1)();
    expect(drawn.transform[0].translateX).toBeCloseTo(200);
    first.mockRestore();
  });

  it("ignores taps on the already-active segment", () => {
    const onChange = jest.fn();
    render(
      <SegmentedControl options={OPTIONS} value="reddit" onChange={onChange} />,
    );
    fireEvent.press(screen.getByLabelText("Reddit"));
    expect(onChange).not.toHaveBeenCalled();
  });
});
