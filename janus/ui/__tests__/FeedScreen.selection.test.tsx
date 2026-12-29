import React from "react";
import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import * as SecureStore from "expo-secure-store";
import { FeedScreen } from "../screens/FeedScreen";
import {
  renderWithAdapters,
  makeAdapters,
  mockNavigation,
  mockRoute,
} from "./testUtils";
import { mapLemmyPost } from "../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../sources/lemmy/__fixtures__/lemmySamples";
import type { CommunityDrawerProps } from "../components/CommunityDrawer";
import { communitySnapshot, redditCommunityRef } from "../communityNav";
import { setCommunitySort } from "../../app/communityPrefs";
import { DEFAULT_SETTINGS, type JanusSettings } from "../../app/settingsStore";
import { SettingsProvider } from "../SettingsContext";
import type { Community } from "../../core/model";

// Capture the drawer's callbacks so a test can drive selections directly.
const mockDrawer: { props: CommunityDrawerProps | null } = { props: null };
jest.mock("../components/CommunityDrawer", () => {
  const actual = jest.requireActual("../components/CommunityDrawer");
  return {
    ...actual,
    CommunityDrawer: (props: CommunityDrawerProps) => {
      mockDrawer.props = props;
      return null;
    },
  };
});

const posts = lemmyListFixture.posts.map((pv: unknown) =>
  mapLemmyPost(pv, "lemmy.world"),
);

describe("FeedScreen — drawer selection races", () => {
  it("a favorite that resolves after you picked another feed doesn't yank you back", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const tech = {
      id: "lemmy:lemmy.world:community:7",
      source: "lemmy",
      instance: "lemmy.world",
      name: "technology",
      handle: "technology",
    };
    const getCommunity = jest.fn(async () => {
      await gate;
      return tech;
    });
    const getFeed = jest.fn(async () => ({
      items: posts,
      nextCursor: undefined,
    }));
    renderWithAdapters(
      <FeedScreen
        navigation={mockNavigation as any}
        route={mockRoute(undefined) as any}
      />,
      {
        adapters: makeAdapters({ lemmy: { getFeed, getCommunity } as any }),
        initialSource: "lemmy",
      },
    );
    await screen.findByText("A local image post");
    const drawer = mockDrawer.props!;

    // Tap a pinned favorite (slow hydration), then pick "All" before it lands.
    act(() =>
      drawer.onSelectFavorite({
        id: tech.id,
        source: "lemmy",
        instance: "lemmy.world",
        name: "technology",
        handle: "technology",
      } as any),
    );
    // It's on screen already; its lookup is what's still running.
    expect(mockDrawer.props!.currentCommunityId).toBe(tech.id);
    act(() => mockDrawer.props!.onSelectScope("all"));
    await act(async () => release());
    await act(async () => {});

    expect(getCommunity).toHaveBeenCalledTimes(1);
    expect(mockDrawer.props!.currentCommunityId).toBeUndefined();
  });

  it("a favorite opens at once and stays open once hydrated", async () => {
    const tech = {
      id: "lemmy:lemmy.world:community:7",
      source: "lemmy",
      instance: "lemmy.world",
      name: "technology",
      handle: "technology",
    };
    const getCommunity = jest.fn(async () => tech);
    const getFeed = jest.fn(async () => ({
      items: posts,
      nextCursor: undefined,
    }));
    renderWithAdapters(
      <FeedScreen
        navigation={mockNavigation as any}
        route={mockRoute(undefined) as any}
      />,
      {
        adapters: makeAdapters({ lemmy: { getFeed, getCommunity } as any }),
        initialSource: "lemmy",
      },
    );
    await screen.findByText("A local image post");
    act(() =>
      mockDrawer.props!.onSelectFavorite({
        id: tech.id,
        source: "lemmy",
        instance: "lemmy.world",
        name: "technology",
        handle: "technology",
      } as any),
    );
    await waitFor(() =>
      expect(mockDrawer.props!.currentCommunityId).toBe(tech.id),
    );
  });
});

describe("FeedScreen — a typed subreddit name", () => {
  const full = {
    ...communitySnapshot(redditCommunityRef("AskReddit")),
    subscription: "none",
  } as Community;
  /** r/askreddit's feed, whose lookup finds r/AskReddit at `release()`. */
  async function openTyped(settings: Partial<JanusSettings> = {}) {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const getCommunity = jest.fn(async () => {
      await gate;
      return full;
    });
    const getFeed = jest.fn(async () => ({ items: posts }));
    const community = communitySnapshot(redditCommunityRef("askreddit"));
    renderWithAdapters(
      <SettingsProvider initial={{ ...DEFAULT_SETTINGS, ...settings }}>
        <FeedScreen
          navigation={mockNavigation as any}
          route={{ key: "c", name: "Community", params: { community } } as any}
        />
      </SettingsProvider>,
      {
        adapters: makeAdapters({ reddit: { getFeed, getCommunity } as any }),
        initialSource: "reddit",
      },
    );
    await screen.findByText("A local image post");
    return {
      getFeed,
      land: async () => {
        await act(async () => release());
        await act(async () => {});
        expect(screen.getByText("r/AskReddit")).toBeTruthy();
      },
    };
  }

  it("opens on the sort you left it on, and loads once", async () => {
    await setCommunitySort(full.id, "post", "new");
    const { getFeed, land } = await openTyped();
    expect(getFeed).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: "new" }),
      expect.anything(),
    );
    const asked = getFeed.mock.calls.length;
    await land();
    expect(screen.getByText("A local image post")).toBeTruthy();
    expect(getFeed).toHaveBeenCalledTimes(asked);
  });

  it("keeps the sort you picked while it was being looked up", async () => {
    const { getFeed, land } = await openTyped({ rememberCommunitySort: false });
    fireEvent.press(screen.getByLabelText(/^Sort/));
    fireEvent.press(await screen.findByTestId("sort-option-new"));
    await act(async () => {});
    await land();
    expect(getFeed).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: "new" }),
      expect.anything(),
    );
    expect(screen.getByLabelText("Sort: New")).toBeTruthy();
  });
});

describe("FeedScreen — an empty custom feed", () => {
  it("offers to fill it instead of saying it has no posts", async () => {
    const empty = { id: "g9", name: "Cooking", members: [] };
    await SecureStore.setItemAsync(
      "janus.feedGroups.v1",
      JSON.stringify([empty]),
    );
    renderWithAdapters(
      <FeedScreen
        navigation={mockNavigation as any}
        route={mockRoute(undefined) as any}
      />,
      {
        adapters: makeAdapters({
          lemmy: { getFeed: async () => ({ items: posts }) },
        }),
        initialSource: "lemmy",
      },
    );
    await screen.findByText("A local image post");
    act(() => mockDrawer.props!.onSelectGroup(empty));
    expect(await screen.findByText("No communities yet")).toBeTruthy();
    fireEvent.press(screen.getByText("Add communities"));
    expect(mockNavigation.navigate).toHaveBeenCalledWith("SettingsPage", {
      page: "group",
      groupId: "g9",
    });
    await SecureStore.deleteItemAsync("janus.feedGroups.v1");
  });
});
