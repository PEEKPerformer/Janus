import React from "react";
import { AccessibilityInfo, StyleSheet, Text } from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import * as expoGlass from "expo-glass-effect";

import { __resetGlass, Glass } from "../components/Glass";
import {
  applyOverrides,
  contrastRatio,
  palettes,
  ThemeProvider,
  type Palette,
} from "../theme";
import { ComposeFab } from "../screens/feed/ComposeFab";
import { NewPostsPill } from "../screens/feed/NewPostsPill";
import { JumpFab } from "../screens/post/JumpFab";

const available = expoGlass.isLiquidGlassAvailable as jest.Mock;
const hasApi = expoGlass.isGlassEffectAPIAvailable as jest.Mock;
const reduced = AccessibilityInfo.isReduceTransparencyEnabled as jest.Mock;

const surface = () => screen.getByTestId("surface").props;
const fillOf = () => StyleSheet.flatten(surface().style).backgroundColor;

function phone(over: { glass?: boolean; api?: boolean; reduce?: boolean }) {
  __resetGlass();
  available.mockImplementation(() => over.glass ?? true);
  hasApi.mockImplementation(() => over.api ?? true);
  reduced.mockImplementation(async () => over.reduce ?? false);
}

async function show(ui: React.ReactElement) {
  render(ui);
  await act(async () => {});
}

afterEach(() => {
  available.mockImplementation(() => false);
  hasApi.mockImplementation(() => false);
  __resetGlass();
});

const button = (
  <Glass fill="#5a48d6" prominent testID="surface">
    <Text>ink</Text>
  </Glass>
);

describe("Glass", () => {
  it("is glass in the app's own scheme, tinted when it's a call to action", async () => {
    phone({});
    await show(
      <ThemeProvider appearance="light" fontScale={1}>
        {button}
      </ThemeProvider>,
    );
    expect(surface()).toMatchObject({
      colorScheme: "light",
      tintColor: "#5a48d6",
    });
    screen.unmount();
    await show(
      <Glass fill="#5a48d6" testID="surface">
        <Text>ink</Text>
      </Glass>,
    );
    expect(surface().tintColor).toBeUndefined();
  });

  it.each([
    ["before iOS 26", { glass: false }],
    ["on a beta without the API", { api: false }],
    ["under Reduce Transparency", { reduce: true }],
  ])("is the plain solid fill %s", async (_when, over) => {
    phone(over);
    await show(button);
    expect(fillOf()).toBe("#5a48d6");
    expect(surface().colorScheme).toBeUndefined();
  });

  it("is the plain fill in a build without the native half", async () => {
    phone({});
    available.mockImplementation(() => {
      throw new Error("Cannot find native module 'ExpoGlassEffect'");
    });
    await show(button);
    expect(fillOf()).toBe("#5a48d6");
  });

  it("follows Reduce Transparency being turned on while it's up", async () => {
    const listen = jest.spyOn(AccessibilityInfo, "addEventListener");
    phone({});
    await show(button);
    expect(fillOf()).not.toBe("#5a48d6");
    const [, changed] = listen.mock.calls.find(
      ([name]) => (name as string) === "reduceTransparencyChanged",
    )!;
    act(() => (changed as unknown as (on: boolean) => void)(true));
    expect(fillOf()).toBe("#5a48d6");
    listen.mockRestore();
  });
});

describe("the floating controls, as glass", () => {
  /** An rgba() wash over an opaque backdrop. */
  const over = (rgba: string, backdrop: number) => {
    const [r, g, b, a] = rgba.match(/[\d.]+/g)!.map(Number);
    const mix = (c: number) => Math.round(c * a + backdrop * (1 - a));
    return `#${[r, g, b].map((c) => mix(c).toString(16).padStart(2, "0")).join("")}`;
  };
  const themes: [string, Palette, object][] = [
    ["light", palettes.light, { appearance: "light" }],
    ["dark", palettes.dark, { appearance: "dark" }],
    [
      "OLED",
      applyOverrides(palettes.dark, "dark", undefined, true),
      { appearance: "dark", oledBlack: true },
    ],
  ];

  // Whatever scrolls underneath, and whatever the glass makes of it, the wash
  // alone keeps the glyph readable.
  it.each(themes)("stay readable in %s", async (_name, c, props) => {
    phone({});
    await show(
      <ThemeProvider appearance="dark" fontScale={1} {...props}>
        <ComposeFab bottom={0} onPress={() => {}} />
        <JumpFab bottom={0} onNext={() => {}} onPrev={() => {}} />
        <NewPostsPill count={3} onPress={() => {}} />
      </ThemeProvider>,
    );
    const wash = (testID: string) => {
      const [glass] = screen
        .getByTestId(testID)
        .findAll((n: any) => n.props.colorScheme !== undefined);
      return StyleSheet.flatten(glass.props.style).backgroundColor as string;
    };
    for (const [id, ink] of [
      ["feed-compose", c.onAccent],
      ["feed-new-posts", c.onAccent],
      ["jump-fab", c.text],
    ])
      for (const backdrop of [0, 255])
        expect(
          contrastRatio(ink, over(wash(id), backdrop)),
        ).toBeGreaterThanOrEqual(3);
  });

  it("still do their job", async () => {
    phone({});
    const pressed = jest.fn();
    await show(
      <>
        <ComposeFab bottom={0} onPress={() => pressed("compose")} />
        <JumpFab
          bottom={0}
          onNext={() => pressed("next")}
          onPrev={() => pressed("prev")}
        />
      </>,
    );
    fireEvent.press(screen.getByTestId("feed-compose"));
    fireEvent.press(screen.getByTestId("jump-fab"));
    fireEvent(screen.getByTestId("jump-fab"), "longPress");
    expect(pressed.mock.calls.flat()).toEqual(["compose", "next", "prev"]);
  });
});
