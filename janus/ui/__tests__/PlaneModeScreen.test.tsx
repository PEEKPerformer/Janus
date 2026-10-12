import React from "react";
import { act, fireEvent, screen } from "@testing-library/react-native";

import { PlaneModeScreen } from "../screens/PlaneModeScreen";
import { getPackPrefs, setPackPrefs } from "../../app/packPrefs";
import {
  __resetPackLock,
  beginPacking,
  reportPackProgress,
} from "../../app/packLock";
import { mockNavigation, mockRoute, renderWithAdapters } from "./testUtils";

// Rendered outside a navigator: run focus effects like plain effects.
jest.mock("@react-navigation/native", () => {
  const actual = jest.requireActual("@react-navigation/native");
  const { useEffect } = jest.requireActual("react");
  return {
    ...actual,
    useFocusEffect: (cb: () => void | (() => void)) => useEffect(cb, [cb]),
  };
});

const renderScreen = async () => {
  const out = renderWithAdapters(
    <PlaneModeScreen
      navigation={mockNavigation as never}
      route={mockRoute() as never}
    />,
  );
  await act(async () => {});
  return out;
};

describe("PlaneModeScreen", () => {
  beforeEach(() => {
    setPackPrefs({
      readLater: true,
      feedSnapshot: true,
      autoRefresh: "onOpen",
      communities: [],
    });
  });

  it("lays its options out as inset settings groups", async () => {
    await renderScreen();
    screen.getByText("What to pack");
    screen.getByText("Communities (0)");
    screen.getByText("Options");
    // The whole row toggles (ListRow role=switch), not a bare Switch.
    const row = screen.getByRole("switch", { name: "Include images" });
    const before = getPackPrefs().includeImages;
    fireEvent.press(row);
    expect(getPackPrefs().includeImages).toBe(!before);
  });

  it("persists the snapshot size and auto-refresh mode from segmented rows", async () => {
    await renderScreen();
    fireEvent.press(screen.getByLabelText("Posts per network: 100"));
    expect(getPackPrefs().feedLimit).toBe(100);
    fireEvent.press(screen.getByLabelText("Auto-refresh: Background"));
    expect(getPackPrefs().autoRefresh).toBe("background");
    screen.getByText(/Stays current in the background/);
  });

  it("hides the snapshot size when the feed snapshot is off", async () => {
    setPackPrefs({ feedSnapshot: false });
    await renderScreen();
    expect(screen.queryByLabelText("Posts per network: 50")).toBeNull();
  });

  it("lists packed communities as removable rows", async () => {
    setPackPrefs({
      communities: [{ id: "c1", handle: "linux@lemmy.ml", source: "lemmy" }],
    });
    await renderScreen();
    screen.getByLabelText("Posts per community: 25");
    fireEvent.press(
      screen.getByLabelText("Remove linux@lemmy.ml from the pack"),
    );
    expect(getPackPrefs().communities).toHaveLength(0);
    screen.getByLabelText("Add a community to the pack");
  });

  it("exposes manual packing as a VoiceOver progressbar and announces it (A20)", async () => {
    try {
      beginPacking("manual");
      reportPackProgress({ phase: "pack", done: 0, total: 40, title: "a" });
      await renderScreen();
      act(() =>
        reportPackProgress({ phase: "pack", done: 11, total: 40, title: "b" }),
      );
      const bar = screen.getByRole("progressbar", { name: "Packing progress" });
      expect(bar.props.accessibilityValue).toEqual({
        min: 0,
        max: 100,
        now: 28,
        text: "28 percent, 11 of 40 threads",
      });
      expect(
        (globalThis as { __announcements?: string[] }).__announcements,
      ).toEqual(["Packing started", "Packing 25 percent"]);
    } finally {
      __resetPackLock();
    }
  });
});
