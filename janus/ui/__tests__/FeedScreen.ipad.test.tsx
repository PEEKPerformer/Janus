import React from "react";
import { Platform, StyleSheet } from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { FeedScreen } from "../screens/FeedScreen";
import { makeAdapters, mockNavigation, mockRoute, settle } from "./testUtils";
import { AdapterProvider } from "../AdapterContext";
import { SettingsProvider } from "../SettingsContext";
import { DEFAULT_SETTINGS, type JanusSettings } from "../../app/settingsStore";
import { mapLemmyPost } from "../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../sources/lemmy/__fixtures__/lemmySamples";
import { __resetFirstRunForTests, updateFirstRun } from "../../app/firstRun";
import { __resetSplitDetailMemory } from "../screens/feed/useSplitDetail";
import { buildId } from "../../core/ids";

/**
 * iPad layout (I1–I5, I13, I17, A1, A27): the window class decides the
 * columns. The window size is mocked for every useWindowDimensions reader.
 */

const mockWin = { width: 1366, height: 1024, scale: 2, fontScale: 1 };
jest.mock("react-native/Libraries/Utilities/useWindowDimensions", () => ({
  __esModule: true,
  default: () => mockWin,
}));
// The detail pane embeds the real Post screen; a stub keeps this about layout.
jest.mock("../screens/PostScreen", () => {
  const { Text } = jest.requireActual("react-native");
  return {
    PostScreen: ({ route }: any) => (
      <Text testID="embedded-post">{route.params.post.title}</Text>
    ),
  };
});
jest.mock("expo-clipboard", () => ({
  setStringAsync: jest.fn(async () => true),
}));

const posts = lemmyListFixture.posts.map((pv: unknown) =>
  mapLemmyPost(pv, "lemmy.world"),
);

const lemmyUser = {
  id: buildId({
    source: "lemmy",
    instance: "lemmy.world",
    kind: "user",
    nativeId: "alice",
  }),
  source: "lemmy" as const,
  instance: "lemmy.world",
  username: "alice",
  isGuest: false,
};

function setWindow(width: number, height: number, pad: boolean) {
  mockWin.width = width;
  mockWin.height = height;
  jest
    .spyOn(Platform as unknown as { isPad: boolean }, "isPad", "get")
    .mockReturnValue(pad);
}

function renderFeed(
  over: Partial<JanusSettings> = {},
  { signedIn = false } = {},
) {
  const adapters = makeAdapters({
    lemmy: {
      ...(signedIn ? { account: lemmyUser } : {}),
      getFeed: async () => ({ items: posts, nextCursor: undefined }),
    },
  });
  return render(
    <SettingsProvider initial={{ ...DEFAULT_SETTINGS, ...over }}>
      <AdapterProvider
        adapters={adapters}
        initialSource="lemmy"
        initialScope="lemmy"
      >
        <FeedScreen
          navigation={mockNavigation as any}
          route={mockRoute(undefined) as any}
        />
      </AdapterProvider>
    </SettingsProvider>,
  );
}

const PLACEHOLDER = "Select a post to read it here";
const postNavs = () =>
  (mockNavigation.navigate as jest.Mock).mock.calls.filter(
    (c) => c[0] === "Post",
  );

