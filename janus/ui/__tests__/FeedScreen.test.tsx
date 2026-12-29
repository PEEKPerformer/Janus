import React from "react";
import { Alert, TextInput } from "react-native";
import {
  screen,
  fireEvent,
  waitFor,
  act,
  within,
} from "@testing-library/react-native";
import { FeedScreen } from "../screens/FeedScreen";
import {
  renderWithAdapters,
  makeAdapters,
  mockNavigation,
  mockRoute,
  settle,
} from "./testUtils";
import { mapLemmyPost } from "../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../sources/lemmy/__fixtures__/lemmySamples";
import {
  ForbiddenError,
  NetworkError,
  RateLimitError,
} from "../../core/errors";
import { FlashList } from "@shopify/flash-list";
import { SettingsProvider, useSettings } from "../SettingsContext";
import { DEFAULT_SETTINGS, type JanusSettings } from "../../app/settingsStore";
import {
  __resetCommunityPrefs,
  getCommunityView,
  setCommunityView,
} from "../../app/communityPrefs";
import { getReelSession, __resetReelSession } from "../reelSession";
import { Vote } from "../../core/vote";
import type { Community, Post } from "../../core/model";
import { buildId } from "../../core/ids";
import { hasSeenHint, markHintSeen, resetHints } from "../../app/hints";
import * as aiLensReminder from "../../app/aiLensReminder";
import { isReadLater } from "../../app/readLater";
import { isSeen } from "../../app/seenPosts";
import {
  castPostVote,
  clearHiddenPosts,
  hidePosts,
} from "../../app/viewerPosts";
import { ToastProvider } from "../components/Toast";
import { setPangramState } from "../../app/pangramModel";
import { aiQueue } from "../../app/aiLensQueue";
import { useAdapters } from "../AdapterContext";
import { removeGroup, saveGroup } from "../../app/feedGroups";
import {
  __resetFirstRunForTests,
  getFirstRun,
  updateFirstRun,
} from "../../app/firstRun";

// These suites pin the pre-onboarding ("legacy" install) promo behavior; the
// onboarding-aware cases set their own first-run state (see the end).
beforeEach(() => {
  __resetFirstRunForTests();
  updateFirstRun({ status: "legacy" });
});

/** A signed-in account for `source` (Reddit stays in the merged feed). */
const signedInAccount = (source: "reddit" | "lemmy") => ({
  id: buildId({
    source,
    instance: source === "reddit" ? "www.reddit.com" : "lemmy.world",
    kind: "user",
    nativeId: "me",
  }),
  source,
  instance: source === "reddit" ? "www.reddit.com" : "lemmy.world",
  username: "me",
  isGuest: false,
});

jest.mock("expo-clipboard", () => ({
  setStringAsync: jest.fn(async () => true),
}));

const posts = lemmyListFixture.posts.map((pv: unknown) =>
  mapLemmyPost(pv, "lemmy.world"),
);

const feedProps = {
  navigation: mockNavigation as any,
  route: mockRoute(undefined) as any,
};

