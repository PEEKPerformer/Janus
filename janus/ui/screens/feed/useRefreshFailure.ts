import { useEffect, useRef } from "react";

import { rateLimitInfo } from "../../feedFailures";
import { spokenQuantity } from "../../format";
import { showToast, type ToastOptions } from "../../components/Toast";

/**
 * What to say when a refresh failed over posts that are still on screen.
 * A rate limit gives the wait instead of a Retry (retrying now would only
 * extend it).
 */
export function refreshFailureToast(
  error: Error,
  retry: () => void,
): ToastOptions {
  const limited = rateLimitInfo(error);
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

/**
 * Says so when a refresh fails while posts stay on screen — otherwise the
 * spinner goes away and it looks as if there was nothing new. Only from the
 * screen being looked at: a feed under a pushed post keeps quiet.
 */
export function useRefreshFailure({
  error,
  retry,
  navigation,
}: {
  error: Error | undefined;
  retry: () => void;
  navigation: { isFocused?: () => boolean };
}): void {
  const latest = useRef({ retry, navigation });
  latest.current = { retry, navigation };
  useEffect(() => {
    if (!error) return;
    const nav = latest.current.navigation;
    if (typeof nav.isFocused === "function" && !nav.isFocused()) return;
    showToast(refreshFailureToast(error, () => latest.current.retry()));
  }, [error]);
}
