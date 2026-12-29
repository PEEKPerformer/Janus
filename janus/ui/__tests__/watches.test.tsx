import React from "react";
import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import {
  NavigationContainer,
  createNavigationContainerRef,
} from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";

import { WatchesScreen } from "../screens/WatchesScreen";
import { WatchResultsScreen } from "../screens/WatchResultsScreen";
import { ToastProvider } from "../components/Toast";
import { SettingsProvider } from "../SettingsContext";
import { DEFAULT_SETTINGS } from "../../app/settingsStore";
import { NetworkError } from "../../core/errors";
import {
  __resetSavedSearches,
  addSearch,
  getSearch,
  markChecked,
} from "../../app/savedSearches";
import { mapLemmyPost } from "../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../sources/lemmy/__fixtures__/lemmySamples";
import {
  makeAdapters,
  mockNavigation,
  mockRoute,
  renderWithAdapters,
} from "./testUtils";

const [first] = lemmyListFixture.posts.map((pv: unknown) =>
  mapLemmyPost(pv, "lemmy.world"),
);
const MADE = 1_000_000;
const old = { ...first, title: "Posted before", createdAt: MADE - 1 };
const fresh = {
  ...first,
  id: `${first.id}9`,
  dedupKey: "fresh",
  title: "Posted since",
  createdAt: MADE + 1,
} as typeof first;

const navigation = mockNavigation as any;
const list = (adapters: ReturnType<typeof makeAdapters>) =>
  renderWithAdapters(
    <NavigationContainer>
      <WatchesScreen navigation={navigation} route={mockRoute() as any} />
    </NavigationContainer>,
    { adapters, initialScope: "all" },
  );
const results = (id: string, adapters: ReturnType<typeof makeAdapters>) =>
  renderWithAdapters(
    <ToastProvider>
      <WatchResultsScreen
        navigation={navigation}
        route={mockRoute({ id }) as any}
      />
    </ToastProvider>,
    { adapters, initialScope: "all" },
  );

const answers = (items: unknown[]) => ({
  search: jest.fn(async () => ({ items })) as any,
});
const refuses = () => ({
  search: jest.fn(async () => {
    throw new NetworkError("down");
  }) as any,
});

beforeEach(() => {
  __resetSavedSearches();
  jest.clearAllMocks();
});
afterAll(() => __resetSavedSearches());

