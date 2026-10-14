import React, { startTransition, useCallback } from "react";
import { StyleSheet, TextInput, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { singleLineInputType, useTheme } from "../../theme";
import { IconButton } from "../../components/IconButton";
import { JText } from "../../components/JText";
import { useAnnounce } from "../../a11y";

/**
 * Find-in-thread bar (T19): the field, a "3 of 12" / "No matches" status
 * (announced as it changes), previous / next, the watch bell, close — all
 * 44pt IconButtons.
 */
export function ThreadSearchBar({
  query,
  status,
  matchCount,
  watched,
  showBellHint,
  onChangeQuery,
  onPrev,
  onNext,
  onToggleWatch,
  onClose,
}: {
  query: string;
  status: string;
  matchCount: number;
  watched: boolean;
  showBellHint: boolean;
  onChangeQuery: (q: string) => void;
  onPrev: () => void;
  onNext: () => void;
  onToggleWatch: () => void;
  onClose: () => void;
}) {
  const t = useTheme();
  // Uncontrolled: the field seeds from `query` when the bar opens and never
  // gets a `value` back (a controlled field lost the tail of a fast typing
  // burst on iOS); the thread re-searches in a transition, not per key.
  const onChangeText = useCallback(
    (q: string) => startTransition(() => onChangeQuery(q)),
    [onChangeQuery],
  );
  const canWatch = query.trim().length >= 2;
  // iOS ignores live regions: speak the status once typing pauses (A2).
  useAnnounce(query.trim() ? status : null, { delayMs: 600 });
  return (
    <View>
      <View
        style={[
          styles.bar,
          {
            backgroundColor: t.colors.bgElevated,
            borderBottomColor: t.colors.border,
            paddingLeft: t.spacing.lg,
          },
        ]}
      >
        <Ionicons
          name="search"
          size={t.iconSize.sm}
          color={t.colors.textTertiary}
        />
        <TextInput
          defaultValue={query}
          onChangeText={onChangeText}
          placeholder="Find in thread…"
          placeholderTextColor={t.colors.textTertiary}
          autoFocus
          autoCorrect={false}
          autoCapitalize="none"
          returnKeyType="search"
          onSubmitEditing={onNext}
          accessibilityLabel="Find in thread"
          style={[
            singleLineInputType(t.type.body),
            { minHeight: 33 },
            styles.input,
            { color: t.colors.text },
          ]}
        />
        <JText
          variant="small"
          tone={status === "No matches" ? "danger" : "tertiary"}
          accessibilityLabel={status || undefined}
        >
          {status}
        </JText>
        <IconButton
          icon="chevron-up"
          size="sm"
          tone="accent"
          label="Previous match"
          disabled={matchCount === 0}
          onPress={onPrev}
        />
        <IconButton
          icon="chevron-down"
          size="sm"
          tone="accent"
          label="Next match"
          disabled={matchCount === 0}
          onPress={onNext}
        />
        {canWatch ? (
          <IconButton
            icon="notifications-outline"
            selectedIcon="notifications"
            selected={watched}
            size="sm"
            tone="secondary"
            label={
              watched
                ? "Stop watching this term in the thread"
                : "Watch this term — get new matching comments as the thread updates"
            }
            onPress={onToggleWatch}
          />
        ) : null}
        <IconButton
          icon="close"
          size="sm"
          tone="secondary"
          label="Close search"
          onPress={onClose}
        />
      </View>
      {showBellHint ? (
        <View
          style={[
            styles.hint,
            {
              backgroundColor: t.colors.bgElevated,
              paddingHorizontal: t.spacing.lg,
            },
          ]}
        >
          <JText variant="small" tone="tertiary">
            Tip: tap the bell to watch this term — new matches in every edition
            land in your Briefing.
          </JText>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 44,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  input: { flex: 1, marginLeft: 8, paddingVertical: 6 },
  hint: { paddingVertical: 6 },
});
