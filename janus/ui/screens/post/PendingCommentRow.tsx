import React from "react";
import { Pressable, StyleSheet, View } from "react-native";
import type { ThreadRow } from "../../outboxPending";
import { useTheme } from "../../theme";
import { Icon } from "../../components/Icon";
import { JText } from "../../components/JText";
import { Markdown, markdownToPlainText } from "../../components/Markdown";
import {
  INDENT_STEP,
  MAX_INDENT,
  railColor,
} from "../../components/CommentItem";

export const PENDING_REPLY_NOTE = "Pending — sends when you're back online";
export const FAILED_REPLY_NOTE = "Not sent yet — retrying when you're online";
export const MAYBE_SENT_REPLY_NOTE = "May have posted · Tap for options";

/**
 * A reply you queued offline, shown in place under its parent: greyed, with
 * no vote / reply / menu (it doesn't exist on the server yet). The outbox
 * swaps it for the real comment when it sends. One that may have posted
 * already isn't sent again: a tap asks (`onAsk`). Indented and railed like a
 * CommentItem so it reads as part of the thread.
 */
export const PendingCommentRow = React.memo(function PendingCommentRow({
  row,
  colorfulRails,
  onAsk,
}: {
  row: ThreadRow;
  colorfulRails: boolean;
  onAsk?: (entryId: string) => void;
}) {
  const t = useTheme();
  const depth = row.depth;
  const indent = Math.min(depth, MAX_INDENT);
  const failed = row.pending?.failed ?? false;
  const maybeSent = row.pending?.maybeSent ?? false;
  const note = maybeSent
    ? MAYBE_SENT_REPLY_NOTE
    : failed
      ? FAILED_REPLY_NOTE
      : PENDING_REPLY_NOTE;
  const body = row.comment.body.markdown ?? row.comment.body.text ?? "";
  const level = depth > 0 ? `, reply level ${depth + 1}` : "";
  const Row: React.ElementType = maybeSent ? Pressable : View;
  return (
    <Row
      testID={`pending-${row.pending?.entryId ?? row.comment.id}`}
      accessible
      {...(maybeSent
        ? {
            accessibilityRole: "button",
            onPress: () => row.pending && onAsk?.(row.pending.entryId),
          }
        : null)}
      accessibilityLabel={`Your reply${level}. ${note}. ${markdownToPlainText(body)}`}
      style={[
        styles.row,
        {
          marginLeft: indent * INDENT_STEP,
          borderLeftWidth: depth > 0 ? 2 : 0,
          borderLeftColor:
            depth > 0 ? railColor(t, depth, colorfulRails) : "transparent",
          paddingLeft: depth > 0 ? 10 : t.spacing.lg,
          paddingRight: t.spacing.lg,
          paddingVertical: t.spacing.sm + 2,
          backgroundColor: t.colors.bg,
          borderBottomColor: t.colors.border,
        },
      ]}
    >
      <View style={styles.dim}>
        <View style={styles.meta}>
          <Icon
            name={failed ? "alert-circle-outline" : "time-outline"}
            size={t.iconSize.xs}
            color={failed ? t.colors.warning : t.colors.textTertiary}
          />
          <JText
            variant="small"
            tone="secondary"
            numberOfLines={1}
            style={styles.you}
          >
            You
          </JText>
          <JText
            variant="small"
            tone={failed ? "warning" : "tertiary"}
            numberOfLines={1}
            style={styles.note}
          >
            {note}
          </JText>
        </View>
        <View style={styles.body}>
          <Markdown source={body} color={t.colors.textSecondary} />
        </View>
      </View>
    </Row>
  );
});

const styles = StyleSheet.create({
  row: { borderBottomWidth: StyleSheet.hairlineWidth },
  dim: { opacity: 0.6 },
  meta: { flexDirection: "row", alignItems: "center" },
  you: { marginLeft: 5, fontWeight: "700" },
  note: { marginLeft: 6, flexShrink: 1 },
  body: { marginTop: 4 },
});