describe("WatchesScreen", () => {
  it("counts only what was posted since the watch was made", async () => {
    addSearch({ query: "cats", source: "lemmy" }, MADE);
    list(makeAdapters({ lemmy: answers([fresh, old]) }));
    expect(await screen.findByText("1 new")).toBeTruthy();
  });

  it("a check that failed says so instead of showing a tick", async () => {
    addSearch({ query: "cats", source: "all" }, MADE);
    list(makeAdapters({ lemmy: refuses(), reddit: refuses() }));
    expect(await screen.findByText(/couldn't check$/)).toBeTruthy();
    expect(
      screen.getByLabelText(/^Watch for cats, couldn't check,/),
    ).toBeTruthy();
  });

  it("asks Hacker News too, and says so, while it's on", async () => {
    addSearch({ query: "cats", source: "all" }, MADE);
    const story = { ...fresh, id: "hn:news.ycombinator.com:post:7" };
    list(
      makeAdapters({
        lemmy: answers([old]),
        reddit: answers([]),
        hn: answers([story]),
      }),
    );
    expect(await screen.findByText("1 new")).toBeTruthy();
    expect(screen.getByText(/^Reddit \+ Lemmy \+ HN ·/)).toBeTruthy();
  });

  it("names the source that didn't answer when the other did", async () => {
    addSearch({ query: "cats", source: "all" }, MADE);
    list(makeAdapters({ lemmy: answers([old]), reddit: refuses() }));
    expect(await screen.findByText(/couldn't check Reddit$/)).toBeTruthy();
  });
});

describe("WatchesScreen polling", () => {
  it("coming back while a search is still out doesn't send it again", async () => {
    addSearch({ query: "cats", source: "lemmy" }, MADE);
    let answer!: (v: { items: unknown[] }) => void;
    const search = jest.fn(() => new Promise((r) => (answer = r as any)));
    const Stack = createNativeStackNavigator();
    const ref = createNavigationContainerRef<any>();
    renderWithAdapters(
      <NavigationContainer ref={ref}>
        <Stack.Navigator>
          <Stack.Screen name="Watches" component={WatchesScreen as any} />
          <Stack.Screen name="Else">{() => null}</Stack.Screen>
        </Stack.Navigator>
      </NavigationContainer>,
      {
        adapters: makeAdapters({ lemmy: { search } as any }),
        initialScope: "all",
      },
    );
    await waitFor(() => expect(search).toHaveBeenCalledTimes(1));
    act(() => ref.navigate("Else"));
    await act(async () => ref.goBack());
    expect(search).toHaveBeenCalledTimes(1);
    // Still at it, and it says so.
    expect(screen.getByLabelText("Checking watches")).toBeTruthy();
    await act(async () => answer({ items: [fresh, old] }));
    expect(screen.getByText("1 new")).toBeTruthy();
    expect(screen.getByLabelText("Refresh watches")).toBeTruthy();
  });

  it("coming straight back re-counts without searching again; Refresh does", async () => {
    const w = addSearch({ query: "cats", source: "lemmy" }, MADE);
    const lemmy = answers([fresh, old]);
    const Stack = createNativeStackNavigator();
    const ref = createNavigationContainerRef<any>();
    renderWithAdapters(
      <NavigationContainer ref={ref}>
        <Stack.Navigator>
          <Stack.Screen name="Watches" component={WatchesScreen as any} />
          <Stack.Screen name="Else">{() => null}</Stack.Screen>
        </Stack.Navigator>
      </NavigationContainer>,
      { adapters: makeAdapters({ lemmy }), initialScope: "all" },
    );
    expect(await screen.findByText("1 new")).toBeTruthy();
    act(() => ref.navigate("Else"));
    markChecked(w.id, [fresh.id]);
    await act(async () => ref.goBack());
    expect(screen.queryByText("1 new")).toBeNull();
    expect(lemmy.search).toHaveBeenCalledTimes(1);
    fireEvent.press(screen.getByLabelText("Refresh watches"));
    await waitFor(() => expect(lemmy.search).toHaveBeenCalledTimes(2));
    await screen.findByLabelText("Refresh watches");
  });
});

describe("watches and your filters", () => {
  const muted = {
    ...DEFAULT_SETTINGS,
    filters: { ...DEFAULT_SETTINGS.filters, keywords: ["since"] },
  };
  const withSettings = (ui: React.ReactElement) => (
    <SettingsProvider initial={muted}>
      <NavigationContainer>{ui}</NavigationContainer>
    </SettingsProvider>
  );

  it("a filtered post isn't news, and the results say what's left out", async () => {
    const w = addSearch({ query: "cats", source: "lemmy" }, MADE);
    const adapters = makeAdapters({ lemmy: answers([fresh, old]) });
    const view = renderWithAdapters(
      withSettings(
        <WatchesScreen navigation={navigation} route={mockRoute() as any} />,
      ),
      { adapters },
    );
    await waitFor(() => expect(adapters.lemmy.search).toHaveBeenCalled());
    expect(await screen.findByLabelText("Refresh watches")).toBeTruthy();
    expect(screen.queryByText("1 new")).toBeNull();
    view.unmount();

    renderWithAdapters(
      withSettings(
        <WatchResultsScreen
          navigation={navigation}
          route={mockRoute({ id: w.id }) as any}
        />,
      ),
      { adapters },
    );
    fireEvent.press(await screen.findByText("1 post hidden by your filters"));
    expect(navigation.navigate).toHaveBeenCalledWith("SettingsPage", {
      page: "filters",
    });
    expect(screen.queryByText("Posted since")).toBeNull();
    expect(screen.getByText("Posted before")).toBeTruthy();
  });
});

describe("WatchResultsScreen", () => {
  it("tags only news as NEW", async () => {
    const w = addSearch({ query: "cats", source: "lemmy" }, MADE);
    results(w.id, makeAdapters({ lemmy: answers([fresh, old]) }));
    expect(await screen.findByText("Posted before")).toBeTruthy();
    expect(screen.getAllByText("NEW")).toHaveLength(1);
    expect(screen.getByText("1 new since last check")).toBeTruthy();
  });

  it("a failed check offers Retry and isn't recorded as a check", async () => {
    const w = addSearch({ query: "cats", source: "all" }, MADE);
    results(w.id, makeAdapters({ lemmy: refuses(), reddit: refuses() }));
    expect(await screen.findByText("Couldn't run this search")).toBeTruthy();
    expect(screen.getByLabelText("Retry")).toBeTruthy();
    expect(screen.queryByText("no new results")).toBeNull();
    expect(getSearch(w.id)?.lastCheckedAt).toBe(MADE);
  });

  it("shows the source that answered and names the one that didn't", async () => {
    const w = addSearch({ query: "cats", source: "all" }, MADE);
    const reddit = refuses();
    results(w.id, makeAdapters({ lemmy: answers([old]), reddit }));
    expect(
      await screen.findByText("Reddit isn't responding. Showing Lemmy only."),
    ).toBeTruthy();
    expect(screen.getByText("Posted before")).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(reddit.search).toHaveBeenCalledTimes(2));
    await screen.findByText("Posted before");
  });
});
