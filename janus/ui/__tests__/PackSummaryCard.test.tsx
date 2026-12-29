import React from "react";
import { render, screen } from "@testing-library/react-native";

import { PackSummaryCard } from "../screens/plane/PackSummaryCard";
import type { PackSession, PackStats } from "../../app/offlinePack";
import { ThemeProvider } from "../theme";

const card = (over: Partial<React.ComponentProps<typeof PackSummaryCard>>) => (
  <ThemeProvider appearance="dark" fontScale={1}>
    <PackSummaryCard
      packedAt={Date.now()}
      stats={{ threads: 6, images: 5, bytes: 3e6 } as unknown as PackStats}
      freshness={"unfinished" as never}
      openSession={{ reason: "background" } as unknown as PackSession}
      offline={false}
      busy={false}
      onContinue={() => {}}
      onRefresh={() => {}}
      {...over}
    />
  </ThemeProvider>
);

it("offers to finish a pack that was cut off", () => {
  render(card({}));
  expect(screen.getByText(/stopped before it finished/)).toBeTruthy();
  expect(screen.getByTestId("pack-continue")).toBeTruthy();
});

it("doesn't call it stopped while the automatic refresh is at it", () => {
  render(card({ refreshing: true }));
  expect(screen.queryByText(/stopped before it finished/)).toBeNull();
  expect(screen.queryByTestId("pack-continue")).toBeNull();
  expect(screen.queryByTestId("pack-refresh")).toBeNull();
  expect(screen.getByText("Refreshing")).toBeTruthy();
});
