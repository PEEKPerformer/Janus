import React from "react";

import { useSettings } from "../../SettingsContext";
import { SettingsGroup } from "../../components/ListGroup";
import { PickerRow, ToggleRow } from "../../components/SettingRows";
import { SettingsPageLayout, type SettingsPageProps } from "./SettingsLayout";
import { COMMENT_SORTS, JUMP_BUTTON_PLACES } from "./options";

/** Comments — how threads open and read. */
export function CommentsPage({ navigation }: SettingsPageProps) {
  const { settings, set } = useSettings();
  return (
    <SettingsPageLayout title="Comments" navigation={navigation}>
      <SettingsGroup
        first
        footer="Reddit has no Hot comment sort and Lemmy has no Best, so each uses the other where it's missing."
      >
        <PickerRow
          label="Default comment sort"
          value={settings.defaultCommentSort}
          options={COMMENT_SORTS}
          onChange={(v) => set({ defaultCommentSort: v })}
        />
      </SettingsGroup>
      <SettingsGroup footer="OP's name keeps the accent color.">
        <ToggleRow
          label="Start with replies folded"
          hint="Threads open with only the top-level comments. Tap one for its replies."
          value={settings.startRepliesFolded}
          onChange={(v) => set({ startRepliesFolded: v })}
        />
        <ToggleRow
          label="Collapse AutoModerator"
          hint="Start AutoModerator and bot comments collapsed."
          value={settings.collapseAutoModerator}
          onChange={(v) => set({ collapseAutoModerator: v })}
        />
        <ToggleRow
          label="Show comment action bar"
          hint="Vote, reply and more under every comment. Off: long-press or ⋯ for actions."
          value={settings.showCommentActionBar}
          onChange={(v) => set({ showCommentActionBar: v })}
        />
        <ToggleRow
          label="Colorful thread lines"
          hint="Six distinct colors for reply depth instead of grey."
          value={settings.colorfulThreadLines}
          onChange={(v) => set({ colorfulThreadLines: v })}
        />
        <ToggleRow
          label="Color-code commenters"
          hint="Give each commenter a stable color so the same person is easy to follow."
          value={settings.colorizeUsernames}
          onChange={(v) => set({ colorizeUsernames: v })}
        />
      </SettingsGroup>
      <SettingsGroup footer="In a thread, tap it for the next top-level comment and hold it for the one before. You can also drag it to the other side.">
        <PickerRow
          label="Jump button"
          value={settings.jumpButton}
          options={JUMP_BUTTON_PLACES}
          onChange={(v) => set({ jumpButton: v })}
        />
      </SettingsGroup>
    </SettingsPageLayout>
  );
}
