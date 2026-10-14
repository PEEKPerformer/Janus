import React from "react";
import { act, screen } from "@testing-library/react-native";

import {
  budgetDetailLabel,
  budgetDiagnostics,
  budgetValueLabel,
} from "../requestBudgetStatus";
import { budgetFor, type BudgetStatus } from "../../core/requestBudget";
import { AboutPage } from "../screens/settings/AboutPage";
import { mockNavigation, renderWithAdapters } from "./testUtils";

const status = (over: Partial<BudgetStatus> = {}): BudgetStatus => ({
  label: "Reddit",
  limit: 100,
  remaining: 58,
  used: 42,
  resetInSeconds: 185,
  fromHeaders: true,
  inFlight: 0,
  queued: { interactive: 0, visible: 0, background: 0 },
  pausedForSeconds: 0,
  healthy: true,
  sent: 42,
  deferred: 0,
  coalesced: 0,
  rateLimited: 0,
  ...over,
});

describe("request budget status labels", () => {
  it("reads like 'Reddit requests: 42/100 this window'", () => {
    expect(budgetValueLabel(status())).toBe("42/100 this window");
    expect(budgetValueLabel(status({ fromHeaders: false }))).toBe(
      "≈42/100 this window",
    );
  });

  it("details the reset, queue and drops — or the 429 pause", () => {
    expect(budgetDetailLabel(status())).toBe("Resets in 3 m 5 s");
    expect(
      budgetDetailLabel(
        status({
          inFlight: 2,
          queued: { interactive: 1, visible: 0, background: 3 },
          deferred: 5,
          coalesced: 7,
          healthy: false,
        }),
      ),
    ).toBe(
      "Resets in 3 m 5 s · 2 in flight · 4 queued · 5 deferred · 7 shared · background work held",
    );
    expect(budgetDetailLabel(status({ pausedForSeconds: 40 }))).toBe(
      "Rate limited — background paused 40 s",
    );
  });

  it("copies a one-line diagnostic", () => {
    expect(budgetDiagnostics("reddit", status({ rateLimited: 1 }))).toBe(
      "reddit: 42/100, remaining 58, reset 185s, headers, paused 0s, sent 42, deferred 0, shared 0, 429s 1",
    );
  });
});

describe("Settings → About → Network", () => {
  it("is hidden until a server has been talked to", () => {
    renderWithAdapters(<AboutPage navigation={mockNavigation as never} />);
    expect(screen.queryByText("Reddit requests")).toBeNull();
  });

  it("shows each origin's window", async () => {
    const b = budgetFor("reddit", { label: "Reddit" });
    b.observe({ used: 42, remaining: 58, resetSeconds: 300 });
    renderWithAdapters(<AboutPage navigation={mockNavigation as never} />);
    expect(screen.getByText("Reddit requests")).toBeTruthy();
    expect(screen.getByText("42/100 this window")).toBeTruthy();
    // Live: a 429 shows up without leaving the page.
    await act(async () => {
      b.noteRateLimited(60_000);
    });
    expect(
      screen.getByText("Rate limited — background paused 1 m"),
    ).toBeTruthy();
  });
});
