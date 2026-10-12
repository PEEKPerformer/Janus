import React from "react";
import { render, screen } from "@testing-library/react-native";
import { CharCounter, overLimit } from "../components/CharCounter";

const spoken = () =>
  (globalThis as { __announcements?: string[] }).__announcements ?? [];

describe("CharCounter", () => {
  it("renders nothing under 80% and counts after", () => {
    const r = render(<CharCounter length={10} limit={100} />);
    expect(screen.queryByTestId("char-counter")).toBeNull();
    r.rerender(<CharCounter length={85} limit={100} />);
    expect(screen.getByLabelText("15 characters left")).toBeTruthy();
    expect(overLimit("x".repeat(101), 100)).toBe(true);
  });

  it("announces only when crossing into a new bucket (A2)", () => {
    const r = render(<CharCounter length={10} limit={100} />);
    expect(spoken()).toEqual([]);
    r.rerender(<CharCounter length={81} limit={100} />);
    r.rerender(<CharCounter length={82} limit={100} />);
    r.rerender(<CharCounter length={83} limit={100} />);
    expect(spoken()).toEqual(["19 characters left"]);
    r.rerender(<CharCounter length={103} limit={100} />);
    r.rerender(<CharCounter length={104} limit={100} />);
    expect(spoken()).toEqual([
      "19 characters left",
      "Over the character limit by 3",
    ]);
  });
});
