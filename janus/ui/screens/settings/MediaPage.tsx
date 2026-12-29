import React, { useEffect, useState } from "react";

import { useDataSaver } from "../../dataSaver";
import { useOffline } from "../../hooks";
import { useSettings } from "../../SettingsContext";
import { SettingsGroup } from "../../components/ListGroup";
import {
  PickerRow,
  SegmentedRow,
  ToggleRow,
} from "../../components/SettingRows";
import { isBrowserInstalled } from "../../links";
import { resetReelMuted } from "../../mediaAudio";
import type { ExternalBrowser } from "../../../app/settingsStore";
import { SettingsPageLayout, type SettingsPageProps } from "./SettingsLayout";
import { BROWSERS, DATA_SAVER, LINK_HANDLING } from "./options";

/** Media & Links — video playback and where web links open. */
export function MediaPage({ navigation }: SettingsPageProps) {
  const { settings, set } = useSettings();
  const inApp = settings.linkHandling === "in-app";
  const offline = useOffline();
  const savingNow = useDataSaver() && !offline;
  // Mark browsers that aren't installed (their links would open in Safari).
  const [missing, setMissing] = useState<ExternalBrowser[]>([]);
  useEffect(() => {
    let alive = true;
    void Promise.all(
      (["chrome", "firefox"] as const).map(async (b) =>
        (await isBrowserInstalled(b)) ? null : b,
      ),
    ).then((r) => {
      if (alive) setMissing(r.filter((b): b is "chrome" | "firefox" => !!b));
    });
    return () => {
      alive = false;
    };
  }, []);
  const browsers = BROWSERS.map((b) =>
    missing.includes(b.id)
      ? { ...b, subtitle: "Not installed — links open in Safari" }
      : b,
  );

  return (
    <SettingsPageLayout title="Media & Links" navigation={navigation}>
      <SettingsGroup
        first
        header="Media"
        footer={
          savingNow
            ? "Using less data now."
            : settings.dataSaver === "cellular" && !offline
              ? "You're not on cellular, so everything loads as usual."
              : undefined
        }
      >
        <ToggleRow
          label="Autoplay videos"
          hint="Play feed videos and gallery video previews automatically, muted."
          value={settings.autoplayVideo}
          onChange={(v) => set({ autoplayVideo: v })}
        />
        <ToggleRow
          label="Reel starts muted"
          hint="Off: Reel videos play with sound, even in Silent mode."
          value={settings.reelStartsMuted}
          onChange={(v) => {
            // A new default replaces this session's speaker-button choice.
            resetReelMuted();
            set({ reelStartsMuted: v });
          }}
        />
        <SegmentedRow
          label="Use less data"
          hint="Smaller pictures until you tap one. Videos and GIFs wait for a tap too."
          value={settings.dataSaver}
          options={DATA_SAVER}
          onChange={(v) => set({ dataSaver: v })}
        />
      </SettingsGroup>
      <SettingsGroup
        header="Links"
        footer={
          inApp
            ? "Janus opens web links in a Safari sheet without leaving the app."
            : "Web links leave Janus and open in the browser app you pick."
        }
      >
        <SegmentedRow
          label="Open links in"
          value={settings.linkHandling}
          options={LINK_HANDLING}
          onChange={(v) => set({ linkHandling: v })}
        />
        {/* Both stay, the one that doesn't apply greyed: a search for it
            lands on its row, and the row says what it goes with. */}
        <ToggleRow
          label="Reader mode"
          hint={
            inApp
              ? "Open articles in a clutter-free reader when possible."
              : "For links that open in Janus."
          }
          value={settings.readerMode}
          onChange={(v) => set({ readerMode: v })}
          disabled={!inApp}
        />
        <PickerRow
          label="Browser app"
          hint={inApp ? "For links that leave Janus." : undefined}
          value={settings.externalBrowser}
          options={browsers}
          onChange={(v) => set({ externalBrowser: v })}
          disabled={inApp}
        />
      </SettingsGroup>
    </SettingsPageLayout>
  );
}
