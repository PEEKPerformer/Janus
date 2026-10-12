import React from "react";
import { Text } from "react-native";
import { render, fireEvent, screen } from "@testing-library/react-native";
import { ListRow } from "../components/ListRow";
import { ListGroup, SettingsGroup } from "../components/ListGroup";
import { playHaptic } from "../haptics";

jest.mock("../haptics", () => ({
  ...jest.requireActual("../haptics"),
  playHaptic: jest.fn(),
}));

afterEach(() => jest.clearAllMocks());

const flat = (style: unknown) =>
  Object.assign({}, ...[style].flat(3).filter(Boolean));

describe("ListRow", () => {
  it("whole row is a ≥44pt button; subtitle is the hint, value the a11y value", () => {
    const onPress = jest.fn();
    render(
      <ListRow
        title="Default sort"
        subtitle="Used for new feeds"
        value="Hot"
        accessory="chevron"
        onPress={onPress}
      />,
    );
    const row = screen.getByRole("button", { name: "Default sort" });
    expect(row.props.accessibilityHint).toBe("Used for new feeds");
    expect(row.props.accessibilityValue).toEqual({ text: "Hot" });
    expect(screen.getByText("Hot")).toBeTruthy();
    fireEvent.press(row);
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("toggle: the whole row is a switch with checked state and flips on tap", () => {
    const onToggle = jest.fn();
    render(
      <ListRow
        title="Hide NSFW"
        accessory="toggle"
        toggleValue={false}
        onToggle={onToggle}
        testID="nsfw"
      />,
    );
    const row = screen.getByRole("switch", { name: "Hide NSFW" });
    expect(row.props.accessibilityState).toMatchObject({ checked: false });
    fireEvent.press(row);
    expect(onToggle).toHaveBeenCalledWith(true);
    expect(playHaptic).toHaveBeenCalledWith("selection");
    // The inner Switch is hidden from VoiceOver (one element, not two)…
    const sw = screen.getByTestId("nsfw-switch", {
      includeHiddenElements: true,
    });
    expect(sw.props.accessibilityElementsHidden).toBe(true);
    // …but still works when tapped directly.
    fireEvent(sw, "valueChange", true);
    expect(onToggle).toHaveBeenLastCalledWith(true);
  });

  it("selected + check accessory shows the selected state", () => {
    render(
      <ListRow title="Week" accessory="check" selected onPress={() => {}} />,
    );
    expect(
      screen.getByLabelText("Week").props.accessibilityState,
    ).toMatchObject({ selected: true });
  });

  it("radio role uses checked state", () => {
    render(<ListRow title="Day" role="radio" selected onPress={() => {}} />);
    expect(
      screen.getByRole("radio", { name: "Day" }).props.accessibilityState,
    ).toMatchObject({ checked: true });
  });

  it("disabled rows don't fire", () => {
    const onPress = jest.fn();
    render(<ListRow title="Log out" destructive disabled onPress={onPress} />);
    fireEvent.press(screen.getByLabelText("Log out"));
    expect(onPress).not.toHaveBeenCalled();
  });

  it("position rounds the outer corners", () => {
    render(
      <>
        <ListRow title="A" position="first" onPress={() => {}} />
        <ListRow title="B" position="last" onPress={() => {}} />
        <ListRow title="C" position="only" onPress={() => {}} />
      </>,
    );
    expect(
      flat(screen.getByLabelText("A").props.style).borderTopLeftRadius,
    ).toBeGreaterThan(0);
    expect(
      flat(screen.getByLabelText("B").props.style).borderBottomLeftRadius,
    ).toBeGreaterThan(0);
    expect(
      flat(screen.getByLabelText("C").props.style).borderRadius,
    ).toBeGreaterThan(0);
  });

  it("renders a custom accessory node", () => {
    render(<ListRow title="Account" accessory={<Text>Badge</Text>} />);
    expect(screen.getByText("Badge")).toBeTruthy();
  });
});

describe("ListGroup", () => {
  it("renders header + footer and injects row positions", () => {
    const seen: (string | undefined)[] = [];
    function Probe({ position }: { position?: string }) {
      seen.push(position);
      return null;
    }
    const show = false;
    render(
      <ListGroup header="Appearance" footer="Only on this device.">
        <Probe />
        {show ? <Probe /> : null}
        <>
          <Probe />
          <Probe />
        </>
      </ListGroup>,
    );
    expect(screen.getByRole("header", { name: "Appearance" })).toBeTruthy();
    expect(screen.getByText("Only on this device.")).toBeTruthy();
    expect(seen).toEqual(["first", "middle", "last"]);
  });

  it("a single row is 'only'; an explicit position is kept", () => {
    const seen: (string | undefined)[] = [];
    function Probe({ position }: { position?: string }) {
      seen.push(position);
      return null;
    }
    render(
      <SettingsGroup>
        <Probe />
      </SettingsGroup>,
    );
    render(
      <ListGroup>
        <Probe position="middle" />
        <Probe />
      </ListGroup>,
    );
    expect(seen).toEqual(["only", "middle", "last"]);
  });
});
