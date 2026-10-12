import React from "react";
import { render } from "@testing-library/react-native";
import {
  percentOf,
  progressBarA11y,
  quarterOf,
  useProgressAnnouncements,
} from "../progressA11y";

const spoken = () =>
  (globalThis as { __announcements?: string[] }).__announcements ?? [];

describe("progressBarA11y", () => {
  it("exposes a 0-100 progressbar with a text value", () => {
    expect(progressBarA11y("Packing progress", 0.426, "17 of 40")).toEqual({
      accessible: true,
      accessibilityRole: "progressbar",
      accessibilityLabel: "Packing progress",
      accessibilityValue: {
        min: 0,
        max: 100,
        now: 43,
        text: "43 percent, 17 of 40",
      },
    });
    expect(percentOf(NaN)).toBe(0);
    expect(percentOf(1.4)).toBe(100);
    expect(quarterOf(0.74)).toBe(2);
    expect(quarterOf(1)).toBe(4);
  });
});

describe("useProgressAnnouncements", () => {
  function Probe({ frac }: { frac: number | null }) {
    useProgressAnnouncements("Packing", frac);
    return null;
  }

  it("speaks the start and each quarter once, not 100%", () => {
    const r = render(<Probe frac={null} />);
    expect(spoken()).toEqual([]);
    for (const f of [0, 0.1, 0.26, 0.3, 0.5, 0.8, 1])
      r.rerender(<Probe frac={f} />);
    expect(spoken()).toEqual([
      "Packing started",
      "Packing 25 percent",
      "Packing 50 percent",
      "Packing 75 percent",
    ]);
    // Idle then a fresh run starts over.
    r.rerender(<Probe frac={null} />);
    jest.spyOn(Date, "now").mockReturnValue(Date.now() + 5000);
    r.rerender(<Probe frac={0} />);
    expect(spoken().at(-1)).toBe("Packing started");
    jest.restoreAllMocks();
  });
});
