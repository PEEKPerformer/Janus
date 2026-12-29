import React, { useEffect, useMemo, useState } from "react";
import { StyleSheet, TextInput, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";

import type { RootStackParamList } from "../types";
import { useAdapters } from "../AdapterContext";
import { useSettings } from "../SettingsContext";
import { radius, singleLineInputType, useTheme } from "../theme";
import { useAnnounce } from "../a11y";
import { Icon } from "../components/Icon";
import { IconButton } from "../components/IconButton";
import { SettingsGroup } from "../components/ListGroup";
import { ListRow } from "../components/ListRow";
import { JText } from "../components/JText";
import { NavRow, ToggleRow } from "../components/SettingRows";
import {
  SETTINGS_PAGES,
  entryHighlight,
  entryIcon,
  entryLocation,
  searchSettings,
  type SettingsIndexEntry,
  type SettingsPageId,
} from "../settingsIndex";
import { getAiLensPolicy } from "../../app/aiLensPolicy";
import { aiLensStatus } from "../../app/aiLensService";
import { getPackPrefs } from "../../app/packPrefs";
import { getNotifyPrefs, subscribeNotifyPrefs } from "../../app/notify/prefs";
import { getUsageStats, isUsageTracking } from "../../app/usageStats";
import { distanceSummary } from "../../app/usageDistance";
import {
  SettingsPageLayout,
  openSettingsPage,
  type SettingsNav,
} from "./settings/SettingsLayout";
import {
  AI_AUTO_LABELS,
  APPEARANCES,
  COMMENT_SORTS,
  FEED_MODES,
  LINK_HANDLING,
  PACK_REFRESH_LABELS,
  labelFor,
  versionLabel,
} from "./settings/options";
import { accountHandle } from "./settings/AccountsPage";
import { restrictionLabel } from "../accountRestriction";

type Props = NativeStackScreenProps<RootStackParamList, "Settings">;

/**
 * Settings root — an iOS-style index of inset-grouped cards that push one
 * sub-page per area (see settingsIndex.ts for the IA). Rows show their current
 * value so most questions ("what's my default sort?") are answered here; the
 * search field finds any individual setting across every page.
 */
export function SettingsScreen({ navigation }: Props) {
  const t = useTheme();
  const nav = navigation as unknown as SettingsNav;
  const { settings, set } = useSettings();
  const { accounts, redditAccounts, lemmyAdapters, groups } = useAdapters();
  const [query, setQuery] = useState("");
  // AI Lens / Plane Mode keep their own MMKV prefs; re-read on every return.
  const [focusTick, setFocusTick] = useState(0);
  useEffect(
    () => navigation.addListener("focus", () => setFocusTick((n) => n + 1)),
    [navigation],
  );
  const aiAuto = useMemo(() => getAiLensPolicy().auto, [focusTick]);
  // Without a model the auto mode does nothing — say so instead.
  const aiReady = useMemo(
    () => aiLensStatus() !== "not-installed",
    [focusTick],
  );
  const packRefresh = useMemo(() => getPackPrefs().autoRefresh, [focusTick]);
  // "Your Janus" teaser: how far you've scrolled, re-read on every return.
  const scrolled = useMemo(() => {
    if (!isUsageTracking()) return null;
    const points = getUsageStats().scrollPoints;
    return points > 0
      ? `You've scrolled ${distanceSummary(points).distance.spoken}`
      : null;
  }, [focusTick]);

  // Again on every return: AI Lens's rows come and go with its model.
  const results = useMemo(() => searchSettings(query), [query, focusTick]);
  // VoiceOver: speak the result count once typing pauses (A29).
  const trimmed = query.trim();
  useAnnounce(
    trimmed
      ? results.length === 0
        ? "No results"
        : `${results.length} ${results.length === 1 ? "result" : "results"}`
      : null,
    { delayMs: 600 },
  );
  const go = (page: SettingsPageId) => openSettingsPage(nav, page);
  // Re-read on focus (the sub-page changes it).
  const [notifyOn, setNotifyOn] = useState(() => getNotifyPrefs().enabled);
  useEffect(
    () => subscribeNotifyPrefs(() => setNotifyOn(getNotifyPrefs().enabled)),
    [],
  );
  const openEntry = (e: SettingsIndexEntry) => {
    const highlight = entryHighlight(e);
    if (e.route === "AiLens" || e.route === "PlaneMode")
      navigation.navigate(e.route, { highlight });
    else if (e.route) navigation.navigate(e.route);
    else if (e.page !== "root")
      openSettingsPage(nav, e.page, undefined, highlight);
  };

  const f = settings.filters;
  const muteCount =
    f.keywords.length + f.mutedCommunities.length + f.mutedUsers.length;
  const accountTitle =
    accounts.length === 0
      ? "Not signed in"
      : accounts.map(accountHandle).join(", ");
  const limited = redditAccounts.find((r) => r.active && r.restriction);
  const accountSubtitle = limited?.restriction
    ? `u/${limited.username}: ${restrictionLabel(limited.restriction)}`
    : `${accounts.length} ${
        accounts.length === 1 ? "account" : "accounts"
      } · ${lemmyAdapters.length} Lemmy ${
        lemmyAdapters.length === 1 ? "instance" : "instances"
      }`;
  const sensitiveValue = settings.hideNsfw
    ? "NSFW hidden"
    : settings.blurNsfw
      ? "NSFW blurred"
      : "NSFW shown";

  const hapticsRow = (
    <ToggleRow
      label="Haptic feedback"
      hint="Taps and swipes"
      icon="pulse-outline"
      value={settings.haptics}
      onChange={(v) => set({ haptics: v })}
      testID="settings-haptics"
    />
  );

  const search = (
    <View
      style={{
        paddingHorizontal: t.spacing.lg,
        paddingTop: t.spacing.sm,
        paddingBottom: t.spacing.xs,
      }}
    >
      <View
        style={[
          styles.searchField,
          {
            backgroundColor: t.colors.bgElevated,
            borderColor: t.colors.border,
            borderRadius: t.radius.md,
            paddingHorizontal: t.spacing.sm,
          },
        ]}
      >
        <Icon
          name="search"
          size={t.iconSize.sm}
          color={t.colors.textTertiary}
        />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Search settings"
          placeholderTextColor={t.colors.textTertiary}
          autoCapitalize="none"
          autoCorrect={false}
          clearButtonMode="never"
          returnKeyType="search"
          accessibilityLabel="Search settings"
          testID="settings-search"
          style={[
            // No lineHeight: it made iOS drop fast typing (singleLineInputType).
            singleLineInputType(t.type.body),
            styles.searchInput,
            { color: t.colors.text, marginLeft: t.spacing.sm },
          ]}
        />
        {query ? (
          // A 44pt frame (A34); the field grows to fit it.
          <IconButton
            icon="close-circle"
            label="Clear search"
            size="sm"
            tone="tertiary"
            onPress={() => setQuery("")}
            testID="settings-search-clear"
          />
        ) : null}
      </View>
    </View>
  );

  return (
    <SettingsPageLayout
      title="Settings"
      navigation={nav}
      top={search}
      testID="settings-root"
    >
      {query.trim() ? (
        results.length === 0 ? (
          <JText
            variant="body"
            tone="tertiary"
            style={[styles.empty, { padding: t.spacing.xl }]}
          >
            No settings match “{query.trim()}”.
          </JText>
        ) : (
          <SettingsGroup header="Results" first>
            {results.map((e) =>
              e.id === "root.haptics" ? (
                <React.Fragment key={e.id}>{hapticsRow}</React.Fragment>
              ) : (
                <ListRow
                  key={e.id}
                  title={e.label}
                  subtitle={
                    entryLocation(e) === e.label ? undefined : entryLocation(e)
                  }
                  icon={entryIcon(e)}
                  accessory="chevron"
                  onPress={() => openEntry(e)}
                  testID={`settings-result-${e.id}`}
                />
              ),
            )}
          </SettingsGroup>
        )
      ) : (
        <>
          <SettingsGroup first>
            <NavRow
              title={accountTitle}
              subtitle={accountSubtitle}
              leading={
                <View
                  style={[
                    styles.avatar,
                    { backgroundColor: t.colors.accentActive },
                  ]}
                >
                  <Ionicons
                    name={accounts.length ? "person" : "person-outline"}
                    size={t.iconSize.md}
                    color={t.colors.onAccent}
                  />
                </View>
              }
              accessibilityLabel={`Accounts & Instances: ${accountTitle}`}
              onPress={() => go("accounts")}
              testID="settings-accounts"
            />
          </SettingsGroup>

          <SettingsGroup header="Browsing">
            <NavRow
              title="Feed"
              icon={SETTINGS_PAGES.feed.icon}
              value={labelFor(FEED_MODES, settings.defaultFeed)}
              onPress={() => go("feed")}
              testID="settings-row-feed"
            />
            <NavRow
              title="Comments"
              icon={SETTINGS_PAGES.comments.icon}
              value={labelFor(COMMENT_SORTS, settings.defaultCommentSort)}
              onPress={() => go("comments")}
              testID="settings-row-comments"
            />
            <NavRow
              title="Custom feeds"
              icon={SETTINGS_PAGES.groups.icon}
              value={groups.length ? String(groups.length) : undefined}
              onPress={() => go("groups")}
              testID="settings-row-groups"
            />
            <NavRow
              title="Gestures"
              icon={SETTINGS_PAGES.gestures.icon}
              onPress={() => go("gestures")}
              testID="settings-row-gestures"
            />
          </SettingsGroup>

          <SettingsGroup header="Look & Feel">
            <NavRow
              title="Appearance"
              icon={SETTINGS_PAGES.appearance.icon}
              value={labelFor(APPEARANCES, settings.appearance)}
              onPress={() => go("appearance")}
              testID="settings-row-appearance"
            />
          </SettingsGroup>

          <SettingsGroup header="Content">
            <NavRow
              title="Muted & Filtered"
              icon={SETTINGS_PAGES.filters.icon}
              value={muteCount ? String(muteCount) : undefined}
              onPress={() => go("filters")}
              testID="settings-row-filters"
            />
            <NavRow
              title="Sensitive Content"
              icon={SETTINGS_PAGES.sensitive.icon}
              value={sensitiveValue}
              onPress={() => go("sensitive")}
              testID="settings-row-sensitive"
            />
            <NavRow
              title="Media & Links"
              icon={SETTINGS_PAGES.media.icon}
              value={labelFor(LINK_HANDLING, settings.linkHandling)}
              onPress={() => go("media")}
              testID="settings-row-media"
            />
            <NavRow
              title="AI Lens"
              icon="scan-outline"
              value={aiReady ? `Auto: ${AI_AUTO_LABELS[aiAuto]}` : "Not set up"}
              accessibilityLabel="AI Lens — on-device AI writing detection"
              onPress={() => navigation.navigate("AiLens")}
              testID="settings-row-ai-lens"
            />
            <NavRow
              title="Plane Mode"
              icon="airplane-outline"
              value={`Auto: ${PACK_REFRESH_LABELS[packRefresh]}`}
              onPress={() => navigation.navigate("PlaneMode")}
              testID="settings-row-plane-mode"
            />
          </SettingsGroup>

          <SettingsGroup header="Notifications">
            <NavRow
              title="Notifications"
              icon={SETTINGS_PAGES.notifications.icon}
              value={notifyOn ? "On" : "Off"}
              onPress={() => go("notifications")}
              testID="settings-row-notifications"
            />
          </SettingsGroup>

          <SettingsGroup header="General">
            <ListRow
              title="Your Janus"
              subtitle={scrolled ?? undefined}
              icon="stats-chart-outline"
              accessory="chevron"
              onPress={() => navigation.navigate("Stats")}
              testID="settings-row-your-janus"
            />
            {hapticsRow}
            <NavRow
              title="Privacy & Data"
              icon={SETTINGS_PAGES.privacy.icon}
              onPress={() => go("privacy")}
              testID="settings-row-privacy"
            />
            <NavRow
              title="About Janus"
              icon={SETTINGS_PAGES.about.icon}
              value={versionLabel()}
              onPress={() => go("about")}
              testID="settings-row-about"
            />
          </SettingsGroup>
        </>
      )}
    </SettingsPageLayout>
  );
}

const styles = StyleSheet.create({
  searchField: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 40,
    borderWidth: StyleSheet.hairlineWidth,
  },
  searchInput: { flex: 1, paddingVertical: 8 },
  empty: { textAlign: "center" },
  avatar: {
    width: 32,
    height: 32,
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
  },
});
