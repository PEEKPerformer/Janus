import React from "react";
import { render, fireEvent, screen } from "@testing-library/react-native";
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

  it("ignores taps on the already-active segment", () => {
    const onChange = jest.fn();
    render(
      <SegmentedControl options={OPTIONS} value="reddit" onChange={onChange} />,
    );
    fireEvent.press(screen.getByLabelText("Reddit"));
    expect(onChange).not.toHaveBeenCalled();
  });
});
