import React, { useEffect, useState } from "react";
import { Pressable, StyleSheet, TextInput, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { singleLineInputType, useTheme } from "../theme";
import { TAG_COLORS, type UserTag } from "../../app/userTags";
import { Button } from "./Button";
import { JText } from "./JText";
import { Sheet } from "./Sheet";

/** Spoken names for the fixed tag palette (VoiceOver reads these, not hex). */
const COLOR_NAMES: Record<string, string> = {
  "#8b7cff": "lavender",
  "#ff6a3d": "ember",
  "#18d6a6": "mint",
  "#3d9bff": "sky",
  "#f9ca24": "gold",
  "#e84393": "rose",
};

const SWATCH = 30;

/**
 * RES-style tag editor: a small {@link Sheet} to pin a private label + color
 * on a user. Local-only; shown wherever the handle appears (both networks).
 */
export function UserTagEditor({
  visible,
  handle,
  current,
  onSave,
  onClose,
}: {
  visible: boolean;
  handle: string;
  current?: UserTag;
  /** null = remove the tag. */
  onSave: (tag: UserTag | null) => void;
  onClose: () => void;
}) {
  const t = useTheme();
  const [label, setLabel] = useState(current?.label ?? "");
  const [color, setColor] = useState<string>(current?.color ?? TAG_COLORS[0]);

  // Re-seed when a different user's editor opens.
  useEffect(() => {
    if (visible) {
      setLabel(current?.label ?? "");
      setColor(current?.color ?? TAG_COLORS[0]);
    }
  }, [visible, handle]);

  // W38: an empty label never silently deletes a tag — Save is disabled
  // (use Remove for that).
  const trimmed = label.trim();
  const canSave = trimmed.length > 0;
  const save = () => {
    if (!canSave) return;
    onSave({ label: trimmed, color });
    onClose();
  };

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      keyboardAware
      dismissLabel="Close tag editor"
      accessibilityLabel={`Tag ${handle}`}
      testID="user-tag-editor"
    >
      <View style={{ paddingHorizontal: t.spacing.md }}>
        <View style={styles.headerRow}>
          <Ionicons name="pricetag" size={t.iconSize.sm} color={color} />
          <JText
            variant="headline"
            numberOfLines={1}
            accessibilityRole="header"
            style={[styles.flex, { marginLeft: t.spacing.sm }]}
          >
            Tag {handle}
          </JText>
        </View>
        <JText
          variant="small"
          tone="tertiary"
          style={{ marginTop: t.spacing.xxs }}
        >
          Private note, shown wherever they appear — on both networks.
        </JText>
        <TextInput
          value={label}
          onChangeText={setLabel}
          placeholder="e.g. GPU expert · met in r/buildapc"
          placeholderTextColor={t.colors.textTertiary}
          autoFocus
          maxLength={40}
          returnKeyType="done"
          onSubmitEditing={save}
          accessibilityLabel="Tag text"
          style={[
            styles.input,
            {
              borderColor: t.colors.border,
              borderRadius: t.radius.md,
              color: t.colors.text,
              backgroundColor: t.colors.bg,
              paddingHorizontal: t.spacing.md,
              paddingVertical: t.spacing.md,
              // The height the old body lineHeight gave it.
              minHeight: 21 + 2 * t.spacing.md,
              marginTop: t.spacing.md,
            },
            singleLineInputType(t.type.body),
          ]}
        />
        <View
          style={[styles.previewRow, { marginTop: t.spacing.sm }]}
          accessible
          accessibilityLabel={
            canSave ? `Preview: ${handle}, tagged ${trimmed}` : undefined
          }
        >
          <JText variant="small" tone="secondary" numberOfLines={1}>
            {handle}
          </JText>
          {canSave ? (
            <JText
              variant="micro"
              numberOfLines={1}
              style={[
                styles.previewTag,
                { color, borderColor: color, borderRadius: t.radius.sm },
              ]}
            >
              {trimmed}
            </JText>
          ) : (
            <JText variant="small" tone="tertiary">
              Type a label to preview
            </JText>
          )}
        </View>
        <View
          style={[styles.swatchRow, { marginTop: t.spacing.sm }]}
          accessibilityRole="radiogroup"
          accessibilityLabel="Tag color"
        >
          {TAG_COLORS.map((c) => (
            <Pressable
              key={c}
              onPress={() => setColor(c)}
              accessibilityRole="radio"
              accessibilityLabel={`Tag color ${COLOR_NAMES[c] ?? c}`}
              accessibilityState={{
                checked: color === c,
                selected: color === c,
              }}
              // 30pt dot inside a 44pt target.
              style={styles.swatchHit}
            >
              <View
                style={[
                  styles.swatch,
                  { backgroundColor: c },
                  color === c && {
                    borderWidth: 2.5,
                    borderColor: t.colors.text,
                  },
                ]}
              />
            </Pressable>
          ))}
        </View>
        <View style={[styles.btnRow, { marginTop: t.spacing.md }]}>
          {current ? (
            <Button
              title="Remove"
              variant="destructive"
              size="sm"
              accessibilityLabel="Remove tag"
              haptic="warning"
              onPress={() => {
                onSave(null);
                onClose();
              }}
            />
          ) : null}
          <View style={styles.flex} />
          <Button
            title="Cancel"
            variant="secondary"
            size="sm"
            accessibilityLabel="Cancel"
            onPress={onClose}
            style={{ marginRight: t.spacing.sm }}
          />
          <Button
            title="Save"
            size="sm"
            accessibilityLabel="Save tag"
            haptic="light"
            disabled={!canSave}
            onPress={save}
          />
        </View>
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  headerRow: { flexDirection: "row", alignItems: "center" },
  input: { borderWidth: StyleSheet.hairlineWidth },
  swatchRow: { flexDirection: "row" },
  previewRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  previewTag: {
    borderWidth: 1,
    paddingHorizontal: 5,
    paddingVertical: 1,
    overflow: "hidden",
    maxWidth: 200,
  },
  swatchHit: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  swatch: { width: SWATCH, height: SWATCH, borderRadius: SWATCH / 2 },
  btnRow: { flexDirection: "row", alignItems: "center" },
});
