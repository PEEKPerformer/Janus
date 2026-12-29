import React from "react";
import { act, fireEvent, screen } from "@testing-library/react-native";

import { CommunityAboutScreen } from "../screens/CommunityAboutScreen";
import { cachedCommunity } from "../../app/communityAbout";
import { COMMUNITY_ABOUT_CACHE } from "../../app/contentCaches";
import {
  emitSubscriptionChanged,
  onSubscriptionChanged,
} from "../../app/subscriptionEvents";
import type { Community } from "../../core/model";
import type { SourceAdapter } from "../../core/adapter";
import {
  makeAdapters,
  makeMockAdapter,
  mockNavigation,
  mockRoute,
  renderWithAdapters,
} from "./testUtils";

const community = {
  id: "lemmy:lemmy.world:community:7",
  dedupKey: "https://lemmy.world/c/technology",
  source: "lemmy",
  instance: "lemmy.world",
  name: "technology",
  handle: "technology",
  title: "Technology",
  description: { text: "Short blurb" },
  subscriberCount: 10,
  subscription: "none",
  isNSFW: false,
} as unknown as Community;

function about(
  over: Partial<SourceAdapter>,
  params: object = {},
  seed: Community = community,
) {
  return renderWithAdapters(
    <CommunityAboutScreen
      navigation={mockNavigation as any}
      route={mockRoute({ community: seed, ...params }) as any}
    />,
    {
      adapters: makeAdapters({
        lemmy: {
          account: { ...makeMockAdapter("lemmy").account, isGuest: false },
          getCommunity: async () => community,
          searchCommunities: async () => ({ items: [] }),
          ...over,
        },
      }),
    },
  );
}

beforeEach(() => {
  COMMUNITY_ABOUT_CACHE.removeWhere(() => true);
  mockNavigation.push.mockClear();
});

describe("CommunityAboutScreen", () => {
  it("following tells the rest of the app, and is remembered", async () => {
    const heard: unknown[] = [];
    const off = onSubscriptionChanged((c) => heard.push(c));
    const setSubscription = jest.fn(async () => community);
    const view = about({ setSubscription });
    await act(async () => {});
    fireEvent.press(screen.getByLabelText("Follow technology"));
    await act(async () => {});
    expect(setSubscription).toHaveBeenCalledWith(community.id, true);
    expect(heard).toEqual([
      {
        communityId: community.id,
        subscribed: true,
        community: { ...community, subscription: "subscribed" },
      },
    ]);
    off();
    // Reopened within the refetch floor, it paints the stored copy.
    expect(cachedCommunity(community.id)?.subscription).toBe("subscribed");
    view.unmount();
    about({ setSubscription });
    expect(screen.getByLabelText("Unfollow technology")).toBeTruthy();
    await act(async () => {});
  });

  it("hears a follow made on the feed under it", async () => {
    about({});
    await act(async () => {});
    act(() =>
      emitSubscriptionChanged({ communityId: community.id, subscribed: true }),
    );
    expect(screen.getByLabelText("Unfollow technology")).toBeTruthy();
  });

  it("shows what the tapped row knew when the full page can't be had", async () => {
    about({
      getCommunity: async () => {
        throw new Error("refused");
      },
    });
    expect(screen.getByText("Technology")).toBeTruthy();
    await act(async () => {});
    expect(screen.getByText("Short blurb")).toBeTruthy();
    expect(screen.queryByTestId("error-view")).toBeNull();
  });

  it("offers the posts only when opened away from the community's feed", async () => {
    const plain = about({});
    await act(async () => {});
    expect(screen.queryByLabelText("Posts in technology")).toBeNull();
    plain.unmount();
    about({}, { offerPosts: true });
    await act(async () => {});
    fireEvent.press(screen.getByLabelText("Posts in technology"));
    expect(mockNavigation.push).toHaveBeenCalledWith("Community", {
      community,
    });
  });
});