describe("FeedScreen on iPad and in landscape", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    __resetFirstRunForTests();
    updateFirstRun({ status: "legacy" });
    __resetSplitDetailMemory();
  });
  afterEach(() => jest.restoreAllMocks());

  it("I1: an iPhone in landscape stays one column and pushes the post", async () => {
    setWindow(874, 402, false);
    renderFeed();
    fireEvent.press(await screen.findByText(posts[0].title));
    expect(screen.queryByText(PLACEHOLDER)).toBeNull();
    expect(screen.queryByTestId("embedded-post")).toBeNull();
    expect(postNavs()).toHaveLength(1);
    // The phone's drawer is the overlay, with its hamburger.
    expect(screen.getByLabelText("Open menu")).toBeTruthy();
  });

  it("medium: feed column (header inside) + post pane; the open row is marked (I2/I4/I5)", async () => {
    setWindow(834, 1194, true); // iPad Air portrait
    renderFeed();
    expect(await screen.findByText(PLACEHOLDER)).toBeTruthy();
    const column = screen.getByTestId("feed-column");
    // 42% of 834, clamped to 340–420.
    expect(StyleSheet.flatten(column.props.style).width).toBe(350);
    // The header (sort, search, ⋯) sits in the feed column, not above both.
    expect(
      screen.getAllByTestId("feed-header").every((h) => {
        let n: any = h;
        while (n && n !== column) n = n.parent;
        return n === column;
      }),
    ).toBe(true);

    fireEvent.press(screen.getByText(posts[1].title));
    expect(postNavs()).toHaveLength(0);
    expect(screen.getByTestId("embedded-post").props.children).toBe(
      posts[1].title,
    );
    expect(screen.getAllByTestId("feed-row-selected")).toHaveLength(1);
    // Medium keeps the overlay drawer.
    expect(screen.getByLabelText("Open menu")).toBeTruthy();
  });

  it("I13: gallery mode gives the grid the full width and pushes posts", async () => {
    setWindow(834, 1194, true);
    renderFeed({ defaultFeedView: "gallery" });
    await screen.findAllByLabelText(/image post/);
    expect(screen.queryByText(PLACEHOLDER)).toBeNull();
  });

  it("expanded: a persistent, non-modal sidebar beside the feed (I17)", async () => {
    setWindow(1366, 1024, true);
    renderFeed();
    expect(await screen.findByText(PLACEHOLDER)).toBeTruthy();
    // One drawer: the sidebar column (the overlay isn't rendered).
    const drawers = screen.getAllByTestId("community-drawer", {
      includeHiddenElements: true,
    });
    expect(drawers).toHaveLength(1);
    expect(drawers[0].props.accessibilityViewIsModal).toBeFalsy();
    expect(StyleSheet.flatten(drawers[0].props.style).width).toBe(300);
    expect(screen.getByLabelText("All feed")).toBeTruthy();
    expect(
      StyleSheet.flatten(screen.getByTestId("feed-column").props.style).width,
    ).toBe(420);

    // Picking a feed in the sidebar selects it and leaves the sidebar up.
    fireEvent.press(screen.getByLabelText("All feed"));
    expect(screen.getByTestId("community-drawer").props.style).toBeTruthy();

    // The hamburger hides and shows it (persisted setting).
    fireEvent.press(screen.getByLabelText("Hide sidebar"));
    const overlay = screen.getByTestId("community-drawer", {
      includeHiddenElements: true,
    });
    expect(overlay.props.accessibilityElementsHidden).toBe(true); // closed overlay
    fireEvent.press(screen.getByLabelText("Show sidebar"));
    expect(
      screen.getByTestId("community-drawer").props.accessibilityViewIsModal,
    ).toBeFalsy();
    await settle();
  });

  it("expanded with the sidebar hidden starts on the overlay drawer", async () => {
    setWindow(1366, 1024, true);
    renderFeed({ sidebarHidden: true });
    await screen.findByText(PLACEHOLDER);
    expect(screen.getByLabelText("Show sidebar")).toBeTruthy();
    expect(screen.queryByLabelText("All feed")).toBeNull();
  });

  it("A1: the open overlay drawer hides the feed underneath from VoiceOver", async () => {
    setWindow(402, 874, false);
    renderFeed();
    await screen.findByText(posts[0].title);
    const layout = () =>
      screen.getByTestId("feed-layout", { includeHiddenElements: true });
    expect(layout().props.accessibilityElementsHidden).toBe(false);
    fireEvent.press(screen.getByLabelText("Open menu"));
    expect(layout().props.accessibilityElementsHidden).toBe(true);
    expect(layout().props.importantForAccessibility).toBe(
      "no-hide-descendants",
    );
    act(() => {
      fireEvent.press(screen.getByRole("button", { name: "Close menu" }));
    });
    expect(layout().props.accessibilityElementsHidden).toBe(false);
    await settle();
  });

  it("A27: VoiceOver gets Compose before the list; the floating button is hidden from it", async () => {
    setWindow(402, 874, false);
    renderFeed({}, { signedIn: true });
    await screen.findByText(posts[0].title);
    const early = screen.getByTestId("feed-compose-a11y");
    expect(early.props.accessibilityLabel).toBe("Create a new post");
    fireEvent.press(early);
    expect(mockNavigation.navigate).toHaveBeenCalledWith("Compose", undefined);
    const fab = screen.getByTestId("feed-compose", {
      includeHiddenElements: true,
    });
    expect(fab.props.accessibilityElementsHidden).toBe(true);
  });
});
