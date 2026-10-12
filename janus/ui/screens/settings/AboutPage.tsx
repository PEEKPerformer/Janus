import React from "react";
import * as Clipboard from "expo-clipboard";

import { SettingsGroup } from "../../components/ListGroup";
import { ActionRow, NavRow } from "../../components/SettingRows";
import { showToast } from "../../components/Toast";
import { openExternal } from "../../links";
import { SettingsPageLayout, type SettingsPageProps } from "./SettingsLayout";
import { versionLabel } from "./options";

export const GITHUB_URL = "https://github.com/PEEKPerformer/Janus";

/** About — the build (so "is the fix on my phone yet?" is answerable) + source. */
export function AboutPage({ navigation }: SettingsPageProps) {
  const version = `Janus ${versionLabel()}`;
  return (
    <SettingsPageLayout title="About" navigation={navigation}>
      <SettingsGroup first footer="Tap the version to copy it.">
        <ActionRow
          title="Version"
          value={versionLabel()}
          icon="information-circle-outline"
          accessibilityLabel={`Version ${versionLabel()}`}
          hint="Copies the version"
          onPress={() => {
            void Clipboard.setStringAsync(version).then(() =>
              showToast({ message: "Version copied", icon: "copy-outline" }),
            );
          }}
          testID="about-version"
        />
      </SettingsGroup>
      <SettingsGroup>
        <NavRow
          title="Source code on GitHub"
          icon="logo-github"
          onPress={() => void openExternal(GITHUB_URL)}
        />
        <NavRow
          title="Report a problem"
          icon="bug-outline"
          onPress={() => void openExternal(`${GITHUB_URL}/issues`)}
        />
      </SettingsGroup>
    </SettingsPageLayout>
  );
}
