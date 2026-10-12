import React from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { spacing, useTheme } from "../../theme";
import { rateLimitInfo } from "../../feedFailures";

export interface FeedFooterProps {
  loadingMore: boolean;
  loadMoreError: Error | null | undefined;
  atEnd: boolean;
  hasItems: boolean;
  onRetry: () => void;
}

/**
 * The list/grid footer: a spinner while paging, a retry (or rate-limit) row
 * when a page failed, "all caught up" at the end. Rendered by the parent as an
 * ELEMENT of this stable type — never an inline component, which would
 * remount the footer on every feed render.
 */
export function FeedFooter({
  loadingMore,
  loadMoreError,
  atEnd,
  hasItems,
  onRetry,
}: FeedFooterProps): React.ReactElement {
  const t = useTheme();
  if (loadingMore)
    return (
      <ActivityIndicator
        color={t.colors.accentText}
        style={{ marginVertical: spacing.xl }}
      />
    );
  if (loadMoreError) {
    // A lone source's 429, or every source of an aggregate page throttled.
    const rateLimit = rateLimitInfo(loadMoreError);
    const rateLimited = rateLimit !== null;
    const retryAfter = rateLimit?.retryAfterSeconds;
    return (
      <Pressable
        onPress={onRetry}
        accessibilityRole="button"
        accessibilityLabel="Retry loading more"
        style={styles.footerRetry}
      >
        <Ionicons
          name={rateLimited ? "hourglass-outline" : "refresh"}
          size={t.iconSize.xs}
          color={t.colors.accentText}
        />
        <Text
          style={[t.type.meta, { color: t.colors.accentText, marginLeft: 6 }]}
        >
          {rateLimited
            ? retryAfter
              ? `Rate-limited by the server — try again in ~${Math.ceil(retryAfter / 60)} min`
              : "Rate-limited by the server — give it a minute"
            : "Couldn't load more — tap to retry"}
        </Text>
      </Pressable>
    );
  }
  if (atEnd && hasItems)
    return (
      <Text
        style={[t.type.meta, styles.caughtUp, { color: t.colors.textTertiary }]}
      >
        You&apos;re all caught up
      </Text>
    );
  return <View style={{ height: 24 }} />;
}

const styles = StyleSheet.create({
  footerRetry: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 18,
  },
  caughtUp: { textAlign: "center", paddingVertical: spacing.xl },
});
