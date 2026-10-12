import React from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";
import { useTheme } from "../theme";
import { JText } from "./JText";
import type { MentionSuggestion } from "../mentions";

/**
 * The W30 suggestion strip that sits directly above the markdown toolbar: a
 * horizontal row of avatar + handle (+ member/karma count) buttons. It never
 * takes the keyboard's focus — `keyboardShouldPersistTaps="always"` lets a tap
 * insert while the input stays focused. Each suggestion is one VoiceOver
 * button ("Mention u/name, 1.2k karma"); the row is labelled "Suggestions".
 *
 * API:
 *   <MentionSuggestions items loading onSelect testID? />
 */
export function MentionSuggestions({
  items,
  loading,
  onSelect,
  testID = "mention-suggestions",
}: {
  items: MentionSuggestion[];
  loading?: boolean;
  onSelect: (item: MentionSuggestion) => void;
  testID?: string;
}) {
  const t = useTheme();
  return (
    <View
      style={[styles.bar, { borderTopColor: t.colors.border }]}
      accessibilityLabel="Suggestions"
      testID={testID}
    >
      <ScrollView
        horizontal
        keyboardShouldPersistTaps="always"
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.row}
      >
        {items.length === 0 ? (
          <View style={styles.empty}>
            {loading ? (
              <ActivityIndicator size="small" color={t.colors.textTertiary} />
            ) : (
              <JText variant="meta" tone="tertiary">
                No matches
              </JText>
            )}
          </View>
        ) : (
          items.map((s) => (
            <Pressable
              key={s.key}
              onPress={() => onSelect(s)}
              accessibilityRole="button"
              accessibilityLabel={s.accessibilityLabel}
              testID={`${testID}-${s.label}`}
              style={({ pressed }) => [
                styles.item,
                {
                  backgroundColor: pressed
                    ? t.colors.cardPressed
                    : t.colors.card,
                  borderRadius: t.radius.md,
                },
              ]}
            >
              {s.avatar ? (
                <Image
                  source={{ uri: s.avatar }}
                  style={[styles.avatar, { backgroundColor: t.colors.border }]}
                  accessibilityIgnoresInvertColors
                />
              ) : (
                <View
                  style={[styles.avatar, { backgroundColor: t.colors.border }]}
                >
                  <Ionicons
                    name={s.kind === "user" ? "person" : "people"}
                    size={t.iconSize.xs}
                    color={t.colors.textSecondary}
                  />
                </View>
              )}
              <View style={styles.text}>
                <JText variant="label" numberOfLines={1}>
                  {s.label}
                </JText>
                {s.detail || s.title ? (
                  <JText variant="small" tone="tertiary" numberOfLines={1}>
                    {s.detail ?? s.title}
                  </JText>
                ) : null}
              </View>
            </Pressable>
          ))
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { borderTopWidth: StyleSheet.hairlineWidth },
  row: {
    gap: 8,
    paddingHorizontal: 8,
    paddingVertical: 6,
    alignItems: "center",
  },
  empty: { minHeight: 44, justifyContent: "center", paddingHorizontal: 8 },
  item: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 44,
    paddingHorizontal: 10,
    paddingVertical: 4,
    maxWidth: 240,
  },
  avatar: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  text: { marginLeft: 8, flexShrink: 1 },
});
