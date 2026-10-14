import { useCallback, useRef, useState } from "react";

import { useAdapters } from "./AdapterContext";
import { playHaptic } from "./haptics";
import { showToast } from "./components/Toast";

/**
 * Switch the active Reddit account with the app's feedback vocabulary: a
 * selection tick on tap, then "Now browsing as u/x" — or why it didn't
 * happen (an expired session offers "Sign in"). One switch at a time: taps
 * while one is running are ignored. Resolves true when it switched.
 */
export function useRedditSwitch(): {
  switchTo: (username: string) => Promise<boolean>;
  busy: boolean;
} {
  const { switchReddit, requestLogin } = useAdapters();
  const [busy, setBusy] = useState(false);
  const running = useRef(false);

  const switchTo = useCallback(
    async (username: string) => {
      if (running.current) return false;
      running.current = true;
      setBusy(true);
      playHaptic("selection");
      try {
        const r = await switchReddit(username);
        if (r.ok) {
          showToast({
            message: `Now browsing as u/${r.account.username}`,
            icon: "swap-horizontal",
            tone: "success",
            haptic: "success",
          });
          return true;
        }
        showToast({
          // Short enough for the toast's two lines; "Sign in" carries the fix.
          message: r.active
            ? `${switchFailure(r.reason, username)} Still browsing as u/${r.active.username}.`
            : r.message,
          icon: "alert-circle-outline",
          tone: "warning",
          haptic: "warning",
          action:
            r.reason === "expired"
              ? { label: "Sign in", onPress: () => requestLogin("reddit") }
              : undefined,
        });
        return false;
      } finally {
        running.current = false;
        setBusy(false);
      }
    },
    [switchReddit, requestLogin],
  );

  return { switchTo, busy };
}

/** The toast's lead-in when a switch fails but another account stays active. */
function switchFailure(reason: string, username: string): string {
  switch (reason) {
    case "expired":
      return `u/${username}'s session expired.`;
    case "network":
      return "Couldn't reach Reddit.";
    case "busy":
      return "Reddit is busy — try again.";
    default:
      return `u/${username} isn't signed in here.`;
  }
}
