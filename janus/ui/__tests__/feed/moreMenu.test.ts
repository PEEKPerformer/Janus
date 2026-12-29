import { communityMuteIdsFor } from "../../postFilters";
import {
  buildFeedMoreItems,
  type MoreMenuInput,
} from "../../screens/feed/moreMenu";
import { FEED_ROUTE_CAPS } from "../../screens/feed/feedRoute";
import { makeMockAdapter } from "../testUtils";
import { DEFAULT_SETTINGS } from "../../../app/settingsStore";
import type { Community } from "../../../core/model";

const guestReddit = makeMockAdapter("reddit");
const signedReddit = makeMockAdapter("reddit", {
  account: { ...guestReddit.account, isGuest: false },
  addToMultireddit: jest.fn(),
} as any);
const lemmy = makeMockAdapter("lemmy");
const wikiReddit = makeMockAdapter("reddit", {
  getWikiPage: jest.fn(),
} as any);

const lemmyCommunity = {
  id: "lemmy:lemmy.world:community:7",
  source: "lemmy",
  instance: "lemmy.world",
  name: "technology",
  handle: "technology",
} as unknown as Community;
const redditCommunity = {
  id: "reddit:www.reddit.com:community:pics",
  source: "reddit",
  instance: "www.reddit.com",
  name: "pics",
  handle: "r/pics",
} as unknown as Community;

function input(over: Partial<MoreMenuInput> = {}): MoreMenuInput {
  return {
    caps: FEED_ROUTE_CAPS.root,
    community: null,
    communityAdapter: null,
    group: null,
    multi: null,
    effectiveMode: "all",
    mode: "all",
    canFollow: false,
    following: false,
    toggleFollow: jest.fn(async () => {}),
    reddit: guestReddit,
    openMultiPicker: jest.fn(async () => {}),
    layout: "cards",
    chooseLayout: jest.fn(),
    hideSeenPosts: false,
    toggleHideSeen: jest.fn(),
    targetLabel: "All",
    communityMuteIds: [],
    mute: jest.fn(),
    unmuteCommunity: jest.fn(),
    selectScope: jest.fn(),
    clearCommunity: jest.fn(),
    navigation: { navigate: jest.fn(), goBack: jest.fn() } as any,
    ...over,
  };
}
const labels = (i: MoreMenuInput) => buildFeedMoreItems(i).map((x) => x.label);
const LAYOUT = ["Cards", "Compact", "Gallery", "Hide read posts"];

