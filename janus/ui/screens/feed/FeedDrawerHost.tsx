import React from "react";
import { GestureDetector } from "react-native-gesture-handler";

import {
  CommunityDrawer,
  type DrawerMotion,
} from "../../components/CommunityDrawer";
import { readLaterCount } from "../../../app/readLater";
import type { FeedGroup } from "../../../app/feedGroups";
import type { FeedMode } from "../../feedSources";
import type { FeedDrawerNav } from "./useFeedDrawer";
import type { FeedSelection } from "./useFeedSelection";

/**
 * Wraps the feed content in the drawer's left-edge pan — root feed only; a
 * pushed community leaves the left edge to the native swipe-back (X2).
 */
export function FeedEdgePan({
  enabled,
  gesture,
  children,
}: {
  enabled: boolean;
  gesture: DrawerMotion["edgePan"];
  children: React.ReactElement;
}) {
  return enabled ? (
    <GestureDetector gesture={gesture}>{children}</GestureDetector>
  ) : (
    children
  );
}

/**
 * The root feed's <CommunityDrawer>, rendered last so it overlays everything.
 * Every callback passed in must be stable (the drawer is React.memo'd, D4).
 * The Read Later count is read only while the drawer is open.
 */
export function FeedDrawerHost({
  drawer,
  selection: sel,
  groups,
  effectiveMode,
}: {
  drawer: {
    open: boolean;
    focusSearch: boolean;
    onOpenChange: (next: boolean) => void;
    motion: DrawerMotion;
    openOwnProfile: (() => void) | undefined;
    nav: FeedDrawerNav;
  };
  /** The feed selection and its stable select* callbacks. */
  selection: Pick<
    FeedSelection,
    | "community"
    | "multi"
    | "group"
    | "selectScope"
    | "selectGroup"
    | "selectCommunity"
    | "selectMulti"
    | "selectFavorite"
  >;
  groups: FeedGroup[];
  effectiveMode: FeedMode;
}) {
  const { community, multi, group } = sel;
  return (
    <CommunityDrawer
      open={drawer.open}
      onOpenChange={drawer.onOpenChange}
      motion={drawer.motion}
      edgeSwipeEnabled={false}
      focusSearch={drawer.focusSearch}
      groups={groups}
      currentMode={effectiveMode}
      currentGroupId={group?.id}
      currentCommunityId={community?.id ?? multi?.id}
      hasActiveSelection={!!community || !!group || !!multi}
      onSelectScope={sel.selectScope}
      onSelectGroup={sel.selectGroup}
      onSelectCommunity={sel.selectCommunity}
      onSelectMulti={sel.selectMulti}
      onSelectFavorite={sel.selectFavorite}
      onOpenSettings={drawer.nav.settings}
      onOpenReadLater={drawer.nav.readLater}
      readLaterCount={drawer.open ? readLaterCount() : 0}
      onOpenWatches={drawer.nav.watches}
      onOpenBriefing={drawer.nav.briefing}
      onOpenPlaneMode={drawer.nav.planeMode}
      onOpenSearchScreen={drawer.nav.searchScreen}
      onOpenAbout={drawer.nav.about}
      onOpenProfile={drawer.openOwnProfile}
    />
  );
}