describe("FeedScreen", () => {
  it("pitches AI Lens on first load; dismiss persists; installed = no pitch", async () => {
    const adapters = makeAdapters({
      lemmy: { getFeed: async () => ({ items: posts, nextCursor: "c2" }) },
    });
    const first = renderWithAdapters(<FeedScreen {...feedProps} />, {
      adapters,
      initialSource: "lemmy",
    });
    await screen.findByText("A local image post");
    expect(screen.getByText(/Know what's AI/)).toBeTruthy();
    // Still credits the detector, in the compact Banner form.
    expect(screen.getByText(/Open Pangram by Pangram Labs/)).toBeTruthy();
    fireEvent.press(screen.getByLabelText("Set up"));
    expect(mockNavigation.navigate).toHaveBeenCalledWith("AiLens");
    expect(hasSeenHint("aiLens.hero")).toBe(true);
    expect(screen.queryByText(/Know what's AI/)).toBeNull();
    first.unmount();

    // A device with any install phase never sees the pitch.
    setPangramState({ phase: "ready" });
    renderWithAdapters(<FeedScreen {...feedProps} />, {
      adapters,
      initialSource: "lemmy",
    });
    await screen.findByText("A local image post");
    expect(screen.queryByText(/Know what's AI/)).toBeNull();
  });

  it("renders capability-driven sorts and the fetched posts", async () => {
    const adapters = makeAdapters({
      lemmy: { getFeed: async () => ({ items: posts, nextCursor: "c2" }) },
    });
    renderWithAdapters(<FeedScreen {...feedProps} />, {
      adapters,
      initialSource: "lemmy",
    });

    // Posts arrive asynchronously.
    expect(await screen.findByText("A local image post")).toBeTruthy();
    expect(screen.getByText("A federated link post")).toBeTruthy();
    // The header's sort button opens the adapter's sorts (Lemmy's "Active").
    fireEvent.press(screen.getByTestId("feed-sort"));
    expect(await screen.findByText("Active")).toBeTruthy();
    expect(screen.getByText("Scaled")).toBeTruthy();
  });

  it("toggles to gallery view, showing image cells", async () => {
    const adapters = makeAdapters({
      lemmy: { getFeed: async () => ({ items: posts, nextCursor: "c2" }) },
    });
    renderWithAdapters(withSettings(<FeedScreen {...feedProps} />), {
      adapters,
      initialSource: "lemmy",
    });
    await screen.findByText("A local image post"); // list view first
    fireEvent.press(screen.getByTestId("feed-more"));
    fireEvent.press(await screen.findByText("Gallery"));
    expect(
      await screen.findByLabelText(/image post: A local image post/),
    ).toBeTruthy();
    // Home's own choice, kept for the next launch; the default is untouched.
    expect(liveSettings.homeFeedView).toBe("gallery");
    expect(liveSettings.defaultFeedView).toBe("list");
  });

  it("shows a graceful error state with retry when the feed fails", async () => {
    const adapters = makeAdapters({
      lemmy: {
        getFeed: async () => {
          throw new NetworkError("down", 0);
        },
      },
    });
    renderWithAdapters(<FeedScreen {...feedProps} />, {
      adapters,
      initialSource: "lemmy",
    });
    expect(await screen.findByText("Connection problem")).toBeTruthy();
    expect(screen.getByLabelText("Retry")).toBeTruthy();
  });

  it("unified scope merges posts from both sources with source tags", async () => {
    const redditPost = {
      ...posts[0],
      id: "reddit:www.reddit.com:post:abc",
      source: "reddit" as const,
      title: "A reddit post",
      // Distinct content so cross-post collapse doesn't (correctly) fold it
      // into the lemmy post — this test is about merge + source tags.
      media: [],
      externalLink: undefined,
    };
    const adapters = makeAdapters({
      reddit: {
        // Signed in: a signed-out Reddit sits out of the merged feed.
        account: signedInAccount("reddit"),
        getFeed: async () => ({ items: [redditPost], nextCursor: undefined }),
      } as any,
      lemmy: {
        getFeed: async () => ({ items: [posts[0]], nextCursor: undefined }),
      },
    });
    renderWithAdapters(
      // "All": with Reddit signed in, Subscribed would read Reddit alone.
      withSettings(<FeedScreen {...feedProps} />, { defaultFeed: "all" }),
      {
        adapters,
        initialScope: "all",
      },
    );
    // Unified sorts (not the Lemmy-specific "Active"); the header shows "Hot".
    expect(screen.getByLabelText("Sort: Hot")).toBeTruthy();
    expect(await screen.findByText("A reddit post")).toBeTruthy();
    expect(screen.getByText("A local image post")).toBeTruthy();
    // Source tags annotate each card.
    expect(
      screen.getAllByText(/reddit|lemmy/, { includeHiddenElements: true })
        .length,
    ).toBeGreaterThan(0);
  });

  it("Top sort reveals an inline time-window picker that refetches the feed", async () => {
    const getFeed = jest.fn(async () => ({
      items: posts,
      nextCursor: undefined,
    }));
    const adapters = makeAdapters({ lemmy: { getFeed } });
    renderWithAdapters(<FeedScreen {...feedProps} />, {
      adapters,
      initialSource: "lemmy",
    });
    await screen.findByText("A local image post");
    // No window in the label until a windowed sort is active.
    expect(
      screen.getByTestId("feed-sort").props.accessibilityLabel,
    ).not.toMatch(/,/);

    // Pick "Top" in the sort sheet: the time-window sheet opens FIRST and
    // nothing reloads until a window is chosen (no interim "Top · Today").
    fireEvent.press(screen.getByTestId("feed-sort"));
    fireEvent.press(await screen.findByText("Top"));
    expect(await screen.findByText("This Week")).toBeTruthy();
    expect(getFeed).not.toHaveBeenCalledWith(
      expect.objectContaining({ sort: "top" }),
      expect.anything(),
    );
    expect(screen.queryByText("Top · Today")).toBeNull();

    // Choosing a window applies sort + window together, in one reload
    // (Lemmy maps this to TopWeek).
    fireEvent.press(screen.getByText("This Week"));
    await waitFor(() =>
      expect(getFeed).toHaveBeenCalledWith(
        expect.objectContaining({ sort: "top", timeWindow: "week" }),
        expect.anything(),
      ),
    );
    expect(getFeed).not.toHaveBeenCalledWith(
      expect.objectContaining({ sort: "top", timeWindow: "day" }),
      expect.anything(),
    );
    expect(screen.getByLabelText("Sort: Top, This Week")).toBeTruthy();
    expect(screen.getByText("Top · Week")).toBeTruthy();
  });

  it("dismissing the window sheet keeps the previous sort", async () => {
    const getFeed = jest.fn(async () => ({
      items: posts,
      nextCursor: undefined,
    }));
    renderWithAdapters(<FeedScreen {...feedProps} />, {
      adapters: makeAdapters({ lemmy: { getFeed } }),
      initialSource: "lemmy",
    });
    await screen.findByText("A local image post");
    const before = screen.getByTestId("feed-sort").props.accessibilityLabel;
    fireEvent.press(screen.getByTestId("feed-sort"));
    fireEvent.press(await screen.findByText("Top"));
    await screen.findByText("This Week");
    fireEvent.press(
      screen.getByTestId("sheet-scrim", { includeHiddenElements: true }),
    );
    await waitFor(() =>
      expect(screen.queryByText("This Week")).not.toBeOnTheScreen(),
    );
    expect(screen.getByTestId("feed-sort").props.accessibilityLabel).toBe(
      before,
    );
    expect(getFeed).not.toHaveBeenCalledWith(
      expect.objectContaining({ sort: "top" }),
      expect.anything(),
    );
  });

  it("keeps the time-window picker visible in gallery mode", async () => {
    const adapters = makeAdapters({
      lemmy: { getFeed: async () => ({ items: posts, nextCursor: undefined }) },
    });
    renderWithAdapters(withSettings(<FeedScreen {...feedProps} />), {
      adapters,
      initialSource: "lemmy",
    });
    await screen.findByText("A local image post");
    fireEvent.press(screen.getByTestId("feed-sort"));
    fireEvent.press(await screen.findByText("Top"));
    fireEvent.press(await screen.findByText("Today")); // pick the window
    await screen.findByLabelText("Sort: Top, Today");
    // The sort button lives in the pinned header, so it survives the layout
    // switch — Top + a window is selectable whether you browse as list or grid.
    fireEvent.press(screen.getByTestId("feed-more"));
    fireEvent.press(await screen.findByText("Gallery"));
    await screen.findByLabelText(/image post: A local image post/);
    expect(screen.getByLabelText("Sort: Top, Today")).toBeTruthy();
  });

  it("switches the listing via the drawer's scope tabs", async () => {
    const signedIn = {
      account: {
        id: buildId({
          source: "lemmy",
          instance: "lemmy.world",
          kind: "user",
          nativeId: "me",
        }),
        source: "lemmy" as const,
        instance: "lemmy.world",
        username: "me",
        isGuest: false,
      },
    };
    const getFeed = jest.fn(async () => ({
      items: posts,
      nextCursor: undefined,
    }));
    const adapters = makeAdapters({
      lemmy: { ...signedIn, getFeed, getSubscriptions: async () => [] },
    });
    renderWithAdapters(<FeedScreen {...feedProps} />, {
      adapters,
      initialScope: "lemmy",
    });
    await screen.findByText("A local image post");
    // Default mode is Subscribed for a signed-in account.
    expect(getFeed).toHaveBeenCalledWith(
      expect.objectContaining({ listingType: "Subscribed" }),
      expect.anything(),
    );

    // Open the drawer (hamburger) and pick the "All" scope.
    fireEvent.press(screen.getByLabelText("Open menu"));
    fireEvent.press(screen.getByLabelText("All feed"));

    await waitFor(() =>
      expect(getFeed).toHaveBeenCalledWith(
        expect.objectContaining({ listingType: "All" }),
        expect.anything(),
      ),
    );
  });
});

// ── Phase 3a wiring ────────────────────────────────────────────────────────

/** Captures the live settings so tests can assert on what the feed wrote. */
let liveSettings: JanusSettings = DEFAULT_SETTINGS;
let setSettings: ReturnType<typeof useSettings>["set"] = () => {};
function SettingsProbe() {
  const ctx = useSettings();
  liveSettings = ctx.settings;
  setSettings = ctx.set;
  return null;
}
function withSettings(
  ui: React.ReactElement,
  over: Partial<JanusSettings> = {},
) {
  return (
    <SettingsProvider initial={{ ...DEFAULT_SETTINGS, ...over }}>
      <SettingsProbe />
      {ui}
    </SettingsProvider>
  );
}

const tech = {
  id: posts[0].community.id,
  dedupKey: "technology@lemmy.world",
  source: "lemmy",
  instance: "lemmy.world",
  name: "technology",
  handle: "technology",
  subscriberCount: 12345,
  subscription: "notSubscribed",
  isNSFW: false,
  isModerator: false,
  postingRestrictedToMods: false,
  ext: {
    source: "lemmy",
    apId: "https://lemmy.world/c/technology",
    local: true,
  },
} as unknown as Community;

/** The pushed Community route (X2) for `c`. */
const communityRoute = (c: Community) => ({
  key: "community-1",
  name: "Community",
  params: { community: c },
});

const lemmyFeed = () =>
  makeAdapters({
    lemmy: { getFeed: async () => ({ items: posts, nextCursor: undefined }) },
  });

describe("FeedScreen — integration wiring", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    __resetReelSession();
    __resetCommunityPrefs();
  });

  it("seeds the view from settings.defaultFeedView", async () => {
    renderWithAdapters(
      withSettings(<FeedScreen {...feedProps} />, {
        defaultFeedView: "gallery",
      }),
      { adapters: lemmyFeed(), initialSource: "lemmy" },
    );
    expect(
      await screen.findByLabelText(/image post: A local image post/),
    ).toBeTruthy();
    fireEvent.press(screen.getByTestId("feed-more"));
    expect(
      (await screen.findByLabelText("Gallery")).props.accessibilityState,
    ).toMatchObject({ selected: true });
  });

  it("remembers the view per community when toggled there", async () => {
    renderWithAdapters(
      withSettings(
        <FeedScreen
          navigation={mockNavigation as any}
          route={communityRoute(tech) as any}
        />,
      ),
      { adapters: lemmyFeed(), initialSource: "lemmy" },
    );
    await screen.findByText("A local image post");
    fireEvent.press(screen.getByTestId("feed-more"));
    fireEvent.press(await screen.findByText("Gallery"));
    expect(
      await screen.findByLabelText(/image post: A local image post/),
    ).toBeTruthy();
    await waitFor(async () =>
      expect(await getCommunityView(tech.id)).toBe("gallery"),
    );
    // The global default is untouched — only this community remembers it.
    expect(liveSettings.defaultFeedView).toBe("list");
  });

  describe("a swipe back out of a pushed community", () => {
    // Its own: the tests above leave a view remembered for `tech`.
    const pushed = {
      ...tech,
      id: buildId({
        source: "lemmy",
        instance: "lemmy.world",
        kind: "community",
        nativeId: "swipeback",
      }),
    };
    const open = async (
      account: "guest" | "me",
      settings?: Partial<JanusSettings>,
    ) => {
      renderWithAdapters(
        withSettings(
          <FeedScreen
            navigation={mockNavigation as any}
            route={communityRoute(pushed) as any}
          />,
          settings,
        ),
        {
          adapters: makeAdapters({
            lemmy: {
              ...(account === "me"
                ? { account: signedInAccount("lemmy") as any }
                : null),
              getFeed: async () => ({ items: posts, nextCursor: undefined }),
            },
          }),
          initialSource: "lemmy",
        },
      );
      await screen.findByTestId("feed-more");
      await settle();
    };
    const fromAnywhere = () =>
      mockNavigation.setOptions.mock.lastCall?.[0].fullScreenGestureEnabled;

    it("starts at the edge where rows swipe to the right", async () => {
      await open("me");
      expect(fromAnywhere()).toBe(false);
    });

    it("starts anywhere for a guest, whose rows don't swipe", async () => {
      await open("guest");
      expect(fromAnywhere()).toBe(true);
    });

    it("starts anywhere in the gallery, and follows a change of view", async () => {
      await open("me", { defaultFeedView: "gallery" });
      expect(fromAnywhere()).toBe(true);
      fireEvent.press(screen.getByTestId("feed-more"));
      fireEvent.press(await screen.findByText("Cards"));
      await waitFor(() => expect(fromAnywhere()).toBe(false));
    });

    it("isn't the root feed's to say", async () => {
      renderWithAdapters(withSettings(<FeedScreen {...feedProps} />), {
        adapters: lemmyFeed(),
        initialSource: "lemmy",
      });
      await screen.findByText("A local image post");
      expect(mockNavigation.setOptions).not.toHaveBeenCalled();
    });
  });

  it("the density toggle writes the live postLayout setting", async () => {
    renderWithAdapters(
      withSettings(<FeedScreen {...feedProps} />, { postLayout: "compact" }),
      { adapters: lemmyFeed(), initialSource: "lemmy" },
    );
    await screen.findByText("A local image post");
    fireEvent.press(screen.getByTestId("feed-more"));
    expect(
      (await screen.findByLabelText("Compact")).props.accessibilityState,
    ).toMatchObject({ selected: true });
    fireEvent.press(screen.getByText("Cards"));
    expect(liveSettings.postLayout).toBe("comfortable");
    fireEvent.press(screen.getByTestId("feed-more"));
    expect(
      (await screen.findByLabelText("Cards")).props.accessibilityState,
    ).toMatchObject({ selected: true });
    // Gallery keeps the card density; going back to Compact writes it again.
    fireEvent.press(screen.getByText("Gallery"));
    await screen.findByLabelText(/image post: A local image post/);
    expect(liveSettings.postLayout).toBe("comfortable");
    fireEvent.press(screen.getByTestId("feed-more"));
    fireEvent.press(await screen.findByText("Compact"));
    expect(liveSettings.postLayout).toBe("compact");
    expect(await screen.findByText("A local image post")).toBeTruthy();
  });

  it("changing the default sort doesn't reset the feed you're reading (S5)", async () => {
    const getFeed = jest.fn(async () => ({
      items: posts,
      nextCursor: undefined,
    }));
    renderWithAdapters(withSettings(<FeedScreen {...feedProps} />), {
      adapters: makeAdapters({ lemmy: { getFeed } }),
      initialSource: "lemmy",
    });
    await screen.findByText("A local image post");
    fireEvent.press(screen.getByTestId("feed-sort"));
    fireEvent.press(await screen.findByText("New"));
    await screen.findByLabelText("Sort: New");
    act(() => setSettings({ defaultPostSort: "top" }));
    expect(screen.getByLabelText("Sort: New")).toBeTruthy();
  });

  it("muting from the long-press menu saves a readable label", async () => {
    renderWithAdapters(withSettings(<FeedScreen {...feedProps} />), {
      adapters: lemmyFeed(),
      initialSource: "lemmy",
    });
    fireEvent(await screen.findByText("A local image post"), "longPress");
    fireEvent.press(await screen.findByText("Mute technology"));
    await waitFor(() =>
      expect(liveSettings.filters.mutedCommunities).toContain(
        posts[0].community.id,
      ),
    );
    expect(liveSettings.filters.mutedLabels?.[posts[0].community.id]).toBe(
      "technology",
    );

    fireEvent(await screen.findByText("A federated link post"), "longPress");
    fireEvent.press(await screen.findByText("Mute bob@sh.itjust.works"));
    await waitFor(() =>
      expect(liveSettings.filters.mutedLabels?.[posts[1].author.id]).toBe(
        "bob@sh.itjust.works",
      ),
    );
    // The first mute survived the second (functional update, no stale merge).
    expect(liveSettings.filters.mutedCommunities).toContain(
      posts[0].community.id,
    );
  });

  it("Hide post takes it out of the feed; Undo and Settings bring it back", async () => {
    renderWithAdapters(
      <ToastProvider>
        {withSettings(<FeedScreen {...feedProps} />)}
      </ToastProvider>,
      { adapters: lemmyFeed(), initialSource: "lemmy" },
    );
    fireEvent(await screen.findByText("A local image post"), "longPress");
    fireEvent.press(await screen.findByText("Hide post"));
    await waitFor(() =>
      expect(screen.queryByText("A local image post")).toBeNull(),
    );
    expect(screen.getByText("A federated link post")).toBeTruthy();
    fireEvent.press(screen.getByLabelText("Undo"));
    expect(await screen.findByText("A local image post")).toBeTruthy();
    act(() => hidePosts([posts[0].id]));
    expect(screen.queryByText("A local image post")).toBeNull();
    act(() => clearHiddenPosts());
    expect(screen.getByText("A local image post")).toBeTruthy();
  });

  it("View opens the author's profile", async () => {
    renderWithAdapters(withSettings(<FeedScreen {...feedProps} />), {
      adapters: lemmyFeed(),
      initialSource: "lemmy",
    });
    fireEvent(await screen.findByText("A local image post"), "longPress");
    fireEvent.press(await screen.findByText("View alice"));
    expect(mockNavigation.navigate).toHaveBeenCalledWith("Profile", {
      userId: posts[0].author.id,
      source: "lemmy",
      handle: "alice",
    });
  });

  it("Mark read as you scroll: a card that leaves past the top is read", async () => {
    renderWithAdapters(
      withSettings(<FeedScreen {...feedProps} />, { markReadOnScroll: true }),
      { adapters: lemmyFeed(), initialSource: "lemmy" },
    );
    await screen.findByText("A local image post");
    const list = screen.UNSAFE_getByType(FlashList as any);
    const token = (index: number) => ({
      item: list.props.data[index],
      index,
      isViewable: true,
      key: "",
      timestamp: 0,
    });
    act(() => {
      list.props.onViewableItemsChanged({ viewableItems: [token(0)] });
      list.props.onViewableItemsChanged({ viewableItems: [token(1)] });
    });
    expect(isSeen(posts[0].id)).toBe(true);
    expect(isSeen(posts[1].id)).toBe(false);
  });

  it("opening a gallery cell registers a live reel session", async () => {
    const view = renderWithAdapters(
      withSettings(<FeedScreen {...feedProps} />, {
        defaultFeedView: "gallery",
      }),
      { adapters: lemmyFeed(), initialSource: "lemmy" },
    );
    fireEvent.press(
      await screen.findByLabelText(/image post: A local image post/),
    );
    expect(mockNavigation.navigate).toHaveBeenCalledWith("Reel", {
      postId: posts[0].id,
      mediaIndex: 0,
      sessionId: expect.any(String),
    });
    const { sessionId } = (
      mockNavigation.navigate as jest.Mock
    ).mock.calls.find((c) => c[0] === "Reel")![1];
    const session = getReelSession(sessionId)!;
    expect(session.getPosts().map((p) => p.id)).toContain(posts[0].id);
    expect(session.isGuest!(posts[0])).toBe(true);

    // A vote in the Reel (or the thread) shows on the feed's posts.
    await act(async () => {
      await castPostVote(
        { vote: async () => ({ userVote: Vote.Up, score: 99 }) },
        posts[0],
        Vote.Up,
      );
    });
    expect(session.getPosts().find((p) => p.id === posts[0].id)).toMatchObject({
      userVote: Vote.Up,
      score: 99,
    });

    view.unmount();
    expect(getReelSession(sessionId)).toBeNull();
  });

  it("a signed-out Reddit sits out of the merged feed: Lemmy posts, no strip, one Add Reddit card", async () => {
    resetHints();
    setPangramState({ phase: "none" });
    const redditFeed = jest.fn(async () => {
      throw new ForbiddenError();
    });
    const adapters = makeAdapters({
      reddit: { getFeed: redditFeed },
      lemmy: { getFeed: async () => ({ items: posts, nextCursor: undefined }) },
    });
    renderWithAdapters(<FeedScreen {...feedProps} />, {
      adapters,
      initialScope: "all",
    });
    expect(await screen.findByText("A local image post")).toBeTruthy();
    expect(redditFeed).not.toHaveBeenCalled();
    expect(screen.queryByTestId("feed-partial-failure")).toBeNull();
    expect(screen.getAllByTestId("promo-add-reddit")).toHaveLength(1);
    expect(screen.getByText("Add Reddit to this feed")).toBeTruthy();
    // It outranks the AI Lens pitch; "Not now" retires it for good.
    expect(screen.queryByTestId("promo-ai-lens")).toBeNull();
    fireEvent.press(screen.getByLabelText("Not now"));
    expect(hasSeenHint("feed.addReddit")).toBe(true);
    expect(screen.queryByTestId("promo-add-reddit")).toBeNull();
    expect(screen.getByTestId("promo-ai-lens")).toBeTruthy();
  });

  it("Add Reddit → Sign in asks for the Reddit login and retires the card", async () => {
    resetHints();
    let loginSource: string | null = null;
    const Probe = () => {
      loginSource = useAdapters().loginSource;
      return null;
    };
    renderWithAdapters(
      <>
        <Probe />
        <FeedScreen {...feedProps} />
      </>,
      {
        adapters: makeAdapters({
          lemmy: {
            getFeed: async () => ({ items: posts, nextCursor: undefined }),
          },
        }),
        initialScope: "all",
      },
    );
    await screen.findByText("A local image post");
    fireEvent.press(screen.getByLabelText("Sign in"));
    expect(loginSource).toBe("reddit");
    expect(screen.queryByTestId("promo-add-reddit")).toBeNull();
  });

  it("choosing the Reddit scope still tries a signed-out Reddit (and says it needs sign-in)", async () => {
    const redditFeed = jest.fn(async () => {
      throw new ForbiddenError();
    });
    renderWithAdapters(<FeedScreen {...feedProps} />, {
      adapters: makeAdapters({ reddit: { getFeed: redditFeed } }),
      initialScope: "reddit",
    });
    expect(await screen.findByText("Reddit needs sign-in")).toBeTruthy();
    expect(redditFeed).toHaveBeenCalled();
    expect(screen.getByLabelText("Sign in to Reddit")).toBeTruthy();
  });

  it("a signed-in source that fails shows the rest and a quiet banner, not an error", async () => {
    const redditFeed = jest.fn(async () => {
      throw new ForbiddenError();
    });
    const adapters = makeAdapters({
      reddit: {
        account: signedInAccount("reddit"),
        getFeed: redditFeed,
      } as any,
      lemmy: { getFeed: async () => ({ items: posts, nextCursor: undefined }) },
    });
    renderWithAdapters(
      // "All": with Reddit signed in, Subscribed would read Reddit alone.
      withSettings(<FeedScreen {...feedProps} />, { defaultFeed: "all" }),
      {
        adapters,
        initialScope: "all",
      },
    );
    expect(await screen.findByText("A local image post")).toBeTruthy();
    expect(screen.getByTestId("feed-partial-failure")).toBeTruthy();
    expect(screen.queryByText("Access blocked")).toBeNull();

    // Tapping it spells the problem out and offers another go.
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    fireEvent.press(screen.getByText(/^Reddit isn't loading/));
    const [title, , buttons] = alert.mock.lastCall!;
    alert.mockRestore();
    expect(title).toBe("Some sources didn't load");
    const before = redditFeed.mock.calls.length;
    await act(async () =>
      buttons!.find((b) => b.text === "Try again")!.onPress!(),
    );
    expect(redditFeed).toHaveBeenCalledTimes(before + 1);

    fireEvent.press(screen.getByTestId("feed-partial-failure-dismiss"));
    expect(screen.queryByTestId("feed-partial-failure")).toBeNull();
    expect(screen.getByText("A local image post")).toBeTruthy();
  });

  it("when every source fails, the error names each source and its reason", async () => {
    const adapters = makeAdapters({
      reddit: {
        account: signedInAccount("reddit"),
        getFeed: async () => {
          throw new ForbiddenError();
        },
      } as any,
      lemmy: {
        getFeed: async () => {
          throw new NetworkError("Couldn't reach lemmy.world.");
        },
      },
    });
    renderWithAdapters(
      // "All": with Reddit signed in, Subscribed would read Reddit alone.
      withSettings(<FeedScreen {...feedProps} />, { defaultFeed: "all" }),
      {
        adapters,
        initialScope: "all",
      },
    );
    expect(await screen.findByText("Couldn't load your feed")).toBeTruthy();
    expect(
      screen.getByText(
        "Reddit blocked the request. lemmy.world couldn't be reached.",
      ),
    ).toBeTruthy();
    expect(screen.getByLabelText("Retry")).toBeTruthy();
    // Signed in: the refusal isn't a sign-in problem.
    expect(screen.queryByLabelText("Sign in to Reddit")).toBeNull();
  });

  it("tapping the title opens the drawer with its search focused; the hamburger doesn't focus", async () => {
    const focus = TextInput.prototype.focus as jest.Mock;
    renderWithAdapters(<FeedScreen {...feedProps} />, {
      adapters: lemmyFeed(),
      initialSource: "lemmy",
    });
    await screen.findByText("A local image post");
    const drawer = () =>
      screen.getByTestId("community-drawer", { includeHiddenElements: true });
    expect(drawer().props.accessibilityViewIsModal).toBe(false);

    focus.mockClear();
    fireEvent.press(screen.getByLabelText("Open menu"));
    expect(drawer().props.accessibilityViewIsModal).toBe(true);
    // Outlive the title-tap focus delay; inside act, so the drawer's first
    // open (its favorites load) lands in it.
    await act(() => new Promise((r) => setTimeout(r, 350)));
    expect(focus).not.toHaveBeenCalled();
    fireEvent.press(
      screen.getByTestId("drawer-scrim", { includeHiddenElements: true }),
    );
    expect(drawer().props.accessibilityViewIsModal).toBe(false);

    fireEvent.press(
      screen.getByLabelText("All, lemmy.world. Jump to community", {
        includeHiddenElements: true,
      }),
    );
    expect(drawer().props.accessibilityViewIsModal).toBe(true);
    await waitFor(() => expect(focus).toHaveBeenCalled());
    await settle();
  });
});

// ── Phase 3b: header, promo slot, Community route ──────────────────────────

describe("FeedScreen — header and menus (X3/X5/X6)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    __resetCommunityPrefs();
  });

  it("load-more with every source rate-limited shows the rate-limit copy, not a generic retry", async () => {
    const page1 = (source: "reddit" | "lemmy") => ({
      items: source === "lemmy" ? posts : [],
      nextCursor: `${source}-2`,
    });
    const adapters = makeAdapters({
      reddit: {
        getFeed: async (_q: unknown, p: { cursor?: string }) => {
          if (p.cursor) throw new RateLimitError(120);
          return page1("reddit");
        },
      } as any,
      lemmy: {
        getFeed: async (_q: unknown, p: { cursor?: string }) => {
          if (p.cursor) throw new RateLimitError(300);
          return page1("lemmy");
        },
      } as any,
    });
    renderWithAdapters(<FeedScreen {...feedProps} />, {
      adapters,
      initialScope: "all",
    });
    await screen.findByText("A local image post");
    const list = screen
      .UNSAFE_getAllByType(FlashList as any)
      .find((l) => typeof l.props.onEndReached === "function")!;
    await act(async () => list.props.onEndReached());
    expect(
      await screen.findByText(
        "Rate-limited by the server — try again in ~5 min",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Couldn't load more — tap to retry")).toBeNull();
  });

  it("the sort sheet checks the current sort and applies a new one", async () => {
    const getFeed = jest.fn(async () => ({
      items: posts,
      nextCursor: undefined,
    }));
    renderWithAdapters(withSettings(<FeedScreen {...feedProps} />), {
      adapters: makeAdapters({ lemmy: { getFeed } }),
      initialSource: "lemmy",
    });
    await screen.findByText("A local image post");
    const current = screen.getByTestId("feed-sort").props
      .accessibilityLabel as string;
    const currentLabel = current.replace(/^Sort: /, "");
    fireEvent.press(screen.getByTestId("feed-sort"));
    expect(
      (await screen.findByLabelText(currentLabel)).props.accessibilityState,
    ).toMatchObject({ selected: true });
    expect(screen.getByLabelText("New").props.accessibilityState).toMatchObject(
      { selected: false },
    );
    fireEvent.press(screen.getByText("New"));
    await waitFor(() =>
      expect(getFeed).toHaveBeenCalledWith(
        expect.objectContaining({ sort: "new" }),
        expect.anything(),
      ),
    );
    expect(screen.getByLabelText("Sort: New")).toBeTruthy();
  });

  it("a sort the pool no longer offers snaps back when the pool becomes mixed (sign-in)", async () => {
    const account = (source: "reddit" | "lemmy", isGuest: boolean) => ({
      id: buildId({
        source,
        instance: source === "reddit" ? "www.reddit.com" : "lemmy.world",
        kind: "user",
        nativeId: "me",
      }),
      source,
      instance: source === "reddit" ? "www.reddit.com" : "lemmy.world",
      username: "me",
      isGuest,
    });
    // Reddit's page must not reuse the Lemmy posts' ids: once the pool turns
    // mixed both pages share one list, and identical ids are duplicate keys.
    const redditPosts = posts.map((p: Post) => ({
      ...p,
      id: `${p.id}-reddit` as Post["id"],
      dedupKey: `${p.dedupKey}-reddit`,
    }));
    const redditFeed = jest.fn(async () => ({
      items: redditPosts,
      nextCursor: undefined,
    }));
    const lemmyFeed = jest.fn(async () => ({
      items: posts,
      nextCursor: undefined,
    }));
    const lemmyAccount = account("lemmy", true);
    const adapters = makeAdapters({
      reddit: {
        account: account("reddit", false),
        getFeed: redditFeed,
        getSubscriptions: async () => [],
      } as any,
      lemmy: {
        account: lemmyAccount,
        getFeed: lemmyFeed,
        getSubscriptions: async () => [],
      } as any,
    });
    let ctx: ReturnType<typeof useAdapters> | null = null;
    const Probe = () => {
      ctx = useAdapters();
      return null;
    };
    renderWithAdapters(
      withSettings(
        <>
          <Probe />
          <FeedScreen {...feedProps} />
        </>,
        { defaultFeed: "subscribed" },
      ),
      { adapters, initialScope: "all" },
    );
    await screen.findAllByText("A local image post");
    // Subscribed + only Reddit signed in: Reddit's own sorts, incl. Rising.
    fireEvent.press(screen.getByTestId("feed-sort"));
    fireEvent.press(await screen.findByText("Rising"));
    await waitFor(() =>
      expect(redditFeed).toHaveBeenCalledWith(
        expect.objectContaining({ sort: "rising" }),
        expect.anything(),
      ),
    );
    expect(lemmyFeed).not.toHaveBeenCalled();

    // Sign into Lemmy: the pool turns mixed, the sorts unified — no Rising.
    lemmyAccount.isGuest = false;
    await act(async () => ctx!.bumpAccountVersion());
    await waitFor(() => expect(lemmyFeed).toHaveBeenCalled());
    const label = screen.getByTestId("feed-sort").props
      .accessibilityLabel as string;
    expect(label).not.toMatch(/rising/i);
    for (const call of lemmyFeed.mock.calls as unknown as [{ sort?: string }][])
      expect(call[0].sort).not.toBe("rising");
  });

  it("⋯ holds Settings and the hide-read toggle; no sort-chip or layout-icon rows remain", async () => {
    renderWithAdapters(withSettings(<FeedScreen {...feedProps} />), {
      adapters: lemmyFeed(),
      initialSource: "lemmy",
    });
    await screen.findByText("A local image post");
    expect(screen.queryByLabelText(/Sort by /)).toBeNull();
    expect(screen.queryByLabelText(/Switch to (gallery|list) view/)).toBeNull();

    fireEvent.press(screen.getByTestId("feed-more"));
    fireEvent.press(await screen.findByText("Hide read posts"));
    expect(liveSettings.hideSeenPosts).toBe(true);

    fireEvent.press(screen.getByTestId("feed-more"));
    fireEvent.press(await screen.findByText("Settings"));
    expect(mockNavigation.navigate).toHaveBeenCalledWith("Settings");
  });

  it("copy link and read later confirm with a toast", async () => {
    renderWithAdapters(
      withSettings(
        <ToastProvider>
          <FeedScreen {...feedProps} />
        </ToastProvider>,
      ),
      { adapters: lemmyFeed(), initialSource: "lemmy" },
    );
    fireEvent(await screen.findByText("A local image post"), "longPress");
    fireEvent.press(await screen.findByText("Copy link"));
    expect(await screen.findByText("Link copied")).toBeTruthy();

    fireEvent(screen.getByText("A local image post"), "longPress");
    fireEvent.press(await screen.findByText("Read later"));
    expect(await screen.findByText("Added to Read Later")).toBeTruthy();
    expect(isReadLater(posts[0].id)).toBe(true);
    // Undo takes it back out.
    fireEvent.press(screen.getByText("Undo"));
    expect(isReadLater(posts[0].id)).toBe(false);

    fireEvent(screen.getByText("A local image post"), "longPress");
    fireEvent.press(await screen.findByText("Mute technology"));
    expect(await screen.findByText("Muted technology")).toBeTruthy();
    expect(screen.getByText("Undo")).toBeTruthy();
  });
});

describe("FeedScreen — promo slot (X3)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetHints();
    setPangramState({ phase: "none" });
  });
  afterEach(() => jest.restoreAllMocks());

  it("shows one promo at a time: AI Lens first, then the tip", async () => {
    renderWithAdapters(<FeedScreen {...feedProps} />, {
      adapters: lemmyFeed(),
      initialSource: "lemmy",
    });
    await screen.findByText("A local image post");
    expect(screen.getByTestId("promo-ai-lens")).toBeTruthy();
    expect(screen.queryByTestId("promo-tip")).toBeNull();

    fireEvent.press(screen.getByLabelText("Not now"));
    expect(hasSeenHint("aiLens.hero")).toBe(true);
    expect(screen.queryByTestId("promo-ai-lens")).toBeNull();
    expect(screen.getByTestId("promo-tip")).toBeTruthy();

    fireEvent.press(screen.getByTestId("promo-tip-dismiss"));
    expect(hasSeenHint("feed.longPress")).toBe(true);
    expect(screen.queryByTestId("promo-tip")).toBeNull();
  });

  it("the tip retires live when the hint is marked elsewhere (a pushed Community screen)", async () => {
    setPangramState({ phase: "ready" }); // no AI pitch: the tip shows
    renderWithAdapters(<FeedScreen {...feedProps} />, {
      adapters: lemmyFeed(),
      initialSource: "lemmy",
    });
    await screen.findByText("A local image post");
    expect(screen.getByTestId("promo-tip")).toBeTruthy();
    // A long-press on the Community screen above marks the shared hint.
    act(() => markHintSeen("feed.longPress"));
    expect(screen.queryByTestId("promo-tip")).toBeNull();
    // Settings → Reset tips brings it back without a remount.
    act(() => resetHints());
    expect(screen.getByTestId("promo-tip")).toBeTruthy();
  });

  it("the approval reminder outranks the AI Lens pitch; the failure strip shows alongside", async () => {
    jest.spyOn(aiLensReminder, "maybeCheckApproval").mockResolvedValue(true);
    const adapters = makeAdapters({
      reddit: {
        account: signedInAccount("reddit"),
        getFeed: async () => {
          throw new ForbiddenError();
        },
      } as any,
      lemmy: { getFeed: async () => ({ items: posts, nextCursor: undefined }) },
    });
    renderWithAdapters(
      // "All": with Reddit signed in, Subscribed would read Reddit alone.
      withSettings(<FeedScreen {...feedProps} />, { defaultFeed: "all" }),
      {
        adapters,
        initialScope: "all",
      },
    );
    await screen.findByText("A local image post");
    expect(await screen.findByTestId("promo-approval")).toBeTruthy();
    expect(screen.queryByTestId("promo-ai-lens")).toBeNull();
    expect(screen.getByTestId("feed-partial-failure")).toBeTruthy();

    fireEvent.press(screen.getByLabelText("Finish setup"));
    expect(mockNavigation.navigate).toHaveBeenCalledWith("AiLens");
    fireEvent.press(screen.getByTestId("promo-approval-dismiss"));
    expect(screen.getByTestId("promo-ai-lens")).toBeTruthy();
  });
});

describe("FeedScreen — Community route (X2)", () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    __resetCommunityPrefs();
    // An earlier test remembered "gallery" for this community on disk.
    await setCommunityView(tech.id, "list");
  });

  const signedInLemmy = {
    account: {
      id: buildId({
        source: "lemmy",
        instance: "lemmy.world",
        kind: "user",
        nativeId: "me",
      }),
      source: "lemmy" as const,
      instance: "lemmy.world",
      username: "me",
      isGuest: false,
    },
  };

  it("shows a back chevron and no drawer, scoped to the community", async () => {
    const getFeed = jest.fn(async () => ({
      items: posts,
      nextCursor: undefined,
    }));
    renderWithAdapters(
      withSettings(
        <FeedScreen
          navigation={mockNavigation as any}
          route={communityRoute(tech) as any}
        />,
      ),
      {
        adapters: makeAdapters({ lemmy: { getFeed } }),
        initialSource: "lemmy",
      },
    );
    await screen.findByText("A local image post");
    expect(getFeed).toHaveBeenCalledWith(
      expect.objectContaining({ communityId: tech.id }),
      expect.anything(),
    );
    expect(screen.getByText("technology")).toBeTruthy();
    expect(screen.getByText("lemmy.world · 12k members")).toBeTruthy();
    // A29: the skeleton turning into posts is announced.
    expect(
      (globalThis as { __announcements?: string[] }).__announcements,
    ).toContainEqual(expect.stringMatching(/^[1-9]\d* posts? loaded$/));
    // VoiceOver hears the count spelled out, not "12k" ("12 kilo…").
    expect(
      screen.getByLabelText(
        "technology, lemmy.world, 12 thousand members. About this community",
      ),
    ).toBeTruthy();
    expect(screen.queryByLabelText("Open menu")).toBeNull();
    expect(
      screen.queryByTestId("community-drawer", { includeHiddenElements: true }),
    ).toBeNull();
    expect(screen.queryByLabelText(/Clear community filter/)).toBeNull();
    // Guests get no Follow button.
    expect(screen.queryByTestId("feed-follow")).toBeNull();

    fireEvent.press(screen.getByTestId("feed-header-back"));
    expect(mockNavigation.goBack).toHaveBeenCalled();

    // Search is scoped to the community.
    fireEvent.press(screen.getByLabelText("Search in technology"));
    expect(mockNavigation.navigate).toHaveBeenCalledWith("Search", {
      community: tech,
    });
  });

  it("Follow is a header button; once following, Unfollow moves to ⋯", async () => {
    const setSubscription = jest.fn(async () => tech);
    renderWithAdapters(
      withSettings(
        <FeedScreen
          navigation={mockNavigation as any}
          route={communityRoute(tech) as any}
        />,
      ),
      {
        adapters: makeAdapters({
          lemmy: {
            ...signedInLemmy,
            getFeed: async () => ({ items: posts, nextCursor: undefined }),
            setSubscription,
          },
        }),
        initialSource: "lemmy",
      },
    );
    await screen.findByText("A local image post");
    fireEvent.press(screen.getByLabelText("Follow technology"));
    expect(setSubscription).toHaveBeenCalledWith(tech.id, true);
    await waitFor(() =>
      expect(screen.queryByTestId("feed-follow")).not.toBeOnTheScreen(),
    );

    fireEvent.press(screen.getByTestId("feed-more"));
    expect(await screen.findByText("About")).toBeTruthy();
    fireEvent.press(screen.getByText("Unfollow technology"));
    await waitFor(() =>
      expect(setSubscription).toHaveBeenCalledWith(tech.id, false),
    );
    expect(await screen.findByTestId("feed-follow")).toBeTruthy();
  });

  it("⋯ → About opens the About page; Mute goes back", async () => {
    renderWithAdapters(
      withSettings(
        <FeedScreen
          navigation={mockNavigation as any}
          route={communityRoute(tech) as any}
        />,
      ),
      { adapters: lemmyFeed(), initialSource: "lemmy" },
    );
    await screen.findByText("A local image post");
    fireEvent.press(screen.getByTestId("feed-more"));
    // No Settings / home entry on a pushed community.
    expect(screen.queryByText("Settings")).toBeNull();
    fireEvent.press(await screen.findByText("About"));
    expect(mockNavigation.navigate).toHaveBeenCalledWith("CommunityAbout", {
      community: tech,
    });

    fireEvent.press(screen.getByTestId("feed-more"));
    fireEvent.press(await screen.findByText("Mute technology"));
    expect(liveSettings.filters.mutedCommunities).toContain(tech.id);
    expect(mockNavigation.goBack).toHaveBeenCalled();
  });

  it("an already-muted community offers Unmute (not a second Mute) and says why it's empty", async () => {
    // Muted earlier through ANOTHER instance — same federated community.
    const otherId = "lemmy:lemmy.ml:community:99";
    renderWithAdapters(
      withSettings(
        <ToastProvider>
          <FeedScreen
            navigation={mockNavigation as any}
            route={communityRoute(tech) as any}
          />
        </ToastProvider>,
        {
          filters: {
            ...DEFAULT_SETTINGS.filters,
            mutedCommunities: [otherId as any],
            mutedLabels: { [otherId]: "technology@lemmy.world" },
          },
        },
      ),
      {
        adapters: makeAdapters({
          lemmy: {
            getFeed: async () => ({
              items: posts.filter((p: Post) => p.community.id === tech.id),
              nextCursor: undefined,
            }),
          },
        }),
        initialSource: "lemmy",
      },
    );
    expect(await screen.findByText("You muted technology")).toBeTruthy();
    fireEvent.press(screen.getByTestId("feed-more"));
    expect(await screen.findByText("Unmute technology")).toBeTruthy();
    expect(screen.queryByText("Mute technology")).toBeNull();

    fireEvent.press(screen.getByText("Unmute technology"));
    expect(liveSettings.filters.mutedCommunities).toEqual([]);
    expect(mockNavigation.goBack).not.toHaveBeenCalled();
    expect(await screen.findByText("A local image post")).toBeTruthy();
    // Undo restores exactly the original mute (id AND its label).
    fireEvent.press(await screen.findByText("Undo"));
    expect(liveSettings.filters.mutedCommunities).toEqual([otherId]);
    expect(liveSettings.filters.mutedLabels?.[otherId]).toBe(
      "technology@lemmy.world",
    );
  });

  it("titles a remote Lemmy community by name, with its home instance below", async () => {
    const remote = {
      ...tech,
      handle: "workreform@lemmy.zip",
      subscriberCount: 18000,
    } as Community;
    renderWithAdapters(
      withSettings(
        <FeedScreen
          navigation={mockNavigation as any}
          route={communityRoute(remote) as any}
        />,
      ),
      { adapters: lemmyFeed(), initialSource: "lemmy" },
    );
    await screen.findByText("A local image post");
    const header = screen.getByTestId("feed-header");
    expect(within(header).getByText("workreform")).toBeTruthy();
    expect(within(header).getByText("lemmy.zip · 18k members")).toBeTruthy();
  });

  it("a card's community name pushes the Community route from the root feed", async () => {
    const getCommunity = jest.fn(async () => tech);
    renderWithAdapters(<FeedScreen {...feedProps} />, {
      adapters: makeAdapters({
        lemmy: {
          getFeed: async () => ({ items: posts, nextCursor: undefined }),
          getCommunity,
        },
      }),
      initialSource: "lemmy",
    });
    await screen.findByText("A local image post");
    fireEvent.press(
      screen.getAllByText("technology", { includeHiddenElements: true })[0],
    );
    await waitFor(() =>
      expect(mockNavigation.push).toHaveBeenCalledWith("Community", {
        community: tech,
      }),
    );
    expect(mockNavigation.navigate).not.toHaveBeenCalledWith(
      "Feed",
      expect.anything(),
    );
  });

  it("a double tap on a card's community pushes ONE Community screen", async () => {
    mockNavigation.push.mockClear();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const getCommunity = jest.fn(async () => {
      await gate;
      return tech;
    });
    renderWithAdapters(<FeedScreen {...feedProps} />, {
      adapters: makeAdapters({
        lemmy: {
          getFeed: async () => ({ items: posts, nextCursor: undefined }),
          getCommunity,
        },
      }),
      initialSource: "lemmy",
    });
    await screen.findByText("A local image post");
    const name = screen.getAllByText("technology", {
      includeHiddenElements: true,
    })[0];
    fireEvent.press(name);
    fireEvent.press(name);
    await act(async () => release());
    await waitFor(() => expect(mockNavigation.push).toHaveBeenCalledTimes(1));
    expect(getCommunity).toHaveBeenCalledTimes(1);
  });

  it("unmounting sheds only this screen's AI prefetch jobs (owner-scoped)", async () => {
    const shed = jest.spyOn(aiQueue, "shedPrefetch");
    const view = renderWithAdapters(<FeedScreen {...feedProps} />, {
      adapters: lemmyFeed(),
      initialSource: "lemmy",
    });
    await screen.findByText("A local image post");
    view.unmount();
    expect(shed).toHaveBeenCalledTimes(1);
    // Never the global, owner-less shed that also dropped the root's backlog.
    expect(shed.mock.calls[0][0]).toEqual(expect.any(Object));
    shed.mockRestore();
  });
});

