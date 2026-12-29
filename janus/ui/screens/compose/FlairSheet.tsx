/**
 * FlairSheet — pick a post's flair: one row each with the flair's own colour,
 * and a search field once there are more than fit a screen.
 *
 * API:
 *   <FlairSheet visible title choices selectedId? required?
 *               onChoose={(id | undefined) => void} onClose />
 */
import React, { useEffect, useState } from "react";
import { StyleSheet, TextInput, View } from "react-native";

import { JText } from "../../components/JText";
import { ListRow } from "../../components/ListRow";
import { Sheet } from "../../components/Sheet";
import { playHaptic } from "../../haptics";
import { singleLineInputType, useTheme } from "../../theme";
import type { PostFlairChoice } from "../../../core/model";

/** From here on a list is faster to search than to scroll. */
const SEARCH_FROM = 10;
/** Some communities have hundreds; the sheet draws this many at once. */
const SHOWN = 60;

export function FlairSheet({
  visible,
  title,
  choices,
  selectedId,
  required,
  onChoose,
  onClose,
}: {
  visible: boolean;
  title: string;
  choices: readonly PostFlairChoice[];
  selectedId?: string;
  /** There's no going without one. */
  required?: boolean;
  onChoose: (id: string | undefined) => void;
  onClose: () => void;
}) {
  const t = useTheme();
  const [query, setQuery] = useState("");
  useEffect(() => {
    if (visible) setQuery("");
  }, [visible]);

  const searchable = choices.length >= SEARCH_FROM;
  const q = query.trim().toLowerCase();
  const matches = q
    ? choices.filter((c) => c.text.toLowerCase().includes(q))
    : choices;
  const hidden = matches.length - SHOWN;
  const pick = (id: string | undefined) => {
    playHaptic("selection");
    onChoose(id);
    onClose();
  };

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title={title}
      dismissLabel="Close flair"
      keyboardAware={searchable}
      testID="flair-sheet"
    >
      {searchable ? (
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Search flair"
          placeholderTextColor={t.colors.textTertiary}
          autoCorrect={false}
          clearButtonMode="while-editing"
          returnKeyType="search"
          accessibilityLabel="Search flair"
          style={[
            singleLineInputType(t.type.body),
            styles.search,
            {
              color: t.colors.text,
              backgroundColor: t.colors.bg,
              borderColor: t.colors.border,
              borderRadius: t.radius.md,
              marginHorizontal: t.spacing.sm,
              marginBottom: t.spacing.sm,
              paddingHorizontal: t.spacing.md,
              minHeight: t.hit,
            },
          ]}
        />
      ) : null}
      {!required && !q ? (
        <ListRow
          title="No flair"
          icon="ban-outline"
          accessory="check"
          role="radio"
          selected={!selectedId}
          surface="none"
          onPress={() => pick(undefined)}
        />
      ) : null}
      {matches.slice(0, SHOWN).map((c) => (
        <ListRow
          key={c.id}
          title={c.text}
          titleLines={2}
          leading={
            <View
              style={[
                styles.swatch,
                {
                  borderRadius: t.radius.pill,
                  borderColor: t.colors.border,
                  backgroundColor: c.backgroundColor ?? "transparent",
                },
              ]}
            />
          }
          accessory="check"
          role="radio"
          selected={c.id === selectedId}
          surface="none"
          accessibilityLabel={`Flair: ${c.text}`}
          onPress={() => pick(c.id)}
        />
      ))}
      {!matches.length || hidden > 0 ? (
        <JText variant="meta" tone="tertiary" style={{ padding: t.spacing.lg }}>
          {matches.length
            ? `${hidden} more. Search to find them.`
            : `No flair called "${query.trim()}".`}
        </JText>
      ) : null}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  search: { borderWidth: StyleSheet.hairlineWidth },
  swatch: { width: 16, height: 16, borderWidth: StyleSheet.hairlineWidth },
});
