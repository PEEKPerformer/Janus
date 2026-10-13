import React from "react";

import { Banner } from "./Banner";
import { digestLine, type InboxDigest } from "../InboxPollerService";

function awayLabel(ms: number): string {
  const h = Math.round(ms / 3_600_000);
  if (h >= 24) {
    const d = Math.round(h / 24);
    return `${d} day${d === 1 ? "" : "s"}`;
  }
  if (h >= 1) return `${h} hour${h === 1 ? "" : "s"}`;
  const m = Math.max(30, Math.round(ms / 60_000));
  return `${m} minutes`;
}

/**
 * "While you were away": what arrived in your inbox since you last used
 * Janus (≥30 min), across every signed-in account. Shown at the top of the
 * root feed by the poller (InboxPollerService); tap opens the Inbox (or
 * Messages when it's only DMs), × dismisses.
 */
export function InboxDigestCard({
  digest,
  onOpen,
  onDismiss,
}: {
  digest: InboxDigest;
  onOpen: (target: "inbox" | "messages") => void;
  onDismiss: () => void;
}) {
  const onlyMessages = digest.total === digest.counts.messages;
  const where =
    digest.accounts.length > 1 ? ` across ${digest.accounts.join(", ")}` : "";
  return (
    <Banner
      tone="info"
      icon="notifications-outline"
      title="While you were away"
      message={`${digestLine(digest)}${where} in the last ${awayLabel(digest.awayMs)}.`}
      onPress={() => onOpen(onlyMessages ? "messages" : "inbox")}
      primaryAction={{
        label: onlyMessages ? "Open messages" : "Open inbox",
        onPress: () => onOpen(onlyMessages ? "messages" : "inbox"),
      }}
      onDismiss={onDismiss}
      dismissLabel="Dismiss inbox summary"
      testID="inbox-digest"
    />
  );
}