// ── Onboarding-aware feed (firstRunFeed) ───────────────────────────────────

describe("FeedScreen — after onboarding", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetHints();
    setPangramState({ phase: "none" });
    __resetFirstRunForTests();
  });
  afterEach(() => jest.restoreAllMocks());

  const onboarded = (over: Parameters<typeof updateFirstRun>[0] = {}): void => {
    updateFirstRun({ status: "done", launchesSinceDone: 0, ...over });
  };

  it("the very first session opens clean: no AI pitch, no tip", async () => {
    onboarded({ choices: { aiLens: "later" } });
    renderWithAdapters(<FeedScreen {...feedProps} />, {
      adapters: lemmyFeed(),
      initialSource: "lemmy",
    });
    await screen.findByText("A local image post");
    expect(screen.queryByTestId("promo-ai-lens")).toBeNull();
    expect(screen.queryByTestId("promo-tip")).toBeNull();
  });

  it("from the next launch the tip shows; 'Maybe later' brings the pitch back after 3 launches", async () => {
    onboarded({ launchesSinceDone: 1, choices: { aiLens: "later" } });
    const first = renderWithAdapters(<FeedScreen {...feedProps} />, {
      adapters: lemmyFeed(),
      initialSource: "lemmy",
    });
    await screen.findByText("A local image post");
    expect(screen.getByTestId("promo-tip")).toBeTruthy();
    expect(screen.queryByTestId("promo-ai-lens")).toBeNull();
    first.unmount();

    onboarded({ launchesSinceDone: 3, choices: { aiLens: "later" } });
    renderWithAdapters(<FeedScreen {...feedProps} />, {
      adapters: lemmyFeed(),
      initialSource: "lemmy",
    });
    await screen.findByText("A local image post");
    expect(screen.getByTestId("promo-ai-lens")).toBeTruthy();
  });

  it("'No thanks' to AI Lens never pitches it again", async () => {
    onboarded({ launchesSinceDone: 9, choices: { aiLens: "no" } });
    renderWithAdapters(<FeedScreen {...feedProps} />, {
      adapters: lemmyFeed(),
      initialSource: "lemmy",
    });
    await screen.findByText("A local image post");
    expect(screen.queryByTestId("promo-ai-lens")).toBeNull();
    expect(screen.getByTestId("promo-tip")).toBeTruthy();
  });

  it("a Lemmy-only choice never offers Reddit", async () => {
    onboarded({ choices: { sources: "lemmy" } });
    renderWithAdapters(<FeedScreen {...feedProps} />, {
      adapters: lemmyFeed(),
      initialScope: "all",
    });
    await screen.findByText("A local image post");
    expect(screen.queryByTestId("promo-add-reddit")).toBeNull();
  });

  it("a forced skip offers to finish setup; Continue restarts onboarding", async () => {
    updateFirstRun({ status: "skipped", forcedSkip: true });
    renderWithAdapters(<FeedScreen {...feedProps} />, {
      adapters: lemmyFeed(),
      initialSource: "lemmy",
    });
    await screen.findByText("A local image post");
    expect(screen.getByTestId("promo-finish-setup")).toBeTruthy();
    fireEvent.press(screen.getByLabelText("Continue setup"));
    expect(getFirstRun().status).toBe("pending");
    expect(mockNavigation.navigate).toHaveBeenCalledWith("Onboarding");
  });

  it("a finish-setup 'Not now' retires the card", async () => {
    updateFirstRun({ status: "skipped", forcedSkip: true });
    renderWithAdapters(<FeedScreen {...feedProps} />, {
      adapters: lemmyFeed(),
      initialSource: "lemmy",
    });
    await screen.findByText("A local image post");
    fireEvent.press(screen.getByLabelText("Not now"));
    expect(hasSeenHint("feed.finishSetup")).toBe(true);
    expect(screen.queryByTestId("promo-finish-setup")).toBeNull();
  });

  it("a guest's picks become their home: Subscribed reads the starter group", async () => {
    const picks = [
      { source: "lemmy" as const, instance: "lemmy.world", name: "technology" },
    ];
    onboarded({ choices: { picks } });
    // Onboarding saves the picks as the (editable) "Your communities" group.
    await saveGroup({
      id: "starter",
      name: "Your communities",
      members: picks,
    });
    const getFeed = jest.fn(async () => ({
      items: posts,
      nextCursor: undefined,
    }));
    renderWithAdapters(<FeedScreen {...feedProps} />, {
      adapters: makeAdapters({
        lemmy: {
          getFeed,
          resolveRemoteUrl: async () => ({ kind: "community", id: tech.id }),
        } as any,
      }),
      initialScope: "lemmy",
    });
    await screen.findByText("A local image post");
    expect(getFeed).toHaveBeenCalledWith(
      expect.objectContaining({ communityId: tech.id }),
      expect.anything(),
    );
    // No All-feed listing was fetched instead.
    expect(getFeed).not.toHaveBeenCalledWith(
      expect.objectContaining({ listingType: "All" }),
      expect.anything(),
    );
    const header = screen.getByTestId("feed-header");
    expect(within(header).getByText("Subscribed")).toBeTruthy();
    expect(
      within(header).getByText("Your communities · 1 communities"),
    ).toBeTruthy();
  });

  it("with the starter group deleted a guest's Subscribed falls back to All", async () => {
    await removeGroup("starter");
    onboarded({
      choices: {
        picks: [
          { source: "lemmy", instance: "lemmy.world", name: "technology" },
        ],
      },
    });
    const getFeed = jest.fn(async () => ({
      items: posts,
      nextCursor: undefined,
    }));
    renderWithAdapters(<FeedScreen {...feedProps} />, {
      adapters: makeAdapters({ lemmy: { getFeed } }),
      initialScope: "lemmy",
    });
    await screen.findByText("A local image post");
    expect(getFeed).toHaveBeenCalledWith(
      expect.objectContaining({ listingType: "All" }),
      expect.anything(),
    );
  });

  it("an unreachable Lemmy home shows a neutral state with Retry and another instance", async () => {
    onboarded();
    let down = true;
    const getFeed = jest.fn(async () => {
      if (down) throw new NetworkError("Couldn't reach lemmy.world.");
      return { items: posts, nextCursor: undefined };
    });
    renderWithAdapters(<FeedScreen {...feedProps} />, {
      adapters: makeAdapters({ lemmy: { getFeed } }),
      initialScope: "lemmy",
    });
    expect(
      await screen.findByText("Can't reach lemmy.world right now"),
    ).toBeTruthy();
    expect(screen.queryByText("Couldn't load your feed")).toBeNull();

    fireEvent.press(screen.getByLabelText("Try another instance"));
    expect(screen.getByTestId("lemmy-instance-picker")).toBeTruthy();
    fireEvent.press(screen.getByLabelText("Close instance picker"));
    expect(screen.queryByTestId("lemmy-instance-picker")).toBeNull();

    down = false;
    fireEvent.press(screen.getByLabelText("Retry"));
    expect(await screen.findByText("A local image post")).toBeTruthy();
  });

  it("a community feed that can't be reached names its own host, no instance switch", async () => {
    onboarded();
    renderWithAdapters(
      <FeedScreen
        navigation={mockNavigation as any}
        route={communityRoute(tech) as any}
      />,
      {
        adapters: makeAdapters({
          lemmy: {
            getFeed: async () => {
              throw new NetworkError("timed out");
            },
          },
        }),
        initialSource: "lemmy",
      },
    );
    expect(
      await screen.findByText("Can't reach lemmy.world right now"),
    ).toBeTruthy();
    expect(screen.queryByLabelText("Try another instance")).toBeNull();
  });
});
