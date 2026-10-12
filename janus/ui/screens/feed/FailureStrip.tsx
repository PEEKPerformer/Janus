import React from "react";
import { Alert } from "react-native";

import { Banner } from "../../components/Banner";

/**
 * Sources that failed while the rest of the feed loaded: a quiet strip at the
 * top of the list, never a full-screen error. For a guest, Reddit's 403 is the
 * expected case — tapping it is the sign-in.
 */
export function FailureStrip({
  message,
  redditGuestBlocked,
  count,
  onSignIn,
  onDismiss,
}: {
  message: string;
  redditGuestBlocked: boolean;
  /** How many sources failed. */
  count: number;
  onSignIn: () => void;
  onDismiss: () => void;
}) {
  return (
    <Banner
      compact
      tone="warning"
      icon="cloud-offline-outline"
      message={
        redditGuestBlocked && count === 1
          ? "Reddit needs sign-in — tap to include it"
          : message
      }
      onPress={
        redditGuestBlocked
          ? onSignIn
          : () => Alert.alert("Some sources didn't load", message)
      }
      onDismiss={onDismiss}
      dismissLabel="Dismiss source warning"
      testID="feed-partial-failure"
    />
  );
}
