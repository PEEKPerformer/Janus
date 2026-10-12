import React from "react";
import { Platform } from "react-native";
import { renderHook } from "@testing-library/react-native";

import {
  PaneWidth,
  READABLE_WIDTH,
  layoutFor,
  readableInset,
  useLayout,
  useLayoutClass,
  usePaneWidth,
  useReadableInsets,
} from "../layout";

describe("layoutFor", () => {
  it("a phone is compact at any width (iPhone landscape never splits)", () => {
    expect(layoutFor(402, false).cls).toBe("compact");
    expect(layoutFor(874, false).cls).toBe("compact");
    expect(layoutFor(1400, false)).toEqual({
      cls: "compact",
      width: 1400,
      feedW: 1400,
      sidebarW: 0,
    });
  });

  it("a pad window under 700pt is compact (Slide Over, narrow Split View)", () => {
    expect(layoutFor(320, true).cls).toBe("compact");
    expect(layoutFor(507, true).cls).toBe("compact");
    expect(layoutFor(699, true).cls).toBe("compact");
  });

  it("700–1023 is medium: feed column clamp(42%, 340, 420), no sidebar", () => {
    expect(layoutFor(700, true)).toEqual({
      cls: "medium",
      width: 700,
      feedW: 340, // 294 → 340
      sidebarW: 0,
    });
    // iPad mini portrait: leaves a 431pt post pane (was 344 with a fixed 400).
    expect(layoutFor(744, true).feedW).toBe(340);
    expect(layoutFor(834, true).feedW).toBe(350);
    expect(layoutFor(1023, true)).toMatchObject({ cls: "medium", feedW: 420 });
  });

  it("≥1024 is expanded: sidebar 264 (300 from 1180), feed clamp(32%, 340, 420)", () => {
    const at1024 = layoutFor(1024, true);
    expect(at1024).toEqual({
      cls: "expanded",
      width: 1024,
      feedW: 340,
      sidebarW: 264,
    });
    // The post pane keeps ≥400pt at the smallest expanded width.
    expect(1024 - at1024.sidebarW - at1024.feedW).toBeGreaterThanOrEqual(400);
    expect(layoutFor(1179, true).sidebarW).toBe(264);
    expect(layoutFor(1180, true)).toMatchObject({
      sidebarW: 300,
      feedW: 378,
    });
    expect(layoutFor(1366, true)).toMatchObject({
      cls: "expanded",
      sidebarW: 300,
      feedW: 420,
    });
  });

  it("garbage widths fall back to compact", () => {
    expect(layoutFor(NaN, true).cls).toBe("compact");
    expect(layoutFor(0, true).cls).toBe("compact");
  });
});

describe("readable insets", () => {
  it("centers a 680pt column, 0 when it already fits", () => {
    expect(READABLE_WIDTH).toBe(680);
    expect(readableInset(402)).toBe(0);
    expect(readableInset(680)).toBe(0);
    expect(readableInset(1024)).toBe(172);
    expect(readableInset(1025)).toBe(172);
    expect(readableInset(800, 560)).toBe(120);
  });

  // jest-expo's window is 750pt wide.
  it("useReadableInsets reads the window, a given width, or the pane", () => {
    expect(renderHook(() => useReadableInsets()).result.current).toEqual({
      paddingHorizontal: 35,
    });
    expect(renderHook(() => useReadableInsets(1366)).result.current).toEqual({
      paddingHorizontal: 343,
    });
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <PaneWidth width={420}>{children}</PaneWidth>
    );
    expect(
      renderHook(() => useReadableInsets(), { wrapper }).result.current,
    ).toEqual({ paddingHorizontal: 0 });
    expect(renderHook(() => usePaneWidth(), { wrapper }).result.current).toBe(
      420,
    );
    expect(renderHook(() => usePaneWidth()).result.current).toBe(750);
  });
});

describe("useLayout", () => {
  afterEach(() => jest.restoreAllMocks());

  it("is compact on a phone (jest's 750pt window is not a pad)", () => {
    expect(renderHook(() => useLayoutClass()).result.current).toBe("compact");
  });

  it("is medium on a 750pt pad window", () => {
    jest
      .spyOn(Platform as unknown as { isPad: boolean }, "isPad", "get")
      .mockReturnValue(true);
    expect(renderHook(() => useLayout()).result.current).toEqual({
      cls: "medium",
      width: 750,
      feedW: 340,
      sidebarW: 0,
    });
  });
});
