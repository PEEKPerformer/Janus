import React from "react";
import { act, fireEvent, screen } from "@testing-library/react-native";

import { PlaneModeScreen } from "../screens/PlaneModeScreen";
import { maybeAutoPack } from "../backgroundPack";
import { getPackPrefs, setPackPrefs } from "../../app/packPrefs";
import {
  pinCommunity,
  recordCommunityVisit,
  type VisitInput,
} from "../../app/communityAffinity";
import { runPack, type PackScope } from "../../app/packer";
import {
  beginPackSession,
  finishPackSession,
  savePackedPost,
  upsertPackedItem,
} from "../../app/offlinePack";
import { __resetPackLock } from "../../app/packLock";
import type { Post } from "../../core/model";
import {
  makeAdapters,
  mockNavigation,
  mockRoute,
  renderWithAdapters,
} from "./testUtils";

const mockSecure = new Map<string, string>();
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async (k: string) => mockSecure.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => {
    mockSecure.set(k, v);
  }),
  deleteItemAsync: jest.fn(async (k: string) => {
    mockSecure.delete(k);
  }),
}));

// Run focus effects like plain effects (rendered outside a navigator).
jest.mock("@react-navigation/native", () => {
  const actual = jest.requireActual("@react-navigation/native");
  const { useEffect } = jest.requireActual("react");
  return {
    ...actual,
    useFocusEffect: (cb: () => void | (() => void)) => useEffect(cb, [cb]),
  };
});

// Capture what each pack run was asked to do; never touch the network.
jest.mock("../../app/packer", () => {
  const actual = jest.requireActual("../../app/packer");
  return {
    ...actual,
    runPack: jest.fn(async () => ({
      total: 0,
      packed: 0,
      partial: 0,
      failed: 0,
      cancelled: false,
      skipped: 0,
      bytes: 0,
      budgetReached: false,
    })),
  };
});
const runPackMock = runPack as jest.MockedFunction<typeof runPack>;
const lastScope = (): PackScope => runPackMock.mock.calls.at(-1)![0];
const scopeIds = () => (lastScope().communities ?? []).map((c) => c.id);

const rid = (name: string) => `reddit:www.reddit.com:community:${name}`;
const input = (name: string): VisitInput => ({
  id: rid(name),
  source: "reddit",
  instance: "www.reddit.com",
  name,
  handle: `r/${name}`,
});
const visit = async (name: string, times: number) => {
  for (let i = 0; i < times; i++)
    await recordCommunityVisit(input(name), Date.now());
};

/** Press, then let the favorites reload it may trigger settle. */
const press = async (el: Parameters<typeof fireEvent.press>[0]) => {
  await act(async () => {
    fireEvent.press(el);
  });
};

const renderScreen = async () => {
  const out = renderWithAdapters(
    <PlaneModeScreen
      navigation={mockNavigation as never}
      route={mockRoute() as never}
    />,
  );
  await act(async () => {});
  return out;
};

/** A stale, interrupted pack so Continue shows and auto-refresh would fire. */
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
  finishPackSession(t0, { complete: false, reason: "stopped" });
};

beforeEach(async () => {
  mockSecure.clear();
  runPackMock.mockClear();
  setPackPrefs({
    readLater: false,
    series: false,
    feedSnapshot: false,
    communities: [],
    communityLimit: 10,
    autoRefresh: "off",
  });
  await visit("pics", 5);
  await visit("linux", 3);
  await pinCommunity(input("cats"), Date.now());
});
afterEach(() => __resetPackLock());

