/**
 * QA (demo DM thread): inline code and links in YOUR bubble were drawn in the
 * accent colour on the accent fill — unreadable. `onAccent` inks them.
 */
import React from "react";
import { StyleSheet } from "react-native";
import { render, screen } from "@testing-library/react-native";
import { Markdown } from "../components/Markdown";

const colorOf = (text: string) =>
  StyleSheet.flatten(screen.getByText(text).props.style).color;

describe("Markdown on an accent fill", () => {
  const src = "Try `code` and [a link](https://example.com)\n\n> quoted";

  it("default: code and links use the accent text colour", () => {
    render(<Markdown source={src} />);
    expect(colorOf("code")).not.toBe("#ffffff");
    expect(colorOf("a link")).toBe(colorOf("code"));
  });

  it("onAccent: code, links and quotes take the onAccent ink", () => {
    render(<Markdown source={src} color="#ffffff" onAccent />);
    expect(colorOf("code")).toBe("#ffffff");
    expect(colorOf("a link")).toBe("#ffffff");
    expect(colorOf("quoted")).toBe("#ffffff");
  });

  it("a fenced code block keeps readable ink on its own panel", () => {
    render(<Markdown source={"```\nnpm test\n```"} onAccent />);
    expect(colorOf("npm test")).not.toBe("#ffffff");
  });
});

describe("Markdown clamped preview (Messages list)", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { flattenForPreview } = require("../components/Markdown");

  it("drops block markers instead of showing a literal '>' mid-line", () => {
    expect(
      flattenForPreview("does it keep `code` and\n\n> quotes\n\nintact?"),
    ).toBe("does it keep `code` and quotes intact?");
    expect(flattenForPreview("# Title\n- one\n- two\n1. three")).toBe(
      "Title one two three",
    );
    expect(flattenForPreview("```\nnpm test\n```")).toBe("npm test");
    // Mid-line ">" (e.g. "a > b") is left alone.
    expect(flattenForPreview("a > b")).toBe("a > b");
  });

  it("renders the flattened text when clamped", () => {
    render(<Markdown source={"hi\n\n> quoted"} numberOfLines={2} />);
    expect(screen.queryByText(/>/)).toBeNull();
  });
});
