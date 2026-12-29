import React from "react";
import { Pressable, StyleSheet, View, type ViewStyle } from "react-native";

import { useTheme, spacing } from "../../theme";
import { held } from "../../haptics";
import { compactNumber, spokenQuantity } from "../../format";
import { sourceTint } from "../../sourceLook";
import type { SourceKind } from "../../../core/ids";
import { spokenHome } from "../../spokenExcerpt";
import { Icon } from "../../components/Icon";
import { JText } from "../../components/JText";
import type { RowPosition } from "../../components/ListRow";
import type { PackedItem } from "../../../app/offlinePack";

/** What a packed thread is missing, in a few words (null = complete). */
export function packedRowNote(item: PackedItem): string | null {
  if (item.status === "failed") return "Couldn't be reached";
  const notes: string[] = [];
  if (item.status === "partial") {
    // A v2 row (measured) with no comment page: the comments call failed.
    if (item.commentsPacked === undefined && item.textBytes !== undefined)
      notes.push("comments missing");
    if ((item.imagesFailed ?? 0) > 0) notes.push("some images missing");
    if (!notes.length) notes.push("partly packed");
  }
  if (
    item.commentsPacked !== undefined &&
    item.commentsPacked < item.commentCount
  )
    notes.push(`first ${compactNumber(item.commentsPacked)} comments`);
  if (item.imagesSkipped) notes.push("text only");
  return notes.length
    ? notes.join(" · ").replace(/^./, (c) => c.toUpperCase())
    : null;
}

/** One packed thread, drawn as a row of an inset-grouped card. */
export function PackedRow({
  item,
  position,
  onPress,
  onLongPress,
}: {
  item: PackedItem;
  position: RowPosition;
  onPress: () => void;
  onLongPress: () => void;
}) {
  const t = useTheme();
  const r = t.radius.md;
  const corners: ViewStyle | null =
    position === "first"
      ? { borderTopLeftRadius: r, borderTopRightRadius: r }
      : position === "last"
        ? { borderBottomLeftRadius: r, borderBottomRightRadius: r }
        : position === "only"
          ? { borderRadius: r }
          : null;
  const separator = position === "first" || position === "middle";
  const note = packedRowNote(item);
  return (
    <Pressable
      onPress={onPress}
      onLongPress={held(onLongPress)}
      delayLongPress={300}
      accessibilityRole="button"
      accessibilityLabel={`${item.title}. ${spokenHome(item.community, item.source)}, ${spokenQuantity(item.commentCount, "comment")}${
        note ? `. ${note}` : ""
      }`}
      accessibilityHint="Opens the packed thread"
      accessibilityActions={[{ name: "remove", label: "Remove from pack" }]}
      onAccessibilityAction={(e) => {
        if (e.nativeEvent.actionName === "remove") onLongPress();
      }}
      style={({ pressed }) => [
        styles.row,
        {
          backgroundColor: pressed ? t.colors.cardPressed : t.colors.card,
          marginHorizontal: t.spacing.lg,
          paddingHorizontal: t.spacing.lg,
        },
        corners,
      ]}
    >
      <View style={styles.meta}>
        <View
          style={[
            styles.dot,
            {
              borderRadius: t.radius.pill,
              backgroundColor: sourceTint(t.colors, item.source as SourceKind),
            },
          ]}
        />
        <JText
          variant="small"
          tone="secondary"
          numberOfLines={1}
          style={styles.shrink}
        >
          {item.community}
        </JText>
        <View style={styles.flex} />
        <Icon
          name="chatbubble-outline"
          size={t.iconSize.xs}
          color={t.colors.textTertiary}
        />
        <JText
          variant="small"
          tone="tertiary"
          style={{ marginLeft: spacing.xs }}
        >
          {compactNumber(item.commentCount)}
        </JText>
      </View>
      <JText variant="body" numberOfLines={2} style={styles.title}>
        {item.title}
      </JText>
      {note ? (
        <JText
          variant="small"
          tone={item.status === "failed" ? "danger" : "tertiary"}
          numberOfLines={1}
          style={styles.title}
        >
          {note}
        </JText>
      ) : null}
      {separator ? (
        <View
          pointerEvents="none"
          style={[
            styles.separator,
            { left: t.spacing.lg, backgroundColor: t.colors.border },
          ]}
        />
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { paddingVertical: 10, minHeight: 44 },
  meta: { flexDirection: "row", alignItems: "center" },
  dot: { width: 8, height: 8, marginRight: 6 },
  shrink: { flexShrink: 1 },
  flex: { flex: 1 },
  title: { marginTop: spacing.xxs },
  separator: {
    position: "absolute",
    right: 0,
    bottom: 0,
    height: StyleSheet.hairlineWidth,
  },
});
