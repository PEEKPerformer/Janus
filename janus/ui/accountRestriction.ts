import { Alert } from "react-native";
import { useEffect, useRef } from "react";

import type { AccountRestriction } from "../core/adapter";
import { useAdapters } from "./AdapterContext";
import { showToast } from "./components/Toast";
import { openExternal } from "./links";

/** Where Reddit lets a locked account choose a new password. */
export const REDDIT_PASSWORD_URL = "https://www.reddit.com/password";

const day = (ms: number) =>
  new Date(ms).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });

/** The short form, for an account's row. */
export function restrictionLabel(r: AccountRestriction): string {
  if (r.kind === "locked") return "Locked by Reddit";
  return r.until ? `Suspended until ${day(r.until)}` : "Suspended by Reddit";
}

/** What happened, and what to do about it. */
export function restrictionNotice(
  r: AccountRestriction,
  username: string,
): { title: string; message: string } {
  return r.kind === "locked"
    ? {
        title: `Reddit locked u/${username}`,
        message:
          "Reddit saw unusual activity on this account, which a VPN can set off. You can read, but it refuses votes, comments and posts until you reset the password on reddit.com.",
      }
    : {
        title: `Reddit suspended u/${username}`,
        message: `${r.until ? `Until ${day(r.until)}.` : "There's no end date."} You can read, but Reddit refuses votes, comments and posts from it.`,
      };
}

/** The suspension as a toast: two lines are all it gets (Toast), so short. */
export function suspendedToast(
  r: Extract<AccountRestriction, { kind: "suspended" }>,
  username: string,
): string {
  const end = r.until ? `until ${day(r.until)}` : "with no end date";
  return `Reddit suspended u/${username} ${end}. You can only read.`;
}

/**
 * Says once that the account you browse Reddit as is locked or suspended,
 * after a launch, a sign-in or a switch: Reddit itself only refuses each
 * vote and comment, without a reason. A lock can be lifted by the user, so
 * that one is an alert; a suspension can only be waited out, so it's a toast.
 */
export function AccountRestrictionNotice(): null {
  const { redditAccounts } = useAdapters();
  const said = useRef(new Set<string>());
  const active = redditAccounts.find((r) => r.active);
  const key = active?.restriction
    ? `${active.id} ${JSON.stringify(active.restriction)}`
    : null;
  useEffect(() => {
    if (!key || !active?.restriction || said.current.has(key)) return;
    const { restriction, username } = active;
    // After "Now browsing as…", which the same change brings up.
    const id = setTimeout(() => {
      said.current.add(key);
      if (restriction.kind === "locked") {
        const { title, message } = restrictionNotice(restriction, username);
        Alert.alert(title, message, [
          { text: "Not now", style: "cancel" },
          {
            text: "Reset password",
            onPress: () => void openExternal(REDDIT_PASSWORD_URL),
          },
        ]);
      } else
        showToast({
          message: suspendedToast(restriction, username),
          icon: "alert-circle-outline",
          tone: "warning",
          durationMs: 8000,
        });
    }, 800);
    return () => clearTimeout(id);
  }, [key]);
  return null;
}
