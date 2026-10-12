import type { RootStackParamList } from "../../types";
import type { Community } from "../../../core/model";
import type { FeedProps, FeedRouteKind } from "./types";

/**
 * Every difference between the root feed and a pushed Community screen (X2),
 * in one table. The Community route is this screen pushed for one community —
 * a back chevron instead of the drawer, so swipe-back returns to where you
 * were.
 */
export interface FeedRouteCaps {
  kind: FeedRouteKind;
  /** The hamburger, the left-edge pan and the <CommunityDrawer>. */
  hasDrawer: boolean;
  /** ScreenHeader back chevron → goBack. */
  hasBack: boolean;
  /** Title tap: the drawer's community jumper, or the community's About page. */
  titleAction: "jumpToCommunity" | "about";
  /** ⋯ "Back to <mode>" (re-scope the feed in place). */
  canRescope: boolean;
  /** ⋯ Settings. */
  menuHasSettings: boolean;
  /** Muting the shown community from ⋯: clear it in place, or pop back. */
  onMuteShown: "clearCommunity" | "goBack";
  /** The approval check and the approval / AI Lens / tip promos. */
  rootPromos: boolean;
}

export const FEED_ROUTE_CAPS: Record<FeedRouteKind, FeedRouteCaps> = {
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
};

/** Which route this is, and (for the Community route) its community. */
export function feedRouteOf(route: FeedProps["route"]): {
  kind: FeedRouteKind;
  community: Community | null;
} {
  const isCommunityRoute = route.name === "Community";
  return {
    kind: isCommunityRoute ? "community" : "root",
    community: isCommunityRoute
      ? (route.params as RootStackParamList["Community"]).community
      : null,
  };
}
