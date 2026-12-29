import React from "react";
import { Alert } from "react-native";

import { useSettings } from "../../SettingsContext";
import { useAdapters } from "../../AdapterContext";
import { SettingsGroup } from "../../components/ListGroup";
import {
  ActionRow,
  PickerRow,
  SegmentedRow,
  ToggleRow,
} from "../../components/SettingRows";
import { showToast } from "../../components/Toast";
import { clearSeenPosts } from "../../../app/seenPosts";
import { clearHiddenPosts, hiddenPostCount } from "../../../app/viewerPosts";
import { useViewerPostsVersion } from "../../postState";
import { SettingsPageLayout, type SettingsPageProps } from "./SettingsLayout";
import { FEED_MIXES, FEED_MODES, POST_SORTS, TIME_WINDOWS } from "./options";
import type { DefaultScope } from "../../../app/settingsStore";
import type { ChoiceOption } from "../../components/SettingRows";

/** Which sources the root feed opens on (onboarding's "Where do you read?"). */
const DEFAULT_SCOPES: readonly ChoiceOption<DefaultScope>[] = [
  { id: "all", label: "Both" },
  { id: "reddit", label: "Reddit" },
  { id: "lemmy", label: "Lemmy" },
];

/** "Clear read posts" — shared by the Feed and Privacy pages. */
export function confirmClearSeen(onDone?: () => void): void {
  Alert.alert(
    "Clear read posts?",
    "Posts you've already read will look unread, and show up in your feeds again.",
    [
      { text: "Cancel", style: "cancel" },
      {
        text: "Clear",
        style: "destructive",
        onPress: async () => {
          await clearSeenPosts();
          onDone?.();
          showToast({
            message: "Read posts cleared",
            icon: "checkmark-circle",
            tone: "success",
            haptic: "success",
          });
        },
      },
    ],
  );
}

/**
 * Feed — what a feed opens with and what it shows. A change here never resets
 * the feed you're reading (S5): Start with and Start on seed the home feed at
 * launch, the sort and Top range each feed as it opens (useFeedSort). The
 * footer says so, since home stays as it was behind this page.
 */
export function FeedPage({ navigation }: SettingsPageProps) {
  const { settings, set } = useSettings();
  // Guests have no subscriptions: say what "Subscribed" does for them.
  const { manager } = useAdapters();
  const guest = manager.signedInAdapters().length === 0;
  useViewerPostsVersion();
  const hiddenPosts = hiddenPostCount();
  return (
    <SettingsPageLayout title="Feed" navigation={navigation}>
      <SettingsGroup
        first
        header="Opening"
        footer="Default sort and Default Top range apply to the next feed you open. Start with and Start on take effect the next time Janus launches."
      >
        <SegmentedRow
          label="Start with"
          hint="Which networks the main feed shows when Janus opens."
          value={settings.defaultScope}
          options={DEFAULT_SCOPES}
          onChange={(v) => set({ defaultScope: v })}
          testID="default-scope"
        />
        <PickerRow
          label="Start on"
          hint={
            guest && settings.defaultFeed === "subscribed"
              ? "You're browsing as a guest, so this opens All until you sign in."
              : undefined
          }
          value={settings.defaultFeed}
          options={FEED_MODES}
          onChange={(v) => set({ defaultFeed: v })}
        />
        <PickerRow
          label="Default sort"
          value={settings.defaultPostSort}
          options={POST_SORTS}
          onChange={(v) => set({ defaultPostSort: v })}
        />
        <PickerRow
          label="Default Top range"
          hint="Also used for Controversial"
          value={settings.topTimeWindow}
          options={TIME_WINDOWS}
          onChange={(v) => set({ topTimeWindow: v })}
        />
        <ToggleRow
          label="Remember sort per community"
          hint="Reopen each community with the sort you last used."
          value={settings.rememberCommunitySort}
          onChange={(v) => set({ rememberCommunitySort: v })}
        />
      </SettingsGroup>

      <SettingsGroup
        header="Mixing"
        footer="For feeds that mix both networks: All, Subscribed and custom feeds. More Reddit or More Lemmy is about 3 posts to 1."
      >
        <SegmentedRow
          label="Feed blend"
          value={settings.feedMix}
          options={FEED_MIXES}
          onChange={(v) => set({ feedMix: v })}
        />
        <ToggleRow
          label="Collapse cross-posts"
          hint="Fold the same link or image posted across communities and networks into one card."
          value={settings.collapseCrossNetwork}
          onChange={(v) => set({ collapseCrossNetwork: v })}
        />
      </SettingsGroup>

      <SettingsGroup header="Read and hidden posts">
        <ToggleRow
          label="Hide read posts"
          hint="Leave out posts you've opened, or whose picture or link you have, from the next refresh."
          value={settings.hideSeenPosts}
          onChange={(v) => set({ hideSeenPosts: v })}
        />
        <ToggleRow
          label="Mark read as you scroll"
          hint="In list layouts, a post you scroll past counts as read."
          value={settings.markReadOnScroll}
          onChange={(v) => set({ markReadOnScroll: v })}
        />
        <ActionRow
          title="Clear read posts"
          icon="refresh-outline"
          onPress={() => confirmClearSeen()}
          testID="clear-seen"
        />
        <ActionRow
          title="Show hidden posts again"
          subtitle="Posts you hid from a post's menu."
          value={hiddenPosts ? String(hiddenPosts) : "None"}
          icon="arrow-undo-outline"
          disabled={!hiddenPosts}
          onPress={() => {
            clearHiddenPosts();
            showToast({
              message: "Hidden posts are back in your feeds",
              icon: "checkmark-circle",
              tone: "success",
            });
          }}
          testID="clear-hidden"
        />
      </SettingsGroup>
    </SettingsPageLayout>
  );
}