describe("buildFeedMoreItems", () => {
  it("root home feed: layout, hide-read, Settings", () => {
    expect(labels(input())).toEqual([...LAYOUT, "Settings"]);
  });

  it("gives the layout / hide-read / Settings items stable testIDs + selected", () => {
    const items = buildFeedMoreItems(input({ layout: "compact" }));
    expect(items.map((x) => x.testID)).toEqual([
      "feed-layout-cards",
      "feed-layout-compact",
      "feed-layout-gallery",
      "feed-hide-read",
      "feed-menu-settings",
    ]);
    expect(items.filter((x) => x.selected).map((x) => x.testID)).toEqual([
      "feed-layout-compact",
    ]);
  });

  it("root feed scoped to a group or multi: Back to <mode>", () => {
    const i = input({
      group: { id: "g", name: "G", members: [] },
      effectiveMode: "subscribed",
      mode: "subscribed",
    });
    expect(labels(i)).toEqual([...LAYOUT, "Back to Subscribed", "Settings"]);
    buildFeedMoreItems(i)
      .find((x) => x.label === "Back to Subscribed")!
      .onPress();
    expect(i.selectScope).toHaveBeenCalledWith("subscribed");
    expect(
      labels(input({ multi: { id: "m" } as any, effectiveMode: "local" })),
    ).toEqual([...LAYOUT, "Back to Local", "Settings"]);
  });

  it("root feed scoped to a community: community actions first, Mute last", () => {
    const i = input({
      community: lemmyCommunity,
      communityAdapter: lemmy,
      targetLabel: "technology",
    });
    expect(labels(i)).toEqual([
      "About",
      "Share",
      ...LAYOUT,
      "Back to All",
      "Settings",
      "Mute technology",
    ]);
    // Muting on the root clears the community in place.
    buildFeedMoreItems(i).at(-1)!.onPress();
    expect(i.mute).toHaveBeenCalledWith(
      "mutedCommunities",
      lemmyCommunity.id,
      "technology",
    );
    expect(i.clearCommunity).toHaveBeenCalled();
    expect(i.navigation.goBack).not.toHaveBeenCalled();
  });

  it("Community route: no Back/Settings; following + Reddit signed in + wiki", () => {
    const i = input({
      caps: FEED_ROUTE_CAPS.community,
      community: redditCommunity,
      communityAdapter: wikiReddit,
      canFollow: true,
      following: true,
      reddit: signedReddit,
      targetLabel: "r/pics",
    });
    expect(labels(i)).toEqual([
      "About",
      "Wiki",
      "Unfollow r/pics",
      "Share",
      "Add to multireddit",
      ...LAYOUT,
      "Mute r/pics",
    ]);
    const items = buildFeedMoreItems(i);
    items.find((x) => x.label === "Mute r/pics")!.onPress();
    expect(i.navigation.goBack).toHaveBeenCalled();
    expect(i.clearCommunity).not.toHaveBeenCalled();
    items.find((x) => x.label === "Unfollow r/pics")!.onPress();
    expect(i.toggleFollow).toHaveBeenCalled();
    items.find((x) => x.label === "Add to multireddit")!.onPress();
    expect(i.openMultiPicker).toHaveBeenCalledWith(redditCommunity);
  });

  it("not following (or a guest): no Unfollow; a guest Reddit gets no multireddit", () => {
    const i = input({
      caps: FEED_ROUTE_CAPS.community,
      community: redditCommunity,
      communityAdapter: guestReddit,
      canFollow: true,
      following: false,
      targetLabel: "r/pics",
    });
    expect(labels(i)).toEqual(["About", "Share", ...LAYOUT, "Mute r/pics"]);
  });

  it("an already-muted community offers Unmute instead", () => {
    const i = input({
      caps: FEED_ROUTE_CAPS.community,
      community: lemmyCommunity,
      communityAdapter: lemmy,
      targetLabel: "technology",
      communityMuteIds: ["x" as any],
    });
    const items = buildFeedMoreItems(i);
    expect(items.at(-1)!.label).toBe("Unmute technology");
    expect(items.some((x) => x.label === "Mute technology")).toBe(false);
    items.at(-1)!.onPress();
    expect(i.unmuteCommunity).toHaveBeenCalledWith(["x"], "technology");
  });

  it("marks the current layout and hide-read state", () => {
    const items = buildFeedMoreItems(
      input({ layout: "gallery", hideSeenPosts: true }),
    );
    const sel = Object.fromEntries(items.map((x) => [x.label, !!x.selected]));
    expect(sel).toMatchObject({
      Cards: false,
      Compact: false,
      Gallery: true,
      "Hide read posts": true,
    });
  });
});

describe("communityMuteIdsFor", () => {
  it("matches a mute made through another instance; none without a community", () => {
    const filters = {
      ...DEFAULT_SETTINGS.filters,
      mutedCommunities: ["lemmy:lemmy.ml:community:99" as any],
      mutedLabels: { "lemmy:lemmy.ml:community:99": "technology@lemmy.world" },
    };
    const remote = {
      ...lemmyCommunity,
      handle: "technology",
    } as Community;
    expect(communityMuteIdsFor(filters, remote)).toEqual([
      "lemmy:lemmy.ml:community:99",
    ]);
    expect(communityMuteIdsFor(filters, null)).toEqual([]);
  });
});
