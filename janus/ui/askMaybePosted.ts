import { Alert } from "react-native";

import { isOffline } from "../app/offline";
import { resendOutboxEntry, type OutboxEntry } from "../app/outbox";
import { discardOutboxEntry } from "../app/viewerPosts";

/**
 * A queued reply that may already be up (outbox.ts `outboxMayHavePosted`):
 * whether to keep it is for the user, who can see the thread. `drain` sends
 * the outbox; offline, the reply waits for the reconnect like any other.
 */
export function askMaybePosted(entry: OutboxEntry, drain: () => void): void {
  Alert.alert(
    "This reply may have posted",
    "Look for it in the thread first. If it's there, discard this copy. If it isn't, send it again.",
    [
      { text: "Cancel", style: "cancel" },
      {
        text: "Discard",
        style: "destructive",
        onPress: () => discardOutboxEntry(entry),
      },
      {
        text: "Send again",
        onPress: () => {
          resendOutboxEntry(entry.id);
          if (!isOffline()) drain();
        },
      },
    ],
  );
}
