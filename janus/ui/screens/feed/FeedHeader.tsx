import React from "react";
import { StyleSheet, View, type Text } from "react-native";

import { useTheme } from "../../theme";
import { Button } from "../../components/Button";
import { Chip } from "../../components/Chip";
import { IconButton } from "../../components/IconButton";
import { InboxButton } from "../../components/InboxButton";
import { ScreenHeader } from "../../components/ScreenHeader";
import { isAccountSource } from "../../../core/ids";
import type { Community, Multireddit } from "../../../core/model";
import type { FeedRouteCaps } from "./feedRoute";
import type { FeedNavigation } from "./types";

export interface FeedHeaderProps {
  caps: FeedRouteCaps;
  navigation: FeedNavigation;
  /** The community this feed is scoped to, if any. */
  community: Community | null;
  /** The multireddit it's showing, if any: search stays inside it. */
  multi?: Multireddit | null;
  title: string;
  subtitle: string;
  /** The subtitle as spoken (counts spelled out); defaults to `subtitle`. */
  subtitleA11y?: string;
  sortLabel: string;
  sortA11yLabel: string;
  /** Absent where there's only the one order (a Hacker News section). */
  onOpenSort?: () => void;
  /** Show the header Follow button (signed in, not yet following). */
  showFollow: boolean;
  onFollow: () => void;
  /** Read at render by the parent (any signed-in account, no community). */
  showInbox: boolean;
  onMore: () => void;
  /** Hamburger (root only). */
  onOpenDrawer: () => void;
  /**
   * Title tap on the root: the community jumper — the drawer with its search
   * focused, or (iPad sidebar showing) the sidebar's search field.
   */
  onOpenDrawerSearch: () => void;
  /**
   * iPad expanded layout (I17): the leading button toggles the persistent
   * sidebar instead of opening the drawer.
   */
  sidebar?: { shown: boolean; onToggle: () => void };
  /** The title's accessible element (VoiceOver focus returns here, A3). */
  titleRef?: React.Ref<View | Text>;
}

/**
 * One pinned 44pt bar (X3/X5/X22).
 * Root: [≡] title/scope … [Sort ▾] [🔍] [🔔] [⋯].
 * Community route: [‹] handle/members … [Follow] [Sort ▾] [🔍] [⋯].
 */
export function FeedHeader({
  caps,
  navigation,
  community,
  multi,
  title,
  subtitle,
  subtitleA11y,
  sortLabel,
  sortA11yLabel,
  onOpenSort,
  showFollow,
  onFollow,
  showInbox,
  onMore,
  onOpenDrawer,
  onOpenDrawerSearch,
  sidebar,
  titleRef,
}: FeedHeaderProps) {
  const t = useTheme();
  // A Hacker News section: a list, with nothing to say about itself.
  const listOnly = !!community && !isAccountSource(community.source);
  const sortButton = (
    <Chip
      label={sortLabel}
      trailingIcon="chevron-down"
      onPress={onOpenSort}
      accessibilityLabel={sortA11yLabel}
      hint="Changes the sort order"
      testID="feed-sort"
      style={{ marginHorizontal: t.spacing.xs }}
    />
  );
  const headerTrailing = (
    <View style={styles.headerTrailing}>
      {showFollow ? (
        <Button
          title="Follow"
          size="sm"
          haptic="light"
          onPress={onFollow}
          accessibilityLabel={`Follow ${community!.handle}`}
          testID="feed-follow"
          style={{ marginRight: t.spacing.xs }}
        />
      ) : null}
      {onOpenSort ? sortButton : null}
      <IconButton
        icon="search"
        label={
          community || multi
            ? `Search in ${community?.handle ?? multi!.name}`
            : "Search"
        }
        glyphSize={22}
        testID="feed-search"
        onPress={() =>
          navigation.navigate(
            "Search",
            community
              ? { community }
              : multi
                ? { multireddit: multi }
                : undefined,
          )
        }
      />
      {showInbox ? (
        <InboxButton onPress={() => navigation.navigate("Inbox")} />
      ) : null}
      <IconButton
        icon="ellipsis-horizontal"
        label="More options"
        glyphSize={22}
        onPress={onMore}
        testID="feed-more"
      />
    </View>
  );
  return (
    <ScreenHeader
      testID="feed-header"
      title={title}
      subtitle={subtitle}
      // "programming.dev · 34k members" beside the sort pill and actions:
      // wrap rather than truncate the member count.
      subtitleLines={community ? 2 : 1}
      back={caps.hasBack ? () => navigation.goBack() : false}
      leading={
        caps.hasDrawer ? (
          <IconButton
            icon="menu"
            label={
              sidebar
                ? sidebar.shown
                  ? "Hide sidebar"
                  : "Show sidebar"
                : "Open menu"
            }
            glyphSize={26}
            onPress={sidebar ? sidebar.onToggle : onOpenDrawer}
            testID="feed-menu"
          />
        ) : undefined
      }
      // D30: on the root feed the title is the community jumper (drawer with
      // its search focused); on a pushed community it opens the About page.
      onTitlePress={
        caps.titleAction === "about" && community
          ? listOnly
            ? undefined
            : () => navigation.navigate("CommunityAbout", { community })
          : onOpenDrawerSearch
      }
      titleAccessibilityLabel={
        listOnly && caps.titleAction === "about"
          ? undefined
          : `${title}, ${subtitleA11y ?? subtitle}. ${
              caps.titleAction === "about"
                ? "About this community"
                : "Jump to community"
            }`
      }
      // A pushed community's title opens its About page; the root feed's is
      // the community jumper. Distinct ids tell the two screens apart.
      titleRef={titleRef}
      titleTestID={
        caps.titleAction === "about" && community
          ? "community-header"
          : "feed-title"
      }
      trailing={headerTrailing}
    />
  );
}

const styles = StyleSheet.create({
  headerTrailing: { flexDirection: "row", alignItems: "center" },
});
