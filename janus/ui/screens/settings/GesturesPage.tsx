import React from "react";

import { useSettings } from "../../SettingsContext";
import { SettingsGroup } from "../../components/ListGroup";
import { ActionRow, PickerRow } from "../../components/SettingRows";
import { showToast } from "../../components/Toast";
import { DEFAULT_SWIPE, type SwipeConfig } from "../../../app/settingsStore";
import { SettingsPageLayout, type SettingsPageProps } from "./SettingsLayout";
import { SWIPE_ACTIONS, SWIPE_SLOTS } from "./options";

const isDefault = (s: SwipeConfig) =>
  (Object.keys(DEFAULT_SWIPE) as (keyof SwipeConfig)[]).every(
    (k) => s[k] === DEFAULT_SWIPE[k],
  );

/**
 * Gestures — the four graduated swipe slots, as picker rows instead of a
 * 16-chip wall (S12), with a reset (S30).
 */
export function GesturesPage({ navigation }: SettingsPageProps) {
  const { settings, set } = useSettings();
  const swipe = settings.swipe;
  return (
    <SettingsPageLayout title="Gestures" navigation={navigation}>
      <SettingsGroup
        first
        header="Swipe actions"
        footer="Applies to posts in feeds and to comments in threads. A long swipe is a short swipe carried further."
      >
        {SWIPE_SLOTS.map((slot) => (
          <PickerRow
            key={slot.key}
            label={slot.label}
            icon={slot.icon}
            value={swipe[slot.key]}
            options={SWIPE_ACTIONS}
            onChange={(v) =>
              set((s) => ({ swipe: { ...s.swipe, [slot.key]: v } }))
            }
            testID={`swipe-${slot.key}`}
          />
        ))}
      </SettingsGroup>
      <SettingsGroup>
        <ActionRow
          title="Reset to defaults"
          icon="refresh-outline"
          disabled={isDefault(swipe)}
          onPress={() => {
            const before = swipe;
            set({ swipe: { ...DEFAULT_SWIPE } });
            showToast({
              message: "Swipe actions reset",
              action: { label: "Undo", onPress: () => set({ swipe: before }) },
            });
          }}
          testID="swipe-reset"
        />
      </SettingsGroup>
    </SettingsPageLayout>
  );
}
