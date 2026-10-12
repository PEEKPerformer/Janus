import React from "react";
import { render, screen } from "@testing-library/react-native";
import { JText } from "../components/JText";
import { palettes } from "../theme";

const flat = (style: unknown) =>
  Object.assign({}, ...[style].flat(3).filter(Boolean));

describe("JText", () => {
  it("applies the variant's Dynamic Type cap, overridable", () => {
    render(
      <>
        <JText variant="micro">badge</JText>
        <JText variant="body">body</JText>
        <JText variant="title" maxScale={1.3}>
          chrome
        </JText>
      </>,
    );
    expect(screen.getByText("badge").props.maxFontSizeMultiplier).toBe(1.2);
    expect(
      screen.getByText("body").props.maxFontSizeMultiplier,
    ).toBeUndefined();
    expect(screen.getByText("chrome").props.maxFontSizeMultiplier).toBe(1.3);
  });

  it("tone=accent uses the contrast-safe accentText", () => {
    render(<JText tone="accent">link</JText>);
    const color = flat(screen.getByText("link").props.style).color;
    expect([palettes.dark.accentText, palettes.light.accentText]).toContain(
      color,
    );
  });
});
