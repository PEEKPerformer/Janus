import React, { useState } from "react";
import { Alert } from "react-native";
import { Image } from "expo-image";

import { useSettings } from "../../SettingsContext";
import { useOptionalAdapters } from "../../AdapterContext";
import { ActionSheet } from "../../components/ActionSheet";
import { SettingsGroup } from "../../components/ListGroup";
import {
  ActionRow,
  NavRow,
  PickerRow,
  ToggleRow,
} from "../../components/SettingRows";
import { showToast } from "../../components/Toast";
import { pasteBackup, pickBackup, shareBackup } from "../../backupFlow";
import {
  browsingBytes,
  confirmClearBrowsing,
} from "../../confirmClearBrowsing";
import { formatBytes } from "../../../app/packPlanner";
import { resetHints } from "../../../app/hints";
import { resetFirstRun } from "../../../app/firstRun";
import { clearLearnedHistory } from "../../../app/historyAffinity";
import { SettingsPageLayout, type SettingsPageProps } from "./SettingsLayout";
import { confirmClearSeen } from "./FeedPage";

type ArchiveMode = "ask" | "allowed";

const ARCHIVE_MODES = [
  { id: "ask" as const, label: "Ask first" },
  { id: "allowed" as const, label: "Allowed" },
];

/**
 * Turning archive lookups to "Allowed" only skips the one-time prompt —
 * nothing is sent until you tap Recover — so the confirmation says exactly
 * that (S7). Exported for tests.
 */
export function confirmArchiveLookups(allow: () => void): void {
  Alert.alert(
    "Allow archive lookups without asking?",
    "When you tap Recover, that profile or comment is sent to Arctic Shift / PullPush. Nothing is sent until you tap.",
    [
      { text: "Cancel", style: "cancel" },
      { text: "Allow", onPress: allow },
    ],
  );
}

/**
 * "Clear learned history" — forget the communities Frequent learned from your
 * own posts, comments and votes. Signed-in accounts relearn on the weekly
 * refresh while the toggle is on. Exported for tests.
 */
export function confirmClearLearnedHistory(accountIds: string[]): void {
  Alert.alert(
    "Clear learned history?",
    "Frequent forgets what it learned from your posts, comments and votes. While “Use my post history” is on, it relearns in about a week.",
    [
      { text: "Cancel", style: "cancel" },
      {
        text: "Clear",
        style: "destructive",
        onPress: () => {
          clearLearnedHistory(accountIds, Date.now());
          showToast({
            message: "Learned history cleared",
            icon: "checkmark-circle",
            tone: "success",
            haptic: "success",
          });
        },
      },
    ],
  );
}

