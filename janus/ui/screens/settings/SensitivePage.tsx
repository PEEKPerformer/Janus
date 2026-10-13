import React from "react";

import { useSettings } from "../../SettingsContext";
import { SettingsGroup } from "../../components/ListGroup";
import { ToggleRow } from "../../components/SettingRows";
import { SettingsPageLayout, type SettingsPageProps } from "./SettingsLayout";

/**
 * Sensitive Content — every NSFW/spoiler control in one place (they used to
 * be split across Appearance and Feed). Blur/Reveal are disabled while NSFW
 * posts are hidden outright, since there's nothing left to blur (S21).
 */
export function SensitivePage({ navigation }: SettingsPageProps) {
  const { settings, set } = useSettings();
  const hidden = settings.hideNsfw;
  return (
    <SettingsPageLayout title="Sensitive Content" navigation={navigation}>
      <SettingsGroup
        first
        header="NSFW"
        footer={
          hidden
            ? "NSFW posts are hidden, so blurring doesn't apply."
            : "Reveal in gallery shows NSFW media in the full-screen gallery without a tap per item. The gallery's eye button flips it too."
        }
      >
        <ToggleRow
          label="Hide NSFW posts"
          hint="Remove adult posts from feeds entirely."
          value={settings.hideNsfw}
          onChange={(v) => set({ hideNsfw: v })}
          testID="toggle-hide-nsfw"
        />
        <ToggleRow
          label="Blur NSFW"
          hint="Blur thumbnails on adult posts until tapped."
          value={settings.blurNsfw}
          onChange={(v) => set({ blurNsfw: v })}
          disabled={hidden}
          testID="toggle-blur-nsfw"
        />
        <ToggleRow
          label="Reveal NSFW in gallery"
          value={settings.revealNsfwInReel}
          onChange={(v) => set({ revealNsfwInReel: v })}
          disabled={hidden || !settings.blurNsfw}
          testID="toggle-reveal-nsfw"
        />
        <ToggleRow
          label="Keep NSFW out of History"
          hint="Don't record NSFW threads in History or new-comment tracking."
          value={settings.excludeNsfwFromHistory}
          onChange={(v) => set({ excludeNsfwFromHistory: v })}
        />
        <ToggleRow
          label="Hide NSFW from Frequent"
          hint={
            hidden
              ? "On while NSFW posts are hidden. Pinned communities still show."
              : "Keep NSFW communities out of the sidebar's Frequent list and Plane Mode's auto picks. Pinned communities still show."
          }
          value={hidden || settings.hideNsfwFromFrequent}
          onChange={(v) => set({ hideNsfwFromFrequent: v })}
          disabled={hidden}
          testID="toggle-hide-nsfw-frequent"
        />
      </SettingsGroup>
      <SettingsGroup header="Spoilers">
        <ToggleRow
          label="Blur spoilers"
          hint="Blur spoiler-marked posts until tapped."
          value={settings.blurSpoilers}
          onChange={(v) => set({ blurSpoilers: v })}
        />
      </SettingsGroup>
    </SettingsPageLayout>
  );
}
