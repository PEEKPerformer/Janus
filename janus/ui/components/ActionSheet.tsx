/**
 * ActionSheet — a {@link Sheet} of tappable {@link ListRow} items (native-iOS
 * menu feel). The caller assembles the applicable {@link ActionItem}s — source
 * / entity differences are decided there, so this stays presentation-only and
 * reusable across post/comment/community long-press menus and pickers.
 *
 * API (backwards compatible):
 *   <ActionSheet
 *     visible: boolean
 *     title?: string
 *     items: ActionItem[]     // { label, icon, onPress, destructive?, selected?, role?, hint?, subtitle?, disabled?, testID? }
 *     onClose: () => void     // caller flips `visible` false here
 *     onDismissed?: () => void
 *   />
 *
 * Tapping an item plays a selection haptic (gated by the Haptics setting),
 * requests `onClose`, and runs `item.onPress` only AFTER the slide-out has
 * finished — so an item may safely present an Alert, a second sheet or a
 * screen. An item with `selected` defined gets a check accessory (shown while
 * true) on THAT row only — other rows keep no empty check column. Its state
 * is reported as `selected` (role button, the default — VoiceOver: "Selected,
 * Hot, button"), or as `checked` with `role: "checkbox"` (a toggle such as
 * "Hide read posts") / `role: "radio"`. Note radio/checkbox drop the iOS
 * Button trait (UI automation sees them as non-buttons), so picker rows that
 * automation taps as buttons keep the default role and get a `hint` naming
 * the group ("Feed layout").
 * While closing, the last items/title stay rendered even if the caller clears
 * them, so the sheet doesn't collapse mid-animation.
 */
import React, { useRef } from "react";
import { Ionicons } from "@expo/vector-icons";
import { Sheet } from "./Sheet";
import { ListRow } from "./ListRow";
import { playHaptic } from "../haptics";
import { useTheme } from "../theme";

export interface ActionItem {
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  onPress: () => void;
  destructive?: boolean;
  /** Shows a checkmark + accessibilityState.selected (picker sheets). */
  selected?: boolean;
  /**
   * Accessibility role: "checkbox" for an on/off item, "radio" for one of a
   * set; both report `checked` from `selected`. Default "button".
   */
  role?: "button" | "radio" | "checkbox";
  /** VoiceOver hint (e.g. the picker group: "Feed layout"). */
  hint?: string;
  /** Optional second line. */
  subtitle?: string;
  disabled?: boolean;
  /** Stable id for tests / UI automation (the row's testID). */
  testID?: string;
}

export function ActionSheet({
  visible,
  title,
  items,
  onClose,
  onDismissed,
}: {
  visible: boolean;
  title?: string;
  items: ActionItem[];
  onClose: () => void;
  onDismissed?: () => void;
}) {
  const t = useTheme();
  const pending = useRef<(() => void) | null>(null);
  // Freeze what's shown while the sheet slides out (callers often clear the
  // item source in onClose, e.g. `setMenuPost(null)` → items = []).
  const shown = useRef({ title, items });
  if (visible) shown.current = { title, items };
  const view = visible ? { title, items } : shown.current;

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title={view.title}
      dismissLabel="Dismiss menu"
      onDismissed={() => {
        const run = pending.current;
        pending.current = null;
        run?.();
        onDismissed?.();
      }}
    >
      {view.items.map((item, i) => (
        <ListRow
          key={`${item.label}-${i}`}
          title={item.label}
          subtitle={item.subtitle}
          icon={item.icon}
          iconTint={t.colors.text}
          destructive={item.destructive}
          disabled={item.disabled}
          selected={item.selected}
          accessory={item.selected !== undefined ? "check" : undefined}
          role={item.role}
          hint={item.hint}
          surface="none"
          style={{ borderRadius: t.radius.md }}
          accessibilityLabel={item.label}
          testID={item.testID}
          onPress={() => {
            if (!visible) return;
            playHaptic("selection");
            pending.current = item.onPress;
            onClose();
          }}
        />
      ))}
    </Sheet>
  );
}
