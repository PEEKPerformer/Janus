/**
 * The two rows a list merged from every signed-in account needs (Inbox,
 * Messages): which accounts it couldn't check, and its footer.
 *
 * API:
 *   <FailedAccounts failures={feed.partialFailures} onRetry onSignIn />
 *        nothing failed = nothing drawn
 *   <OlderFooter feed={feed} what="messages" />
 */
import React from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";

import type { SourceKind } from "../../core/ids";
import type { AggregateFeedState } from "../hooks";
import {
  failureCode,
  failureName,
  rateLimitInfo,
  type SourceFailure,
} from "../feedFailures";
import { useTheme } from "../theme";
import { Banner } from "./Banner";
import { Button } from "./Button";

/** "Reddit", "Reddit and lemmy.ml", "Reddit, lemmy.ml and hexbear.net". */
export function failedNames(failures: readonly SourceFailure[]): string {
  const names = [...new Set(failures.map(failureName))];
  if (names.length <= 2) return names.join(" and ");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * A quiet notice over the list that an account isn't in it. Without one a
 * list missing hexbear.net looks like a quiet day on hexbear.net.
 */
export function FailedAccounts({
  failures,
  onRetry,
  onSignIn,
}: {
  failures: readonly SourceFailure[];
  onRetry: () => void;
  onSignIn: (source: SourceKind) => void;
}) {
  if (failures.length === 0) return null;
  const names = failedNames(failures);
  // A session that ended doesn't come back on a retry.
  const signedOut = failures.every(
    (f) => failureCode(f.error) === "NOT_AUTHENTICATED",
  );
  return (
    <Banner
      tone="warning"
      icon="cloud-offline-outline"
      message={
        signedOut
          ? `Signed out of ${names} — tap to sign in`
          : `Couldn't check ${names} — tap to retry`
      }
      onPress={signedOut ? () => onSignIn(failures[0].source) : onRetry}
      testID="failed-accounts"
    />
  );
}

/**
 * The end of the list: a spinner while older items load, a retry when they
 * didn't, and a button when the runaway guard stopped a list too short to
 * scroll for more.
 */
export function OlderFooter({
  feed,
  what,
}: {
  feed: Pick<
    AggregateFeedState<unknown>,
    "loadingMore" | "loadMoreError" | "morePaused" | "atEnd" | "loadMoreNow"
  >;
  /** What is being loaded ("messages"). */
  what: string;
}) {
  const t = useTheme();
  if (feed.loadingMore)
    return (
      <ActivityIndicator
        color={t.colors.accentText}
        style={{ marginVertical: t.spacing.xl }}
        accessible
        accessibilityLabel={`Loading older ${what}`}
      />
    );
  const label = feed.loadMoreError
    ? rateLimitInfo(feed.loadMoreError)
      ? "Rate-limited — try again in a minute"
      : `Couldn't load older ${what} — try again`
    : feed.morePaused && !feed.atEnd
      ? `Load older ${what}`
      : null;
  if (!label) return <View style={{ height: t.spacing.xl }} />;
  return (
    <View style={styles.center}>
      <Button
        title={label}
        variant="ghost"
        size="sm"
        onPress={feed.loadMoreNow}
        testID="load-older"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  center: { alignItems: "center", paddingVertical: 8 },
});
