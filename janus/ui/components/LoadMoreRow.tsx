import React from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import type { VisibleComment } from "../../core/comment-tree";
import type { LoadMoreRef } from "../../core/model";
import { useTheme } from "../theme";
import { INDENT_STEP, MAX_INDENT, railColor } from "./CommentItem";

/**
 * Human label for how many replies are hidden behind a load-more ref. A
 * continuation (more comments at a level, not one comment's replies) reads
 * "comments".
 */
export function moreLabel(ref: LoadMoreRef, continuation = false): string {
  // Replies past Reddit's depth limit, which reddit.com words this way: the
  // app API marks the stub, JSON sends one naming no replies.
  if (
    !continuation &&
    ((ref.kind === "reddit-gql" && ref.tooDeep) ||
      (ref.kind === "reddit" && !ref.childIds.length))
  )
    return "Continue this thread";
  const n =
    ref.kind === "reddit"
      ? (ref.missingCount ?? ref.childIds.length)
      : ref.kind === "count-only" ||
          ref.kind === "reddit-page" ||
          ref.kind === "reddit-gql"
        ? ref.missingCount
        : ref.kind === "lemmy-subtree"
          ? (ref.missingCount ?? 0)
          : ref.kind === "hn"
            ? ref.ids.length
            : 0;
  const [one, many] = continuation
    ? ["comment", "comments"]
    : ["reply", "replies"];
  if (n > 0) return `Load ${n} more ${n === 1 ? one : many}`;
  return `Load more ${many}`;
}

/**
 * A "continue thread" row for a comment whose subtree the server truncated,
 * or (`item.continuation`) for the rest of a level after its last comment.
 * Shares the comment rows' indent + rail so it reads as part of that thread;
 * a failed fetch stays on the row as "Couldn't load — tap to retry".
 */
export function LoadMoreRow({
  item,
  busy,
  failed = false,
  colorfulRails = false,
  onPress,
}: {
  item: VisibleComment;
  busy: boolean;
  /** The last attempt failed — show the retry copy. */
  failed?: boolean;
  colorfulRails?: boolean;
  onPress: () => void;
}) {
  const t = useTheme();
  const indent = Math.min(item.depth, MAX_INDENT);
  const what = item.continuation ? "comments" : "replies";
  const label = failed
    ? "Couldn't load — tap to retry"
    : item.loadMore
      ? moreLabel(item.loadMore, item.continuation)
      : "Load more replies";
  // Which thread level the hidden replies belong to (A29); the rail shows it
  // visually. Roots aren't a reply level. "tap" → "double-tap" for VoiceOver.
  const spoken = `${failed ? `Couldn't load ${what}, double-tap to retry` : label}${
    item.depth > 0 ? `, reply level ${item.depth + 1}` : ""
  }`;
  return (
    <Pressable
      onPress={onPress}
      disabled={busy}
      accessibilityRole="button"
      accessibilityLabel={busy ? `Loading ${what}` : spoken}
      accessibilityState={{ busy, disabled: busy }}
      style={({ pressed }) => [
        styles.row,
        {
          minHeight: t.hit,
          marginLeft: indent * INDENT_STEP,
          borderLeftWidth: item.depth > 0 ? 2 : 0,
          borderLeftColor:
            item.depth > 0
              ? railColor(t, item.depth, colorfulRails)
              : "transparent",
          paddingLeft: item.depth > 0 ? 10 : t.spacing.lg,
          borderBottomColor: t.colors.border,
          backgroundColor: pressed ? t.colors.cardPressed : t.colors.bg,
        },
      ]}
    >
      {busy ? (
        <ActivityIndicator
          size="small"
          color={t.colors.accentText}
          accessibilityLabel={`Loading ${what}`}
        />
      ) : (
        <Ionicons
          name={failed ? "refresh-outline" : "add-circle-outline"}
          size={t.iconSize.sm}
          color={failed ? t.colors.danger : t.colors.accentText}
        />
      )}
      <Text
        style={[
          t.type.label,
          {
            color: failed ? t.colors.danger : t.colors.accentText,
            marginLeft: 8,
          },
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    paddingRight: 16,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
});
