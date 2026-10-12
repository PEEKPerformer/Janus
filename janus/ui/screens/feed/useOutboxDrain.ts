import { useEffect, useRef } from "react";

import { isOffline } from "../../../app/offline";
import { drainOutbox, outboxCount } from "../../../app/outbox";
import type { AdapterForEntity, FeedNavigation } from "./types";

/**
 * Plane mode: flush the queued-action outbox on reconnect, and — a safety
 * net for actions that never saw an offline→online flip (a vote queued on a
 * transient failure in a garage) — on mount and whenever the feed regains
 * focus while connected. The outbox's `draining` lock is global, so two
 * mounted feeds draining at once is harmless.
 */
export function useOutboxDrain({
  offline,
  adapterForEntity,
  navigation,
}: {
  offline: boolean;
  adapterForEntity: AdapterForEntity;
  navigation: Pick<FeedNavigation, "addListener">;
}): void {
  // Plane mode: flush the outbox on reconnect.
  const wasOffline = useRef(false);
  useEffect(() => {
    if (wasOffline.current && !offline) void drainOutbox(adapterForEntity);
    wasOffline.current = offline;
  }, [offline, adapterForEntity]);
  // Safety net for queued actions that never saw an offline->online flip
  // (a vote queued on a transient failure in a garage): drain on mount and
  // whenever the feed regains focus while connected.
  useEffect(() => {
    const tryDrain = () => {
      if (!isOffline() && outboxCount() > 0) void drainOutbox(adapterForEntity);
    };
    tryDrain();
    return navigation.addListener("focus", tryDrain);
  }, [navigation, adapterForEntity]);
}
