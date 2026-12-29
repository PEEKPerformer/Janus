/**
 * Settings search takes you to a row. This renders every page it can open and
 * checks that each entry names something there: a renamed or removed row used
 * to leave its entry opening a page with nothing pointed out.
 */
import React from "react";
import { act, render } from "@testing-library/react-native";

import { AdapterProvider } from "../AdapterContext";
import { SettingsProvider } from "../SettingsContext";
import { AccountManager } from "../../app/AccountManager";
import { DEFAULT_SETTINGS } from "../../app/settingsStore";
import { setPangramState } from "../../app/pangramModel";
import {
  SETTINGS_INDEX,
  SETTINGS_PAGES,
  entryHighlight,
  entryLocation,
  searchSettings,
  type SettingsIndexEntry,
} from "../settingsIndex";
import { SettingsPageScreen } from "../screens/settings/SettingsPageScreen";
import { ADVANCED_ROWS, AiLensScreen } from "../screens/AiLensScreen";
import { PlaneModeScreen } from "../screens/PlaneModeScreen";
import { makeAdapters, mockNavigation, mockRoute } from "./testUtils";

const mockTitles = new Set<string>();
jest.mock("../components/settingsHighlight", () => {
  const actual = jest.requireActual("../components/settingsHighlight");
  return {
    ...actual,
    // Everything that can be pointed out asks through this hook.
    useSettingsHighlight: (title?: string) => {
      if (title) mockTitles.add(actual.normalizeHighlight(title));
      return actual.useSettingsHighlight(title);
    },
  };
});
// Rendered outside a navigator: run focus effects like plain effects.
jest.mock("@react-navigation/native", () => {
  const actual = jest.requireActual("@react-navigation/native");
  const { useEffect } = jest.requireActual("react");
  return {
    ...actual,
    useFocusEffect: (cb: () => void | (() => void)) => useEffect(cb, [cb]),
  };
});

async function titlesOn(ui: React.ReactElement): Promise<Set<string>> {
  mockTitles.clear();
  const r = render(
    <AdapterProvider manager={AccountManager.fromAdapters(makeAdapters())}>
      <SettingsProvider initial={DEFAULT_SETTINGS}>{ui}</SettingsProvider>
    </AdapterProvider>,
  );
  await act(async () => {});
  r.unmount();
  return new Set(mockTitles);
}

const key = (e: SettingsIndexEntry) => entryHighlight(e).toLowerCase();
const nav = mockNavigation as never;

const pages = [
  ...new Set(
    SETTINGS_INDEX.filter((e) => !e.route && e.page !== "root").map(
      (e) => e.page,
    ),
  ),
] as (keyof typeof SETTINGS_PAGES)[];

describe("every search result has a row to land on", () => {
  it.each(pages)("%s", async (page) => {
    const titles = await titlesOn(
      <SettingsPageScreen
        navigation={nav}
        route={{ key: "k", name: "SettingsPage", params: { page } }}
      />,
    );
    const missing = SETTINGS_INDEX.filter(
      (e) =>
        !e.route &&
        e.page === page &&
        !e.padOnly &&
        // The result is the page itself.
        e.label !== SETTINGS_PAGES[page].title &&
        !titles.has(key(e)),
    );
    expect(missing.map((e) => e.id)).toEqual([]);
  });

  const inRoute = (route: string) =>
    SETTINGS_INDEX.filter(
      (e) => e.route === route && e.label !== entryLocation(e),
    );

  it("Plane Mode", async () => {
    const titles = await titlesOn(
      <PlaneModeScreen navigation={nav} route={mockRoute() as never} />,
    );
    const entries = inRoute("PlaneMode");
    expect(entries.length).toBeGreaterThan(5);
    expect(entries.filter((e) => !titles.has(key(e))).map((e) => e.id)).toEqual(
      [],
    );
  });

  it("AI Lens, unfolding Advanced for what's in there", async () => {
    setPangramState({ phase: "ready", sha: "abc1234def", numLabels: 4 });
    for (const e of inRoute("AiLens")) {
      const titles = await titlesOn(
        <AiLensScreen
          navigation={nav}
          route={mockRoute({ highlight: entryHighlight(e) }) as never}
        />,
      );
      expect([e.id, titles.has(key(e))]).toEqual([e.id, true]);
    }
    expect(ADVANCED_ROWS.length).toBeGreaterThan(0);
  });
});

describe("settings that search used to miss", () => {
  it.each([
    ["cellular", "plane.cellular"],
    ["thread lines", "comments.threadLines"],
    ["routing", "about.routing"],
    ["bug", "about.report"],
    ["action bar", "comments.actionBar"],
    ["repeat ai", "ai.autoMute"],
  ])("%s", (query, id) => {
    expect(searchSettings(query)[0].id).toBe(id);
  });

  it("storage finds every place that frees some", () => {
    expect(searchSettings("storage").map((e) => e.id)).toEqual(
      expect.arrayContaining([
        "privacy.imageCache",
        "privacy.clearBrowsing",
        "plane.maxSize",
        "ai.deleteModel",
      ]),
    );
  });
});