/** Privacy & Data — what leaves the device, your history, local caches. */
export function PrivacyPage({ navigation }: SettingsPageProps) {
  const { settings, set } = useSettings();
  const accountIds = (useOptionalAdapters()?.accounts ?? []).map((a) => a.id);
  const [browsing, setBrowsing] = useState(browsingBytes);
  const [backingUp, setBackingUp] = useState(false);
  const [restoring, setRestoring] = useState(false);

  const backUp = async () => {
    setBackingUp(true);
    // Busy only while the file is made: "Save to Files" can leave iOS's share
    // sheet without a word, and the row would spin until you left the page.
    const ok = await shareBackup(settings, () => setBackingUp(false));
    setBackingUp(false);
    if (!ok)
      showToast({
        message: "Couldn't make a backup. Try again.",
        icon: "alert-circle-outline",
        tone: "warning",
        haptic: "warning",
      });
  };

  const setArchive = (mode: ArchiveMode) => {
    if (mode === "ask") set({ archiveRecovery: false });
    else confirmArchiveLookups(() => set({ archiveRecovery: true }));
  };

  const clearImageCache = () =>
    Alert.alert(
      "Clear image cache?",
      "Images will download again as you browse.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Clear",
          style: "destructive",
          onPress: async () => {
            await Promise.allSettled([
              Image.clearMemoryCache(),
              Image.clearDiskCache(),
            ]);
            showToast({
              message: "Image cache cleared",
              icon: "checkmark-circle",
              tone: "success",
              haptic: "success",
            });
          },
        },
      ],
    );

  return (
    <SettingsPageLayout title="Privacy & Data" navigation={navigation}>
      <SettingsGroup
        first
        header="Sharing"
        footer="Analytics are off by default and anonymous: screens visited, load times and error codes — never what you read or write."
      >
        <ToggleRow
          label="Share usage analytics"
          value={settings.shareUsageData}
          onChange={(v) => set({ shareUsageData: v })}
        />
      </SettingsGroup>
      <SettingsGroup footer="Reddit only. Recovers hidden profile history or removed comments from public archives, only when you tap Recover.">
        <PickerRow
          label="Archive lookups"
          value={settings.archiveRecovery ? "allowed" : "ask"}
          options={ARCHIVE_MODES}
          onChange={setArchive}
          testID="archive-lookups"
        />
      </SettingsGroup>

      <SettingsGroup
        header="Backup"
        footer="One file with your settings, custom feeds, pins, mutes, tags, watches, Read Later and more. Accounts, drafts, history and caches aren't in it, so after a reinstall you sign in again. Anyone who has the file can read it."
      >
        <ActionRow
          title="Back up Janus"
          subtitle="Save or send the file from the share sheet"
          icon="share-outline"
          loading={backingUp}
          onPress={() => void backUp()}
          testID="back-up"
        />
        <ActionRow
          title="Restore from a backup"
          subtitle="See what's in it before anything changes"
          icon="arrow-undo-outline"
          onPress={() => setRestoring(true)}
          testID="restore-from-backup"
        />
      </SettingsGroup>

      <SettingsGroup header="Your activity">
        <NavRow
          title="Browsing history"
          icon="time-outline"
          onPress={() => navigation.navigate("History")}
        />
        <NavRow
          title="Your Janus"
          subtitle="How far you've scrolled, and other all-time stats"
          icon="stats-chart-outline"
          onPress={() => navigation.navigate("Stats")}
        />
      </SettingsGroup>

      <SettingsGroup
        header="Frequent"
        footer="Frequent also learns from your own posts, comments and votes on this device."
      >
        <ToggleRow
          label="Use my post history for Frequent"
          value={settings.historyFrequent}
          onChange={(v) => set({ historyFrequent: v })}
          testID="toggle-history-frequent"
        />
        <ActionRow
          title="Clear learned history"
          icon="trash-outline"
          destructive
          onPress={() => confirmClearLearnedHistory(accountIds)}
          testID="clear-learned-history"
        />
      </SettingsGroup>

      <SettingsGroup header="On this device">
        <ActionRow
          title="Clear read posts"
          icon="refresh-outline"
          onPress={() => confirmClearSeen()}
        />
        <ActionRow
          title="Reset tips"
          subtitle="Show one-time hints and suggestions again"
          icon="bulb-outline"
          onPress={() => {
            resetHints();
            showToast({
              message: "Tips will show again",
              icon: "bulb-outline",
            });
          }}
          testID="reset-tips"
        />
        <ActionRow
          title="Show welcome again"
          subtitle="Walk through setup again. Your accounts stay signed in."
          icon="sparkles-outline"
          onPress={() => {
            resetFirstRun();
            navigation.navigate("Onboarding");
          }}
          testID="show-welcome-again"
        />
        <ActionRow
          title="Clear cached browsing data"
          subtitle="Saved copies of feeds, threads, profiles and your inbox"
          value={`~${formatBytes(browsing)}`}
          icon="trash-outline"
          destructive
          onPress={() =>
            confirmClearBrowsing(() => setBrowsing(browsingBytes()))
          }
          testID="clear-browsing"
        />
        <ActionRow
          title="Clear image cache"
          icon="trash-outline"
          destructive
          onPress={clearImageCache}
          testID="clear-image-cache"
        />
      </SettingsGroup>

      <ActionSheet
        visible={restoring}
        title="Restore from a backup"
        items={[
          {
            label: "Choose a file",
            icon: "folder-open-outline",
            onPress: () => void pickBackup(),
            testID: "restore-file",
          },
          {
            label: "Paste from the clipboard",
            icon: "clipboard-outline",
            onPress: () => void pasteBackup(),
            testID: "restore-paste",
          },
        ]}
        onClose={() => setRestoring(false)}
      />
    </SettingsPageLayout>
  );
}
