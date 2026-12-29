import React from "react";
import { AppState, Appearance, Text } from "react-native";
import { act, render, screen } from "@testing-library/react-native";

import {
  __resetAppearance,
  applyAppearance,
  useAppliedAppearance,
  useSystemScheme,
} from "../systemScheme";

/** React Native's Appearance as it behaves on iOS (see Appearance.js). */
let value: string;
let listeners: (() => void)[] = [];
let mockValue = () => value;
const mockSubscribe = (fn: () => void) => {
  listeners.push(fn);
  return () => {
    listeners = listeners.filter((l) => l !== fn);
  };
};
jest.mock("react-native/Libraries/Utilities/useColorScheme", () => {
  const { useSyncExternalStore } = jest.requireActual("react");
  const useScheme = () =>
    useSyncExternalStore(mockSubscribe, () => mockValue());
  return { __esModule: true, default: useScheme };
});

let set: jest.SpyInstance;
beforeEach(() => {
  __resetAppearance();
  mockValue = () => value;
  // The given value is stored; a change is only reported when iOS sees one.
  set = jest
    .spyOn(Appearance, "setColorScheme")
    .mockImplementation((v) => void (value = v as string));
});
afterEach(() => set.mockRestore());

const iosChanges = (to: string) =>
  act(() => {
    value = to;
    listeners.forEach((l) => l());
  });

function Shown() {
  return <Text>{useSystemScheme()}</Text>;
}

describe("applyAppearance", () => {
  it("forces the window's scheme once per change", () => {
    value = "light";
    applyAppearance("dark");
    applyAppearance("dark");
    expect(set.mock.calls).toEqual([["dark"]]);
  });

  it("leaves a window that follows iOS alone", () => {
    value = "light";
    applyAppearance("system");
    expect(set).not.toHaveBeenCalled();
  });
});

describe("useAppliedAppearance", () => {
  function Applied({ appearance }: { appearance: "dark" | "system" }) {
    useAppliedAppearance(appearance);
    return null;
  }

  it("tells a window iOS made anew while Janus was away", () => {
    let onChange: (s: string) => void = () => {};
    const listen = jest
      .spyOn(AppState, "addEventListener")
      .mockImplementation((_type, fn) => {
        onChange = fn as never;
        return { remove: () => {} } as never;
      });
    value = "light";
    const r = render(<Applied appearance="dark" />);
    onChange("background");
    expect(set.mock.calls).toEqual([["dark"]]);
    onChange("active");
    expect(set.mock.calls).toEqual([["dark"], ["dark"]]);
    // Following iOS, a new window already does that by itself.
    r.rerender(<Applied appearance="system" />);
    set.mockClear();
    onChange("active");
    expect(set).not.toHaveBeenCalled();
    listen.mockRestore();
  });
});

describe("useSystemScheme after an override is undone", () => {
  it("light phone, Light then System: stays light though nothing changes", () => {
    value = "light";
    applyAppearance("light");
    applyAppearance("system");
    expect(set).toHaveBeenLastCalledWith("unspecified");
    render(<Shown />);
    expect(screen.getByText("light")).toBeTruthy();
  });

  it("dark phone, Light then System: goes dark when iOS says so", () => {
    value = "dark";
    applyAppearance("light");
    applyAppearance("system");
    render(<Shown />);
    iosChanges("dark");
    expect(screen.getByText("dark")).toBeTruthy();
  });
});
