import { useLayoutEffect } from "react";

import type { SwipeConfig } from "../../../app/settingsStore";
import type { SourceAdapter } from "../../../core/adapter";
import { swipeSides } from "../../swipeVote";
import type { FeedNavigation, ViewMode } from "./types";

/**
 * Where a swipe back may start on a pushed Community. JanusApp keeps it at the
 * screen's edge whenever the swipe settings give rows the drag to the right,
 * which is all it can know. Here the rows are known too: a guest's don't swipe,
 * and the gallery has none, so there it starts from anywhere, as iOS has it.
 */
export function useSwipeBack({
  navigation,
  hasBack,
  viewMode,
  communityAdapter,
  swipe,
}: {
  navigation: FeedNavigation;
  /** Not on the root feed: nothing to go back to. */
  hasBack: boolean;
  viewMode: ViewMode;
  communityAdapter: SourceAdapter | null;
  swipe: SwipeConfig;
}): void {
  const rowsTakeIt =
    viewMode === "list" &&
    communityAdapter?.account.isGuest === false &&
    swipeSides(swipe).right;
  useLayoutEffect(() => {
    if (hasBack)
      navigation.setOptions({ fullScreenGestureEnabled: !rowsTakeIt });
  }, [navigation, hasBack, rowsTakeIt]);
}
