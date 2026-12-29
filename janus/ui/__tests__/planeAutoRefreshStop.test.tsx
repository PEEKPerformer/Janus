import React from "react";
import { act, fireEvent, screen, within } from "@testing-library/react-native";

import { PlaneModeScreen } from "../screens/PlaneModeScreen";
import {
  maybeAutoPack,
  preemptAutoPack,
  stopAutoPack,
} from "../backgroundPack";
import { setPackPrefs } from "../../app/packPrefs";
import { runPack, type PackDeps, type PackSummary } from "../../app/packer";
import {
  beginPackSession,
  finishPackSession,
  savePackedPost,
  upsertPackedItem,
  type PackStopReason,
} from "../../app/offlinePack";
import {
  __resetPackLock,
  beginPacking,
  getPackState,
  isPackingNow,
} from "../../app/packLock";
import type { SourceKind } from "../../core/ids";
import type { Post } from "../../core/model";
import { AppState } from "react-native";
import {
  makeAdapters,
  mockNavigation,
  mockRoute,
  renderWithAdapters,
} from "./testUtils";

// Rendered outside a navigator: run focus effects like plain effects.
jest.mock("@react-navigation/native", () => {
  const actual = jest.requireActual("@react-navigation/native");
  const { useEffect } = jest.requireActual("react");
  return {
    ...actual,
    useFocusEffect: (cb: () => void | (() => void)) => useEffect(cb, [cb]),
  };
});

// An automatic run (dynamic stopReason) keeps going until it's told to stop;
// a manual run finishes at once. Records why each automatic run stopped.
jest.mock("../../app/packer", () => {
  const actual = jest.requireActual("../../app/packer");
  return { ...actual, runPack: jest.fn() };
});
const runPackMock = runPack as jest.MockedFunction<typeof runPack>;
const EMPTY: PackSummary = {
  total: 0,
  packed: 0,
  partial: 0,
  failed: 0,
  cancelled: false,
  skipped: 0,
  bytes: 0,
  budgetReached: false,
};
let autoStops: PackStopReason[] = [];
const tick = () => new Promise((r) => setTimeout(r, 2));

beforeEach(() => {
  autoStops = [];
  runPackMock.mockReset();
  runPackMock.mockImplementation(async (_scope, deps: PackDeps) => {
    if (typeof deps.stopReason !== "function") return EMPTY;
    while (!deps.shouldStop?.()) await tick();
    autoStops.push(deps.stopReason());
    return { ...EMPTY, cancelled: true, interrupted: deps.stopReason() };
  });
  setPackPrefs({
    readLater: false,
    series: false,
    feedSnapshot: true,
    communities: [],
    includeFrequent: false,
    autoRefresh: "onOpen",
  });
});
afterEach(() => __resetPackLock());

// The screen's on-open refresh stops when the app isn't foregrounded.
const realAppState = AppState.currentState;
beforeAll(() => {
  (AppState as { currentState: string }).currentState = "active";
});
afterAll(() => {
  (AppState as { currentState: string }).currentState = realAppState;
});

/** A stale, completed pack — the on-open refresh fires. */
const seedStalePack = () => {
  const t0 = Date.now() - 8 * 3600_000;
  beginPackSession(t0);
  savePackedPost({ id: "p1", title: "T" } as unknown as Post);
  upsertPackedItem({
    id: "p1",
    title: "T",
    community: "r/x",
    source: "reddit",
    commentCount: 1,
    origin: "feed",
    status: "packed",
    packedAt: t0,
  });
  finishPackSession(t0, { complete: true });
};

const autoDeps = () => {
  const adapters = makeAdapters();
  return {
    adapters,
    adapterForEntity: (e: { source: SourceKind }) => adapters[e.source]!,
    settings: {} as never,
    shouldStop: () => false,
  };
};

describe("automatic refresh: stoppable, never blocking a manual pack", () => {
  it("Stop ends the automatic refresh as 'stopped' and frees the slot", async () => {
    seedStalePack();
    const run = maybeAutoPack(autoDeps());
    await act(tick);
    expect(getPackState()).toMatchObject({
      packing: true,
      source: "background",
    });
    expect(stopAutoPack()).toBe(true);
    await run;
    expect(autoStops).toEqual(["stopped"]);
    expect(isPackingNow()).toBe(false);
  });

  it("leaving the app is still recorded as 'background' (continued on return)", async () => {
    seedStalePack();
    let away = false;
    const run = maybeAutoPack({ ...autoDeps(), shouldStop: () => away });
    await tick();
    away = true;
    await run;
    expect(autoStops).toEqual(["background"]);
  });

  it("stopAutoPack never touches a manual pack", () => {
    beginPacking("manual");
    expect(stopAutoPack()).toBe(false);
  });

  it("preemptAutoPack stops the refresh and resolves once the slot is free", async () => {
    seedStalePack();
    const run = maybeAutoPack(autoDeps());
    await tick();
    expect(await preemptAutoPack()).toBe(true);
    await run;
    expect(isPackingNow()).toBe(false);
    expect(beginPacking("manual")).toBe(true);
    // A manual pack holding the slot isn't preempted.
    expect(await preemptAutoPack(10)).toBe(false);
  });

  it("the screen offers Stop on the refresh banner, and 'Pack for my flight' stays usable", async () => {
    seedStalePack();
    renderWithAdapters(
      <PlaneModeScreen
        navigation={mockNavigation as never}
        route={mockRoute() as never}
      />,
    );
    await act(async () => {
      await tick();
    });
    // The on-open refresh is running (quiet banner, not the takeover).
    const banner = screen.getByTestId("pack-refreshing");
    expect(
      screen.getByTestId("pack-smart").props.accessibilityState?.disabled,
    ).toBe(false);
    await act(async () => {
      fireEvent.press(within(banner).getByText("Stop"));
      await tick();
      await tick();
    });
    expect(autoStops).toEqual(["stopped"]);
    expect(screen.queryByTestId("pack-refreshing")).toBeNull();
  });

  it("pressing 'Pack for my flight' mid-refresh hands the slot to the manual pack", async () => {
    seedStalePack();
    renderWithAdapters(
      <PlaneModeScreen
        navigation={mockNavigation as never}
        route={mockRoute() as never}
      />,
    );
    await act(async () => {
      await tick();
    });
    expect(getPackState().source).toBe("background");
    await act(async () => {
      fireEvent.press(screen.getByTestId("pack-smart"));
      for (let i = 0; i < 10; i++) await tick();
    });
    // The automatic run stopped; a manual run followed it.
    expect(autoStops).toEqual(["stopped"]);
    expect(runPackMock).toHaveBeenCalledTimes(2);
    expect(runPackMock.mock.calls[1][1].stopReason).toBe("stopped");
    expect(isPackingNow()).toBe(false);
  });
});
