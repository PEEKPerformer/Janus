import { useMemo, useSyncExternalStore } from "react";

import {
  getPackManifest,
  packManifestVersion,
  subscribePackManifest,
  type PackManifest,
} from "../../../app/offlinePack";
import {
  listOutbox,
  outboxVersion,
  subscribeOutbox,
  type OutboxEntry,
} from "../../../app/outbox";

/** The pack manifest, live: re-reads on every pack/prune/delete/clear. */
export function usePackManifest(): PackManifest | null {
  const v = useSyncExternalStore(
    subscribePackManifest,
    packManifestVersion,
    packManifestVersion,
  );
  return useMemo(() => getPackManifest(), [v]);
}

/** The outbox, live: re-reads whenever an action is queued, sent or dropped. */
export function useOutboxEntries(): OutboxEntry[] {
  const v = useSyncExternalStore(subscribeOutbox, outboxVersion, outboxVersion);
  return useMemo(() => listOutbox(), [v]);
}
