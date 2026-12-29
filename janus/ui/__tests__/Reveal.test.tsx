import React from "react";
import { Text } from "react-native";
import { render, screen } from "@testing-library/react-native";
import * as Reanimated from "react-native-reanimated";

import { Reveal } from "../components/Reveal";

/** Every animation asked for, held until `finish`. */
let running: { to: unknown; done?: (finished: boolean) => void }[] = [];
const finish = (finished = true) =>
  running.splice(0).forEach((a) => a.done?.(finished));

beforeEach(() => {
  running = [];
  for (const name of ["withTiming", "withSpring"] as const)
    jest.spyOn(Reanimated, name).mockImplementation(((
      to: unknown,
      _config: unknown,
      done?: (finished: boolean) => void,
    ) => {
      running.push({ to, done });
      return to;
    }) as never);
});
afterEach(() => jest.restoreAllMocks());

const chip = (shown: boolean, text = "3 new") => (
  <Reveal shown={shown} slide={-12} testID="chip">
    <Text>{text}</Text>
  </Reveal>
);
const hidden = { includeHiddenElements: true } as const;

describe("Reveal", () => {
  it("draws nothing until it's first shown, then comes in", () => {
    const { rerender } = render(chip(false));
    expect(screen.queryByText("3 new", hidden)).toBeNull();
    rerender(chip(true));
    expect(screen.getByText("3 new")).toBeTruthy();
    expect(running.at(-1)!.to).toBe(1);
  });

  it("holds what it said while it leaves, out of reach, and then is gone", () => {
    const { rerender } = render(chip(true));
    rerender(chip(false, "0 new"));
    expect(screen.queryByText("3 new")).toBeNull(); // not for VoiceOver
    expect(screen.getByText("3 new", hidden)).toBeTruthy();
    expect(screen.getByTestId("chip", hidden).props.pointerEvents).toBe("none");
    React.act(() => finish());
    expect(screen.queryByText("3 new", hidden)).toBeNull();
  });

  it("called back halfway out, it stays", () => {
    const { rerender } = render(chip(true));
    finish();
    rerender(chip(false));
    rerender(chip(true, "4 new"));
    // The leaving animation, cut short by the new one.
    React.act(() => finish(false));
    expect(screen.getByText("4 new")).toBeTruthy();
  });
});