describe("Plane Mode: frequent communities, auto-included", () => {
  it("lists pins and Frequent as tagged auto rows, counted in the estimate", async () => {
    await renderScreen();
    screen.getByText("Communities (3)");
    screen.getByLabelText("r/cats, pinned, added automatically");
    screen.getByLabelText("r/pics, frequent, added automatically");
    screen.getByLabelText("r/linux, frequent, added automatically");
    screen.getByText("Pinned · auto");
    expect(screen.getAllByText("Frequent · auto")).toHaveLength(2);
    screen.getByText(/updates as your reading changes/);
    screen.getByRole("switch", { name: "Include my frequent communities" });
    screen.getByLabelText("Frequent communities: 6");
    // 3 communities × 10 posts.
    expect(screen.getByTestId("pack-start").props.accessibilityLabel).toMatch(
      /about 30 threads/,
    );
  });

  it("excludes one (with VoiceOver hint), then restores it from the footer", async () => {
    await renderScreen();
    const row = screen.getByLabelText("r/pics, frequent, added automatically");
    expect(row.props.accessibilityHint).toBe(
      "Double-tap to leave it out of the pack",
    );
    await press(row);
    expect(getPackPrefs().excludedFrequent).toEqual([rid("pics")]);
    expect(
      screen.queryByLabelText("r/pics, frequent, added automatically"),
    ).toBeNull();
    screen.getByText("Communities (2)");

    await press(screen.getByLabelText("Restore 1 excluded community"));
    expect(getPackPrefs().excludedFrequent).toEqual([]);
    screen.getByLabelText("r/pics, frequent, added automatically");
    expect(screen.queryByTestId("pack-restore-excluded")).toBeNull();
  });

  it("the limit and the master toggle reshape the list", async () => {
    await renderScreen();
    await press(screen.getByLabelText("Frequent communities: 3"));
    expect(getPackPrefs().frequentLimit).toBe(3);
    await press(
      screen.getByRole("switch", { name: "Include my frequent communities" }),
    );
    expect(getPackPrefs().includeFrequent).toBe(false);
    screen.getByText("Communities (0)");
    expect(screen.queryByText("Frequent · auto")).toBeNull();
    expect(screen.queryByLabelText("Frequent communities: 3")).toBeNull();
  });

  it("keeps manual picks first and separate from auto rows", async () => {
    setPackPrefs({
      communities: [{ id: rid("pics"), handle: "r/pics", source: "reddit" }],
    });
    await renderScreen();
    screen.getByLabelText("Remove r/pics from the pack");
    // Already a manual pick: not repeated as an auto row.
    expect(
      screen.queryByLabelText("r/pics, frequent, added automatically"),
    ).toBeNull();
    screen.getByText("Communities (3)");
  });

  it("Pack with these settings packs the resolved list, fresh", async () => {
    setPackPrefs({
      communities: [{ id: rid("m"), handle: "r/m", source: "reddit" }],
    });
    await renderScreen();
    await visit("news", 50); // habits change after the screen loaded
    await press(screen.getByTestId("pack-start"));
    expect(runPackMock).toHaveBeenCalledTimes(1);
    expect(scopeIds()).toEqual([
      rid("m"),
      rid("cats"),
      rid("news"),
      rid("pics"),
      rid("linux"),
    ]);
  });

  it("Continue resolves the list too", async () => {
    seedStalePack();
    await renderScreen();
    await press(screen.getByTestId("pack-continue"));
    expect(runPackMock.mock.calls.at(-1)![1].resume).toBe(true);
    expect(scopeIds()).toEqual([rid("cats"), rid("pics"), rid("linux")]);
  });

  it("the flight plan packs favorites without baking them into manual picks", async () => {
    await renderScreen();
    await press(screen.getByTestId("pack-smart"));
    expect(scopeIds()).toEqual(
      expect.arrayContaining([rid("cats"), rid("pics"), rid("linux")]),
    );
    expect(getPackPrefs().communities).toEqual([]);
  });
});

describe("auto-refresh (maybeAutoPack)", () => {
  it("packs the freshly resolved list, honouring exclusions", async () => {
    seedStalePack();
    setPackPrefs({ autoRefresh: "onOpen", excludedFrequent: [rid("linux")] });
    const adapters = makeAdapters();
    await maybeAutoPack({
      adapters,
      adapterForEntity: (e) => adapters[e.source]!,
      settings: {} as never,
      shouldStop: () => false,
    });
    expect(runPackMock).toHaveBeenCalledTimes(1);
    expect(scopeIds()).toEqual([rid("cats"), rid("pics")]);
  });
});
