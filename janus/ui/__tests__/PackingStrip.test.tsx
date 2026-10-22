import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";

import { PackingStrip } from "../screens/feed/PackingStrip";
import {
  __resetPackLock,
  beginPacking,
  reportPackProgress,
} from "../../app/packLock";

afterEach(() => __resetPackLock());

describe("PackingStrip (the feed, while a pack runs behind it)", () => {
  it("shows a pack you started, live, and opens Plane Mode", () => {
    const onPress = jest.fn();
    beginPacking("manual");
    render(<PackingStrip onPress={onPress} />);
    act(() =>
      reportPackProgress({ phase: "pack", done: 5, total: 40, title: "a" }),
    );
    fireEvent.press(screen.getByTestId("feed-packing"));
    expect(onPress).toHaveBeenCalled();
    screen.getByText("Packing for your flight · 5 of 40 — keep browsing");
  });

  it("stays out of the way when idle or for the quiet automatic refresh", () => {
    render(<PackingStrip onPress={() => {}} />);
    expect(screen.queryByTestId("feed-packing")).toBeNull();
    act(() => {
      beginPacking("background");
    });
    expect(screen.queryByTestId("feed-packing")).toBeNull();
  });
});
