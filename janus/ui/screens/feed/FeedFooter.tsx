import React from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";

import { spacing, useTheme } from "../../theme";
import { rateLimitInfo } from "../../feedFailures";
import { useAnnounce } from "../../a11y";
import { spokenQuantity } from "../../format";
import { Icon } from "../../components/Icon";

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
  // A lone source's 429, or every source of an aggregate page throttled.
  const rateLimit =
    !loadingMore && loadMoreError ? rateLimitInfo(loadMoreError) : null;
  const retryAfter = rateLimit?.retryAfterSeconds;
  const errorText =
    loadingMore || !loadMoreError
      ? null
      : rateLimit
        ? retryAfter
          ? `Rate-limited by the server — try again in ~${Math.ceil(retryAfter / 60)} min`
          : "Rate-limited by the server — give it a minute"
        : "Couldn't load more — tap to retry";
  // What VoiceOver says ("about 2 minutes", not "tilde 2 min").
  const spokenError =
    errorText === null
      ? null
      : rateLimit
        ? retryAfter
          ? `Rate-limited by the server. Try again in about ${spokenQuantity(Math.ceil(retryAfter / 60), "minute")}`
          : "Rate-limited by the server. Give it a minute"
        : "Couldn't load more posts";
  // A29: a failed page is otherwise silent below the fold.
  useAnnounce(spokenError);
  if (loadingMore)
    return (
      <ActivityIndicator
        color={t.colors.accentText}
        style={{ marginVertical: spacing.xl }}
        accessible
        accessibilityLabel="Loading more posts"
        testID="feed-footer-loading"
      />
    );
  if (errorText) {
    return (
      <Pressable
        onPress={onRetry}
        accessibilityRole="button"
        // The whole message, rate-limit wait included, then the action.
        accessibilityLabel={`${spokenError}. Retry`}
        style={styles.footerRetry}
        testID="feed-footer-retry"
      >
        <Icon
          name={rateLimit ? "hourglass-outline" : "refresh"}
          size={t.iconSize.xs}
          color={t.colors.accentText}
        />
        <Text
          style={[t.type.meta, { color: t.colors.accentText, marginLeft: 6 }]}
        >
          {errorText}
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
