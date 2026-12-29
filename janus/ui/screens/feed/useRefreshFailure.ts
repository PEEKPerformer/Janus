import { useEffect, useRef } from "react";

import { AggregateFeedError, rateLimitInfo } from "../../feedFailures";
import { spokenQuantity } from "../../format";
import {
  hideToast,
  showToast,
  type ToastOptions,
} from "../../components/Toast";
import type { QuietRefreshResult } from "../../hooks";
import { isDeferredError } from "../../../core/requestBudget";

/**
 * Nothing was sent: our own request budget held a catch-up back, to keep the
 * last requests for what the reader asks for. A Retry is one of those.
 */
const heldBack = (e: Error): boolean =>
  e instanceof AggregateFeedError
    ? e.failures.every((f) => isDeferredError(f.error))
    : isDeferredError(e);

/**
 * What to say when a refresh failed over posts that are still on screen.
 * A rate limit gives the wait instead of a Retry (retrying now would only
 * extend it).
 */
export function refreshFailureToast(
  error: Error,
  retry: () => void,
): ToastOptions {
  const limited = heldBack(error) ? null : rateLimitInfo(error);
  if (limited) {
    const wait = limited.retryAfterSeconds
      ? `about ${spokenQuantity(Math.ceil(limited.retryAfterSeconds / 60), "minute")}`
      : "a minute";
    return {
      message: `Rate-limited by the server. Try again in ${wait}.`,
      icon: "hourglass-outline",
      tone: "warning",
    };
  }
  return {
    message: "Couldn't refresh. Showing earlier posts.",
    icon: "cloud-offline-outline",
    tone: "danger",
    action: { label: "Retry", onPress: retry },
  };
}

/** "Refreshing…" goes when the answer comes; this is only in case none does. */
const REFRESHING_MS = 30_000;

/**
 * Says so when a refresh fails while posts stay on screen — otherwise the
 * spinner goes away and it looks as if there was nothing new. Only from the
 * screen being looked at: a feed under a pushed post keeps quiet.
 *
 * Its Retry refetches behind the list, where a slow one, or one that finds
 * nothing new, looks the same as a dead button. So that is said as well.
 */
export function useRefreshFailure({
  error,
  retry,
  navigation,
}: {
  error: Error | undefined;
  retry: () => Promise<QuietRefreshResult> | undefined;
  navigation: { isFocused?: () => boolean };
}): void {
  const latest = useRef({ retry, navigation });
  latest.current = { retry, navigation };
  useEffect(() => {
    const onScreen = () => {
      const nav = latest.current.navigation;
      return typeof nav.isFocused !== "function" || nav.isFocused();
    };
    const retryAloud = async () => {
      const working: ToastOptions = {
        message: "Refreshing…",
        icon: "refresh-outline",
        durationMs: REFRESHING_MS,
      };
      showToast(working);
      const result = await latest.current.retry();
      // Gone already: it failed again (the toast below), or the reader did
      // something else that had a word to say.
      if (!hideToast(working) || !onScreen()) return;
      // New posts show themselves, in the list or as the pill.
      if (result === "same")
        showToast({
          message: "You're up to date",
          icon: "checkmark-circle",
          tone: "success",
        });
      else if (result === "partial")
        showToast({
          message: "Nothing new. Some sources didn't load.",
          icon: "cloud-offline-outline",
          tone: "warning",
        });
    };
    if (error && onScreen())
      showToast(refreshFailureToast(error, () => void retryAloud()));
  }, [error]);
}
