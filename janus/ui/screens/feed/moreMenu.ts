import { Share } from "react-native";

import { matchingMuteIds } from "../../postFilters";
import type { ActionItem } from "../../components/ActionSheet";
import type { FeedMode } from "../../feedSources";
import type { FeedGroup } from "../../../app/feedGroups";
import type { PostFilters } from "../../../app/settingsStore";
import type { SourceAdapter } from "../../../core/adapter";
import { isAccountSource, type JanusId } from "../../../core/ids";
import type { Community, Multireddit } from "../../../core/model";
import { HN_HOME } from "../../../sources/hn/ids";
import { communityShareUrl, MODE_LABELS } from "./constants";
import type { FeedRouteCaps } from "./feedRoute";
import type { MuteFn } from "./useMuteActions";
import type { FeedNavigation, Layout } from "./types";

export interface MoreMenuInput {
  caps: FeedRouteCaps;
  community: Community | null;
  /** Non-null whenever `community` is. */
  communityAdapter: SourceAdapter | null;
  group: FeedGroup | null;
  multi: Multireddit | null;
  effectiveMode: FeedMode;
  mode: FeedMode;
  canFollow: boolean;
  following: boolean;
  toggleFollow: () => Promise<void>;
  reddit: SourceAdapter;
  openMultiPicker: (c: Pick<Community, "id" | "handle">) => Promise<void>;
  layout: Layout;
  chooseLayout: (l: Layout) => void;
  hideSeenPosts: boolean;
  toggleHideSeen: () => void;
  targetLabel: string;
  communityMuteIds: JanusId[];
  mute: MuteFn;
  unmuteCommunity: (ids: JanusId[], label: string) => void;
  selectScope: (m: FeedMode) => void;
  clearCommunity: () => void;
  navigation: Pick<FeedNavigation, "navigate" | "goBack">;
}

/** Every stored mute that hides `community` (incl. ones made via another instance). */
export function communityMuteIdsFor(
  filters: PostFilters,
  community: Community | null,
): JanusId[] {
  if (!community) return [];
  // Hacker News is muted as one: its posts all say they're from the front page.
  const { id, handle } = community.source === "hn" ? HN_HOME : community;
  return matchingMuteIds(filters, "community", id, handle);
}

/**
 * The header ⋯ sheet (X3/X6): community actions (when scoped to one), the
 * Layout choice, hide-read, and on the root feed the way home and Settings;
 * finally Mute/Unmute for a community. The ORDER is user-facing — keep it.
 */
export function buildFeedMoreItems(i: MoreMenuInput): ActionItem[] {
  const {
    caps,
    community,
    communityAdapter,
    group,
    multi,
    effectiveMode,
    mode,
    canFollow,
    following,
    toggleFollow,
    reddit,
    openMultiPicker,
    layout,
    chooseLayout,
    hideSeenPosts,
    toggleHideSeen,
    targetLabel,
    communityMuteIds,
    mute,
    unmuteCommunity,
    selectScope,
    clearCommunity,
    navigation,
  } = i;
  const leaveMutedCommunity = () => {
    if (caps.onMuteShown === "goBack") navigation.goBack();
    else clearCommunity();
  };
  const moreItems: ActionItem[] = [];
  if (community) {
    const c = community;
    // A Hacker News section is a list, not a community: no rules, no members.
    if (isAccountSource(c.source))
      moreItems.push({
        label: "About",
        icon: "information-circle-outline",
        onPress: () => navigation.navigate("CommunityAbout", { community: c }),
      });
    if (
      communityAdapter!.capabilities.supportsWiki &&
      communityAdapter!.getWikiPage
    ) {
      moreItems.push({
        label: "Wiki",
        icon: "book-outline",
        onPress: () => navigation.navigate("Wiki", { community: c }),
      });
    }
    if (canFollow && following) {
      moreItems.push({
        label: `Unfollow ${c.handle}`,
        icon: "remove-circle-outline",
        onPress: () => void toggleFollow(),
      });
    }
    moreItems.push({
      label: "Share",
      icon: "share-outline",
      onPress: () => {
        const url = communityShareUrl(c);
        void Share.share({ url, message: url }).catch(() => {});
      },
    });
    if (
      c.source === "reddit" &&
      !reddit.account.isGuest &&
      reddit.addToMultireddit
    ) {
      moreItems.push({
        label: "Add to multireddit",
        icon: "albums-outline",
        onPress: () => void openMultiPicker(c),
      });
    }
  }
  moreItems.push(
    {
      label: "Cards",
      icon: "reorder-two-outline",
      selected: layout === "cards",
      hint: "Feed layout",
      testID: "feed-layout-cards",
      onPress: () => chooseLayout("cards"),
    },
    {
      label: "Compact",
      icon: "reorder-four-outline",
      selected: layout === "compact",
      hint: "Feed layout",
      testID: "feed-layout-compact",
      onPress: () => chooseLayout("compact"),
    },
    // Hacker News has no pictures to fill one with.
    ...(community?.source === "hn"
      ? []
      : [
          {
            label: "Gallery",
            icon: "grid-outline" as const,
            selected: layout === "gallery",
            hint: "Feed layout",
            testID: "feed-layout-gallery",
            onPress: () => chooseLayout("gallery"),
          },
        ]),
    {
      label: "Hide read posts",
      icon: "checkmark-done-outline",
      selected: hideSeenPosts,
      // An on/off option, not one of the layouts above: "checkbox, checked".
      role: "checkbox",
      testID: "feed-hide-read",
      onPress: toggleHideSeen,
    },
  );
  if (caps.canRescope && (community || group || multi)) {
    moreItems.push({
      label: `Back to ${MODE_LABELS[effectiveMode]}`,
      icon: "home-outline",
      onPress: () => selectScope(mode),
    });
  }
  if (caps.menuHasSettings) {
    moreItems.push({
      label: "Settings",
      icon: "settings-outline",
      testID: "feed-menu-settings",
      onPress: () => navigation.navigate("Settings"),
    });
  }
  if (community) {
    const c = community;
    // Reachable for an already-muted community (via Search or a link): offer
    // Unmute rather than a second Mute whose Undo would drop the original.
    if (communityMuteIds.length) {
      const ids = communityMuteIds;
      moreItems.push({
        label: `Unmute ${targetLabel}`,
        icon: "eye-outline",
        onPress: () => unmuteCommunity(ids, c.handle),
      });
    } else if (isAccountSource(c.source)) {
      moreItems.push({
        label: `Mute ${targetLabel}`,
        icon: "eye-off-outline",
        destructive: true,
        onPress: () => {
          mute("mutedCommunities", c.id, c.handle);
          leaveMutedCommunity();
        },
      });
    }
  }
  return moreItems;
}
