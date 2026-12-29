import React from "react";

import { useSettings } from "../../SettingsContext";
import { SettingsGroup } from "../../components/ListGroup";
import { ToggleRow } from "../../components/SettingRows";
import { blursNsfw, revealsNsfwInReel } from "../../../app/settingsStore";
import { SettingsPageLayout, type SettingsPageProps } from "./SettingsLayout";

/**
 * Sensitive Content — every NSFW/spoiler control in one place (they used to
 * be split across Appearance and Feed). Hiding NSFW posts settles Blur and
 * Reveal too (S21): the ones that still turn up outside feeds are blurred
 * (`blursNsfw`), so both rows show that and wait.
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
            ? "NSFW posts stay out of your feeds, searches and Plane Mode packs. Where one can still turn up, such as a profile, your Saved list or a link you open, it's blurred until you tap it."
            : "Reveal in gallery shows NSFW media in the full-screen gallery without a tap per item. The gallery's eye button flips it too."
        }
      >
        <ToggleRow
          label="Hide NSFW posts"
          hint="Leave adult posts out of feeds, searches and packs."
          value={settings.hideNsfw}
          onChange={(v) => set({ hideNsfw: v })}
          testID="toggle-hide-nsfw"
        />
        <ToggleRow
          label="Blur NSFW"
          hint="Blur thumbnails on adult posts until tapped."
          value={blursNsfw(settings)}
          onChange={(v) => set({ blurNsfw: v })}
          disabled={hidden}
          testID="toggle-blur-nsfw"
        />
        <ToggleRow
          label="Reveal NSFW in gallery"
          value={revealsNsfwInReel(settings)}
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
