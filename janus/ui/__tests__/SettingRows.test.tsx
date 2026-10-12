import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";
import {
  ActionRow,
  ChoiceRow,
  NavRow,
  PickerRow,
  SegmentedRow,
  StepperRow,
  ToggleRow,
} from "../components/SettingRows";
import { SettingsGroup } from "../components/ListGroup";

describe("ToggleRow", () => {
  it("toggles from a tap anywhere on the row, exposed as a switch", () => {
    const onChange = jest.fn();
    render(
      <ToggleRow
        label="Haptics"
        hint="Taps and swipes"
        value={false}
        onChange={onChange}
      />,
    );
    const row = screen.getByRole("switch", { name: "Haptics" });
    expect(row.props.accessibilityState.checked).toBe(false);
    expect(row.props.accessibilityHint).toBe("Taps and swipes");
    fireEvent.press(row);
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it("ignores taps while disabled", () => {
    const onChange = jest.fn();
    render(<ToggleRow label="Blur" value onChange={onChange} disabled />);
    fireEvent.press(screen.getByRole("switch", { name: "Blur" }));
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("ChoiceRow", () => {
  const opts = [
    { id: "a", label: "Alpha" },
    { id: "b", label: "Bravo" },
  ] as const;

  it("renders ≤3 options as a segmented control", () => {
    const onChange = jest.fn();
    render(
      <ChoiceRow label="Pick" value="a" options={opts} onChange={onChange} />,
    );
    expect(
      screen.getByLabelText("Pick: Alpha").props.accessibilityState.selected,
    ).toBe(true);
    fireEvent.press(screen.getByLabelText("Pick: Bravo"));
    expect(onChange).toHaveBeenCalledWith("b");
  });

  it("renders more options as a picker row instead of a chip wall", () => {
    const many = ["a", "b", "c", "d"].map((id) => ({
      id,
      label: id.toUpperCase(),
    }));
    render(
      <ChoiceRow label="Pick" value="c" options={many} onChange={jest.fn()} />,
    );
    expect(screen.queryByLabelText("Pick: A")).toBeNull();
    expect(screen.getByLabelText("Pick").props.accessibilityValue).toEqual({
      text: "C",
    });
  });
});

describe("SegmentedRow", () => {
  it("shows the label and fires onChange", () => {
    const onChange = jest.fn();
    render(
      <SegmentedRow
        label="Theme"
        value="system"
        options={[
          { id: "system", label: "System" },
          { id: "dark", label: "Dark" },
        ]}
        onChange={onChange}
      />,
    );
    // The visible label isn't its own VoiceOver stop: each segment says it.
    expect(screen.getByText("Theme").props.accessible).toBe(false);
    fireEvent.press(screen.getByLabelText("Theme: Dark"));
    expect(onChange).toHaveBeenCalledWith("dark");
  });
});

describe("PickerRow", () => {
  const sorts = [
    { id: "hot", label: "Hot" },
    { id: "new", label: "New" },
    { id: "top", label: "Top", subtitle: "Best of the window" },
  ];

  it("shows the current value and picks from a checkmarked sheet", () => {
    const onChange = jest.fn();
    render(
      <PickerRow
        label="Default sort"
        value="hot"
        options={sorts}
        onChange={onChange}
      />,
    );
    const row = screen.getByLabelText("Default sort");
    expect(row.props.accessibilityValue).toEqual({ text: "Hot" });
    expect(row.props.accessibilityState.expanded).toBe(false);
    fireEvent.press(row);
    expect(
      screen.getByLabelText("Default sort", { includeHiddenElements: true })
        .props.accessibilityState.expanded,
    ).toBe(true);
    // The sheet lists every option; the current one is selected.
    // Options are a radio set ("radio button, checked").
    const hot = screen.getByLabelText("Hot");
    expect(hot.props.accessibilityRole).toBe("radio");
    expect(hot.props.accessibilityState.checked).toBe(true);
    expect(screen.getByText("Best of the window")).toBeTruthy();
    fireEvent.press(screen.getByLabelText("Top"));
    expect(onChange).toHaveBeenCalledWith("top");
  });

  it("does not fire when the current option is re-picked", () => {
    const onChange = jest.fn();
    render(
      <PickerRow
        label="Default sort"
        value="hot"
        options={sorts}
        onChange={onChange}
      />,
    );
    fireEvent.press(screen.getByLabelText("Default sort"));
    fireEvent.press(screen.getByLabelText("Hot"));
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("StepperRow", () => {
  const base = {
    label: "Text size",
    value: 1,
    display: "100%",
    min: 0.85,
    max: 1.4,
    step: 0.05,
  };

  it("increments and decrements by step", () => {
    const onChange = jest.fn();
    render(<StepperRow {...base} onChange={onChange} />);
    fireEvent.press(screen.getByLabelText("Increase Text size"));
    expect(onChange).toHaveBeenCalledWith(1.05);
    fireEvent.press(screen.getByLabelText("Decrease Text size"));
    expect(onChange).toHaveBeenCalledWith(0.95);
  });

  it("does not exceed the max bound", () => {
    const onChange = jest.fn();
    render(
      <StepperRow {...base} value={1.4} display="140%" onChange={onChange} />,
    );
    fireEvent.press(screen.getByLabelText("Increase Text size"));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("moves between discrete steps, snapping an off-step value", () => {
    const onChange = jest.fn();
    const steps = [0.85, 0.9, 1, 1.1, 1.2, 1.3, 1.4];
    render(
      <StepperRow
        {...base}
        value={1.05}
        display="105%"
        steps={steps}
        onChange={onChange}
      />,
    );
    fireEvent.press(screen.getByLabelText("Increase Text size"));
    expect(onChange).toHaveBeenLastCalledWith(1.1);
    fireEvent.press(screen.getByLabelText("Decrease Text size"));
    expect(onChange).toHaveBeenLastCalledWith(1);
  });

  it("is adjustable for VoiceOver with the value exposed", () => {
    const onChange = jest.fn();
    render(<StepperRow {...base} onChange={onChange} />);
    const adj = screen.getByRole("adjustable");
    expect(adj.props.accessibilityValue).toEqual({ text: "100%" });
    fireEvent(adj, "accessibilityAction", {
      nativeEvent: { actionName: "increment" },
    });
    expect(onChange).toHaveBeenCalledWith(1.05);
  });
});

describe("NavRow / ActionRow", () => {
  it("navigate and act on press, inside a group", () => {
    const nav = jest.fn();
    const act = jest.fn();
    render(
      <SettingsGroup header="General">
        <NavRow title="Appearance" value="Dark" onPress={nav} />
        <ActionRow title="Clear cache" destructive onPress={act} />
      </SettingsGroup>,
    );
    expect(screen.getByText("General")).toBeTruthy();
    fireEvent.press(screen.getByLabelText("Appearance"));
    fireEvent.press(screen.getByLabelText("Clear cache"));
    expect(nav).toHaveBeenCalled();
    expect(act).toHaveBeenCalled();
  });

  it("ignores taps while loading", () => {
    const act = jest.fn();
    render(<ActionRow title="Add instance" loading onPress={act} />);
    fireEvent.press(screen.getByLabelText("Add instance"));
    expect(act).not.toHaveBeenCalled();
  });
});
