import React from "react";
import { render, fireEvent, screen } from "@testing-library/react-native";
import { SectionHeader } from "../components/SectionHeader";

describe("SectionHeader", () => {
  it("renders its title as an accessibility header (uppercased visually only)", () => {
    render(<SectionHeader title="Your communities" />);
    const h = screen.getByRole("header", { name: "Your communities" });
    const s = Object.assign({}, ...[h.props.style].flat(3));
    expect(s.textTransform).toBe("uppercase");
  });

  it("renders an optional trailing action", () => {
    const onPress = jest.fn();
    render(
      <SectionHeader title="Pinned" action={{ label: "Edit", onPress }} />,
    );
    fireEvent.press(screen.getByRole("button", { name: "Edit" }));
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});
