import React from "react";

import { useSettings } from "../../SettingsContext";
import { SettingsGroup } from "../../components/ListGroup";
import { ActionRow, PickerRow } from "../../components/SettingRows";
import { showToast } from "../../components/Toast";
import {
  DEFAULT_COMMENT_SWIPE,
  DEFAULT_SWIPE,
  type CommentSwipeActionId,
  type CommentSwipeConfig,
  type SwipeConfig,
} from "../../../app/settingsStore";
import type { ChoiceOption } from "../../components/SettingRows";
import { SettingsPageLayout, type SettingsPageProps } from "./SettingsLayout";
import { SWIPE_ACTIONS, SWIPE_SLOTS } from "./options";

const isDefault = (s: SwipeConfig) =>
  (Object.keys(DEFAULT_SWIPE) as (keyof SwipeConfig)[]).every(
    (k) => s[k] === DEFAULT_SWIPE[k],
  );
const isDefaultComment = (s: CommentSwipeConfig) =>
  (Object.keys(DEFAULT_COMMENT_SWIPE) as (keyof CommentSwipeConfig)[]).every(
    (k) => s[k] === DEFAULT_COMMENT_SWIPE[k],
  );

/** Comment rows can also reply and collapse (T27). */
const COMMENT_SWIPE_ACTIONS: readonly ChoiceOption<CommentSwipeActionId>[] = [
  ...SWIPE_ACTIONS,
  { id: "reply", label: "Reply", icon: "arrow-undo-outline" },
  { id: "collapse", label: "Collapse", icon: "chevron-collapse-outline" },
  {
    id: "collapseThread",
    label: "Fold thread",
    subtitle: "Up to its top-level comment, then on to the next",
    icon: "contract-outline",
  },
];

/**
 * Gestures — the four graduated swipe slots, as picker rows instead of a
 * 16-chip wall (S12), with a reset (S30).
 */
export function GesturesPage({ navigation }: SettingsPageProps) {
  const { settings, set } = useSettings();
  const swipe = settings.swipe;
  const commentSwipe = settings.commentSwipe;
  return (
    <SettingsPageLayout title="Gestures" navigation={navigation}>
      <SettingsGroup
        first
        header="Post swipes"
        footer="Posts in feeds. A long swipe is a short swipe carried further."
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
      <SettingsGroup
        header="Comment swipes"
        footer="Comments in threads — they can also reply and fold. With both right swipes set to None, a swipe right anywhere in a thread goes back."
      >
        {SWIPE_SLOTS.map((slot) => (
          <PickerRow
            key={slot.key}
            label={`${slot.label} on comments`}
            icon={slot.icon}
            value={commentSwipe[slot.key]}
            options={COMMENT_SWIPE_ACTIONS}
            onChange={(v) =>
              set((s) => ({
                commentSwipe: { ...s.commentSwipe, [slot.key]: v },
              }))
            }
            testID={`comment-swipe-${slot.key}`}
          />
        ))}
      </SettingsGroup>
      <SettingsGroup>
        <ActionRow
          title="Reset to defaults"
          icon="refresh-outline"
          disabled={isDefault(swipe) && isDefaultComment(commentSwipe)}
          onPress={() => {
            const before = { swipe, commentSwipe };
            set({
              swipe: { ...DEFAULT_SWIPE },
              commentSwipe: { ...DEFAULT_COMMENT_SWIPE },
            });
            showToast({
              message: "Swipe actions reset",
              action: { label: "Undo", onPress: () => set(before) },
            });
          }}
          testID="swipe-reset"
        />
      </SettingsGroup>
    </SettingsPageLayout>
  );
}
