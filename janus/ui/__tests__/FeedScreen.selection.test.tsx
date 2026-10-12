import React from "react";
import { act, screen, waitFor } from "@testing-library/react-native";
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
    act(() => mockDrawer.props!.onSelectScope("all"));
    await act(async () => release());
    await act(async () => {});

    expect(getCommunity).toHaveBeenCalledTimes(1);
    expect(mockDrawer.props!.currentCommunityId).toBeUndefined();
    expect(getFeed).not.toHaveBeenCalledWith(
      expect.objectContaining({ communityId: tech.id }),
      expect.anything(),
    );
  });

  it("a favorite with no competing selection still opens once hydrated", async () => {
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
