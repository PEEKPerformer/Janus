import { FEED_ROUTE_CAPS, feedRouteOf } from "../../screens/feed/feedRoute";

describe("feedRoute", () => {
  it("caps table (root vs pushed Community)", () => {
    // Pinned explicitly: every root-vs-Community difference lives here.
    expect(FEED_ROUTE_CAPS).toEqual({
      root: {
        kind: "root",
        hasDrawer: true,
        hasBack: false,
        titleAction: "jumpToCommunity",
        canRescope: true,
        menuHasSettings: true,
        onMuteShown: "clearCommunity",
        rootPromos: true,
      },
      community: {
        kind: "community",
        hasDrawer: false,
        hasBack: true,
        titleAction: "about",
        canRescope: false,
        menuHasSettings: false,
        onMuteShown: "goBack",
        rootPromos: false,
      },
    });
  });

  it("feedRouteOf reads the Community route's community; anything else is root", () => {
    const c = { id: "c1" };
    expect(
      feedRouteOf({
        key: "k",
        name: "Community",
        params: { community: c },
      } as any),
    ).toEqual({ kind: "community", community: c });
    expect(feedRouteOf({ key: "k", name: "Feed" } as any)).toEqual({
      kind: "root",
      community: null,
    });
  });
});
