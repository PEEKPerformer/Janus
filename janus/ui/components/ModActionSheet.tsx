import React, { useRef } from "react";
import { StyleSheet, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useTheme } from "../theme";
import { playHaptic } from "../haptics";
import { JText } from "./JText";
import { ListRow } from "./ListRow";
import { Sheet } from "./Sheet";
import type { ModAction } from "../../core/adapter";

export interface ModMenuItem {
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  action: ModAction;
  destructive?: boolean;
}

/**
 * Bottom-sheet of moderator actions, on the shared {@link Sheet} (drag to
 * dismiss, VoiceOver modal + escape). Source-agnostic — the caller assembles
 * the applicable {@link ModMenuItem}s (which already differ per source/entity)
 * and receives the chosen {@link ModAction}.
 *
 * `onSelect` runs AFTER the slide-out finishes, so a follow-up Alert/prompt
 * (ban reason, confirm) isn't dropped mid-dismiss on iOS.
 */
export function ModActionSheet({
  visible,
  title,
  items,
  onSelect,
  onClose,
}: {
  visible: boolean;
  title: string;
  items: ModMenuItem[];
  onSelect: (action: ModAction) => void;
  onClose: () => void;
}) {
  const t = useTheme();
  const pending = useRef<ModAction | null>(null);
  // Freeze what's shown while the sheet slides out (the caller clears the
  // item source in onClose → items = []).
  const shown = useRef({ title, items });
  if (visible) shown.current = { title, items };
  const view = visible ? { title, items } : shown.current;

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      dismissLabel="Dismiss moderation menu"
      accessibilityLabel={view.title}
      testID="mod-action-sheet"
      onDismissed={() => {
        const action = pending.current;
        pending.current = null;
        if (action) onSelect(action);
      }}
      header={
        <View
          style={[
            styles.titleRow,
            {
              paddingHorizontal: t.spacing.lg,
              paddingBottom: t.spacing.sm,
            },
          ]}
        >
          <Ionicons
            name="shield-checkmark"
            size={t.iconSize.sm}
            color={t.colors.accentText}
          />
          <JText
            variant="label"
            tone="secondary"
            numberOfLines={2}
            accessibilityRole="header"
            style={[styles.flex, { marginLeft: t.spacing.sm }]}
          >
            {view.title}
          </JText>
        </View>
      }
    >
      {view.items.map((item) => (
        <ListRow
          key={item.label}
          title={item.label}
          icon={item.icon}
          iconTint={t.colors.text}
          destructive={item.destructive}
          surface="none"
          style={{ borderRadius: t.radius.md }}
          accessibilityLabel={item.label}
          onPress={() => {
            if (!visible) return;
            playHaptic(item.destructive ? "warning" : "selection");
            pending.current = item.action;
            onClose();
          }}
        />
      ))}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  titleRow: { flexDirection: "row", alignItems: "center" },
  flex: { flex: 1 },
});
