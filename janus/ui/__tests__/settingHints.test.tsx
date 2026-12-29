import React from "react";
import { render, screen } from "@testing-library/react-native";

import { ListRow } from "../components/ListRow";
import { ToggleRow } from "../components/SettingRows";
import { ThemeProvider } from "../theme";

const LONG =
  "Keep NSFW communities out of the sidebar's Frequent list and Plane Mode's auto picks. Pinned communities still show.";

it("a setting's explanation is shown whole; a list row's preview isn't", () => {
  render(
    <ThemeProvider appearance="dark" fontScale={1}>
      <ToggleRow label="Setting" hint={LONG} value onChange={() => {}} />
      <ListRow title="Row" subtitle="A preview" />
    </ThemeProvider>,
  );
  expect(screen.getByText(LONG).props.numberOfLines).toBe(0);
  expect(screen.getByText("A preview").props.numberOfLines).toBe(2);
});
