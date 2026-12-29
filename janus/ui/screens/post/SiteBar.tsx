import React from "react";
import { StyleSheet, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useTheme } from "../../theme";
import { compactNumber, spokenQuantity } from "../../format";
import { Button } from "../../components/Button";
import { IconButton } from "../../components/IconButton";
import { JText } from "../../components/JText";

/**
 * PostActionBar's place under a post from a site Janus only reads (Hacker
 * News): the counts, one button to the site itself, where you can vote and
 * reply, and Share.
 */
export function SiteBar({
  site,
  score,
  commentCount,
  onOpen,
  onShare,
}: {
  /** The site's name. */
  site: string;
  /** Both undefined for a post that takes neither (a job ad). */
  score?: number;
  commentCount?: number;
  onOpen: () => void;
  onShare: () => void;
}) {
  const t = useTheme();
  return (
    <View
      style={[
        styles.bar,
        {
          marginTop: t.spacing.lg,
          borderTopColor: t.colors.border,
          paddingTop: t.spacing.xs,
          minHeight: t.hit,
          gap: t.spacing.lg,
        },
      ]}
    >
      {score === undefined ? null : (
        <JText
          variant="meta"
          tone="secondary"
          accessibilityLabel={spokenQuantity(score, "point")}
        >
          ↑ {compactNumber(score)}
        </JText>
      )}
      {commentCount === undefined ? null : (
        <View
          accessible
          accessibilityLabel={spokenQuantity(commentCount, "comment")}
          style={styles.count}
        >
          <Ionicons
            name="chatbubble-outline"
            size={t.iconSize.sm}
            color={t.colors.textSecondary}
          />
          <JText variant="meta" tone="secondary" style={{ marginLeft: 5 }}>
            {compactNumber(commentCount)}
          </JText>
        </View>
      )}
      <View style={styles.actions}>
        <Button
          title={`Open on ${site}`}
          variant="ghost"
          size="sm"
          hint={score === undefined ? undefined : "To vote and reply there"}
          onPress={onOpen}
          style={styles.open}
          testID="post-open-site"
        />
        <IconButton
          icon="share-outline"
          size="md"
          tone="secondary"
          label="Share post"
          onPress={onShare}
          style={{ marginRight: -12 }}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  count: { flexDirection: "row", alignItems: "center" },
  actions: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
  },
  open: { flexShrink: 1 },
});
