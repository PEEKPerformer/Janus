import React from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { Button } from "../../components/Button";
import { Icon } from "../../components/Icon";
import { JText } from "../../components/JText";
import { useTheme } from "../../theme";

/**
 * The strip over a thread opened at a comment its first page doesn't have:
 * "Finding that comment…" while it's read, then that what's below is one
 * conversation, with the way to the rest. Pinned, because you land scrolled
 * to the comment.
 */
export function ConversationBar({
  state,
  onShowThread,
}: {
  state: "finding" | "shown" | null;
  onShowThread: () => void;
}) {
  const t = useTheme();
  if (!state) return null;
  const finding = state === "finding";
  return (
    <View
      testID="conversation-bar"
      style={[
        styles.bar,
        {
          minHeight: t.hit,
          paddingLeft: t.spacing.lg,
          paddingRight: t.spacing.xs,
          backgroundColor: t.colors.bgElevated,
          borderColor: t.colors.border,
        },
      ]}
    >
      {finding ? (
        <ActivityIndicator size="small" color={t.colors.accentText} />
      ) : (
        <Icon
          name="chatbubbles-outline"
          size={t.iconSize.sm}
          color={t.colors.textSecondary}
        />
      )}
      <JText
        variant="meta"
        numberOfLines={1}
        style={[styles.text, { marginLeft: t.spacing.sm }]}
      >
        {finding ? "Finding that comment…" : "Showing one conversation"}
      </JText>
      {finding ? null : (
        <Button
          size="sm"
          variant="ghost"
          title="Show full thread"
          onPress={onShowThread}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  text: { flex: 1 },
});
