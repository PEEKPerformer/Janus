import React from "react";

import { useTheme } from "../../theme";
import { SettingsGroup } from "../../components/ListGroup";
import { ListRow } from "../../components/ListRow";
import { IconButton } from "../../components/IconButton";
import { outboxSubtitle, outboxTitle } from "../../planeCopy";
import { getPackedPost } from "../../../app/offlinePack";
import {
  outboxEntryHeld,
  outboxMayHavePosted,
  outboxRetries,
  type OutboxEntry,
} from "../../../app/outbox";
import { askMaybePosted } from "../../askMaybePosted";
import { discardOutboxEntry } from "../../../app/viewerPosts";
import { useOptionalAdapters } from "../../AdapterContext";

/**
 * Votes and replies made offline, waiting to send. Each row says what it is
 * and on what, how long it's waited (or why it didn't send), and can be
 * discarded. "Send now" retries everything when online, but for a reply that
 * may have posted: a tap on that one asks what to do with it.
 */
export function OutboxSection({
  entries,
  offline,
  onSendNow,
}: {
  entries: OutboxEntry[];
  offline: boolean;
  onSendNow: () => void;
}) {
  const t = useTheme();
  const activeIds = (useOptionalAdapters()?.accounts ?? []).map((a) => a.id);
  if (entries.length === 0) return null;
  const sendable = entries.filter((e) => !outboxMayHavePosted(e));
  const failed = sendable.filter((e) => e.status === "failed");
  const held = sendable.filter((e) => outboxEntryHeld(e, activeIds)).length;
  return (
    <SettingsGroup
      header={`Waiting to send (${entries.length})`}
      headerAction={
        offline || sendable.length === 0
          ? undefined
          : { label: "Send now", onPress: onSendNow }
      }
      footer={
        sendable.length === 0
          ? undefined
          : offline
            ? "Sends automatically when you're back online."
            : failed.length > 0
              ? failed.some(outboxRetries)
                ? "Some didn't send. They retry each time you're online — or discard them."
                : "Some didn't send. Send them now, or discard them."
              : held > 0
                ? "Actions queued as another account only send as that account — switch to it to send them, or discard them."
                : undefined
      }
      testID="pack-outbox"
    >
      {entries.map((entry) => (
        <ListRow
          key={entry.id}
          title={outboxTitle(
            entry,
            entry.action.kind === "vote"
              ? getPackedPost(entry.action.target)?.title
              : undefined,
          )}
          titleLines={2}
          subtitle={outboxSubtitle(
            entry,
            Date.now(),
            outboxEntryHeld(entry, activeIds),
          )}
          icon={
            entry.action.kind === "vote"
              ? entry.action.vote < 0
                ? "arrow-down-circle-outline"
                : "arrow-up-circle-outline"
              : "chatbubble-ellipses-outline"
          }
          iconTint={
            outboxMayHavePosted(entry)
              ? t.colors.warning
              : entry.status === "failed"
                ? t.colors.danger
                : undefined
          }
          onPress={
            outboxMayHavePosted(entry)
              ? () => askMaybePosted(entry, onSendNow)
              : undefined
          }
          accessory={
            <IconButton
              icon="close-circle"
              size="sm"
              tone="tertiary"
              label="Discard queued action"
              onPress={() => discardOutboxEntry(entry)}
            />
          }
        />
      ))}
    </SettingsGroup>
  );
}
