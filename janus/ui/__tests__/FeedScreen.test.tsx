import React from "react";
import { TextInput } from "react-native";
import { screen, fireEvent, waitFor, act } from "@testing-library/react-native";
import { FeedScreen } from "../screens/FeedScreen";
import {
  renderWithAdapters,
  makeAdapters,
  mockNavigation,
  mockRoute,
} from "./testUtils";
import { mapLemmyPost } from "../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../sources/lemmy/__fixtures__/lemmySamples";
import { ForbiddenError, NetworkError } from "../../core/errors";
import { SettingsProvider, useSettings } from "../SettingsContext";
import { DEFAULT_SETTINGS, type JanusSettings } from "../../app/settingsStore";
import {
  __resetCommunityPrefs,
  getCommunityView,
} from "../../app/communityPrefs";
import { getReelSession, __resetReelSession } from "../reelSession";
import { Vote } from "../../core/vote";
import type { Community } from "../../core/model";
import { buildId } from "../../core/ids";
import { hasSeenHint } from "../../app/hints";
import { setPangramState } from "../../app/pangramModel";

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
    fireEvent.press(screen.getByLabelText("Set up AI Lens"));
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

    // Lemmy sort chip present immediately (in the header during loading).
    expect(screen.getByText("Active")).toBeTruthy();
    // Posts arrive asynchronously.
    expect(await screen.findByText("A local image post")).toBeTruthy();
    expect(screen.getByText("A federated link post")).toBeTruthy();
  });

  it("toggles to gallery view, showing image cells", async () => {
    const adapters = makeAdapters({
      lemmy: { getFeed: async () => ({ items: posts, nextCursor: "c2" }) },
    });
    renderWithAdapters(<FeedScreen {...feedProps} />, {
      adapters,
      initialSource: "lemmy",
    });
    await screen.findByText("A local image post"); // list view first
    fireEvent.press(screen.getByLabelText("Switch to gallery view"));
    expect(
      screen.getByLabelText(/image post: A local image post/),
    ).toBeTruthy();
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
        getFeed: async () => ({ items: [redditPost], nextCursor: undefined }),
      },
      lemmy: {
        getFeed: async () => ({ items: [posts[0]], nextCursor: undefined }),
      },
    });
    renderWithAdapters(<FeedScreen {...feedProps} />, {
      adapters,
      initialScope: "all",
    });
    // Unified sorts (not the Lemmy-specific "Active").
    expect(screen.getByText("Hot")).toBeTruthy();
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
    // No window control until a windowed sort is active.
    expect(screen.queryByLabelText(/Time window:/)).toBeNull();

    // Pick "Top": the window chip appears at the user's sticky default (day).
    fireEvent.press(screen.getByLabelText("Sort by Top"));
    await waitFor(() =>
      expect(getFeed).toHaveBeenCalledWith(
        expect.objectContaining({ sort: "top", timeWindow: "day" }),
        expect.anything(),
      ),
    );
    expect(screen.getByLabelText(/Time window: Today/)).toBeTruthy();

    // Open the sheet and switch to "This Week" → Lemmy will map this to TopWeek.
    fireEvent.press(screen.getByLabelText(/Time window: Today/));
    fireEvent.press(screen.getByText("This Week"));
    await waitFor(() =>
      expect(getFeed).toHaveBeenCalledWith(
        expect.objectContaining({ sort: "top", timeWindow: "week" }),
        expect.anything(),
      ),
    );
  });

  it("keeps the time-window picker visible in gallery mode", async () => {
    const adapters = makeAdapters({
      lemmy: { getFeed: async () => ({ items: posts, nextCursor: undefined }) },
    });
    renderWithAdapters(<FeedScreen {...feedProps} />, {
      adapters,
      initialSource: "lemmy",
    });
    await screen.findByText("A local image post");
    fireEvent.press(screen.getByLabelText("Sort by Top"));
    await screen.findByLabelText(/Time window: Today/);
    // The sort/window toolbar lives above the body, so it survives the layout
    // toggle — Top + a window is selectable whether you browse as list or grid.
    fireEvent.press(screen.getByLabelText("Switch to gallery view"));
    expect(screen.getByLabelText(/Time window: Today/)).toBeTruthy();
    expect(screen.getByLabelText("Sort by Top")).toBeTruthy();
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
    expect(screen.getByLabelText("Switch to list view")).toBeTruthy();
  });

  it("remembers the view per community when toggled there", async () => {
    const tech = {
      id: posts[0].community.id,
      source: "lemmy",
      instance: "lemmy.world",
      name: "technology",
      handle: "technology",
    } as unknown as Community;
    const navigation = { ...mockNavigation, setParams: jest.fn() };
    renderWithAdapters(
      withSettings(
        <FeedScreen
          navigation={navigation as any}
          route={mockRoute({ openCommunity: tech }) as any}
        />,
      ),
      { adapters: lemmyFeed(), initialSource: "lemmy" },
    );
    await screen.findByText("A local image post");
    fireEvent.press(screen.getByLabelText("Switch to gallery view"));
    expect(
      screen.getByLabelText(/image post: A local image post/),
    ).toBeTruthy();
    await waitFor(async () =>
      expect(await getCommunityView(tech.id)).toBe("gallery"),
    );
    // The global default is untouched — only this community remembers it.
    expect(liveSettings.defaultFeedView).toBe("list");
  });

  it("the density toggle writes the live postLayout setting", async () => {
    renderWithAdapters(
      withSettings(<FeedScreen {...feedProps} />, { postLayout: "compact" }),
      { adapters: lemmyFeed(), initialSource: "lemmy" },
    );
    await screen.findByText("A local image post");
    fireEvent.press(screen.getByLabelText("Switch to comfortable cards"));
    expect(liveSettings.postLayout).toBe("comfortable");
    expect(screen.getByLabelText("Switch to compact cards")).toBeTruthy();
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
    fireEvent.press(screen.getByLabelText("Sort by New"));
    await waitFor(() =>
      expect(
        screen.getByLabelText("Sort by New").props.accessibilityState,
      ).toMatchObject({ selected: true }),
    );
    act(() => setSettings({ defaultPostSort: "top" }));
    expect(
      screen.getByLabelText("Sort by New").props.accessibilityState,
    ).toMatchObject({ selected: true });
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

    // A vote in the reel flows back into the feed's posts.
    act(() =>
      session.onVote!(posts[0].id, {
        userVote: Vote.Up,
        score: 99,
        saved: true,
      }),
    );
    expect(session.getPosts().find((p) => p.id === posts[0].id)?.score).toBe(
      99,
    );

    view.unmount();
    expect(getReelSession(sessionId)).toBeNull();
  });

  it("a guest's blocked Reddit shows Lemmy posts and a quiet banner, not an error", async () => {
    const adapters = makeAdapters({
      reddit: {
        getFeed: async () => {
          throw new ForbiddenError();
        },
      },
      lemmy: { getFeed: async () => ({ items: posts, nextCursor: undefined }) },
    });
    renderWithAdapters(<FeedScreen {...feedProps} />, {
      adapters,
      initialScope: "all",
    });
    expect(await screen.findByText("A local image post")).toBeTruthy();
    expect(
      screen.getByText(
        "Reddit isn't loading (blocked without sign-in). Showing Lemmy only.",
      ),
    ).toBeTruthy();
    expect(screen.getByLabelText("Sign in")).toBeTruthy();
    expect(screen.queryByText("Access blocked")).toBeNull();

    fireEvent.press(screen.getByTestId("feed-partial-failure-dismiss"));
    expect(screen.queryByText(/Reddit isn't loading/)).toBeNull();
    expect(screen.getByText("A local image post")).toBeTruthy();
  });

  it("when every source fails, the error names each source and its reason", async () => {
    const adapters = makeAdapters({
      reddit: {
        getFeed: async () => {
          throw new ForbiddenError();
        },
      },
      lemmy: {
        getFeed: async () => {
          throw new NetworkError("Couldn't reach lemmy.world.");
        },
      },
    });
    renderWithAdapters(<FeedScreen {...feedProps} />, {
      adapters,
      initialScope: "all",
    });
    expect(await screen.findByText("Couldn't load your feed")).toBeTruthy();
    expect(
      screen.getByText(
        "Reddit blocked the request (sign in to Reddit to include it). lemmy.world couldn't be reached.",
      ),
    ).toBeTruthy();
    expect(screen.getByLabelText("Retry")).toBeTruthy();
    expect(screen.getByLabelText("Sign in to Reddit")).toBeTruthy();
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
    await new Promise((r) => setTimeout(r, 350));
    expect(focus).not.toHaveBeenCalled();
    fireEvent.press(
      screen.getByTestId("drawer-scrim", { includeHiddenElements: true }),
    );
    expect(drawer().props.accessibilityViewIsModal).toBe(false);

    fireEvent.press(
      screen.getByTestId("feed-title", { includeHiddenElements: true }),
    );
    expect(drawer().props.accessibilityViewIsModal).toBe(true);
    await waitFor(() => expect(focus).toHaveBeenCalled());
  });
});
