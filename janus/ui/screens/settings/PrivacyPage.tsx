import React from "react";
import { Alert } from "react-native";
import { Image } from "expo-image";

import { useSettings } from "../../SettingsContext";
import { SettingsGroup } from "../../components/ListGroup";
import {
  ActionRow,
  NavRow,
  PickerRow,
  ToggleRow,
} from "../../components/SettingRows";
import { showToast } from "../../components/Toast";
import { resetHints } from "../../../app/hints";
import { resetFirstRun } from "../../../app/firstRun";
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

/** Privacy & Data — what leaves the device, your history, local caches. */
export function PrivacyPage({ navigation }: SettingsPageProps) {
  const { settings, set } = useSettings();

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

      <SettingsGroup header="Your activity">
        <NavRow
          title="Browsing history"
          icon="time-outline"
          onPress={() => navigation.navigate("History")}
        />
        <NavRow
          title="Usage stats"
          icon="stats-chart-outline"
          onPress={() => navigation.navigate("Stats")}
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
          title="Clear image cache"
          icon="trash-outline"
          destructive
          onPress={clearImageCache}
          testID="clear-image-cache"
        />
      </SettingsGroup>
    </SettingsPageLayout>
  );
}
