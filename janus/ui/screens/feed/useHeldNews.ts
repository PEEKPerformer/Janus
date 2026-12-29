import { useEffect, useRef } from "react";

import { digestLine, type InboxDigest } from "../../InboxPollerService";
import { showToast } from "../../components/Toast";
import { SWAP_TOP_SLOP, type FeedSwapGate } from "./useFeedCache";

/**
 * The header cards worth knowing about before you're back at the top: a
 * source that stopped loading, and what arrived in your inbox while you were
 * away. Each is said once, as a toast; the card itself is there when the list
 * gets back to the top.
 */
export function useHeldNews({
  held,
  failureMessage,
  digest,
  openDigest,
  listKey,
  offset,
}: {
  /** Header parts waiting for the top (useSteadyHeader). */
  held: ReadonlySet<string>;
  failureMessage: string;
  digest: InboxDigest | null;
  openDigest: (target: "inbox" | "messages") => void;
  /** A new list: a source still failing on it may be mentioned again. */
  listKey: number | undefined;
  /** How far the list is scrolled right now. */
  offset: FeedSwapGate["offset"];
}): void {
  const latest = useRef(openDigest);
  latest.current = openDigest;
  // A new list came with the news and starts at its top: the card is about to
  // show there (useSteadyHeader).
  const atTop = () => offset() <= SWAP_TOP_SLOP;

  // A flaky source fails, recovers and fails again as pages load; once per
  // list is enough.
  const said = useRef(new Set<string>());
  useEffect(() => said.current.clear(), [listKey]);
  const failure = held.has("failures") ? failureMessage : "";
  useEffect(() => {
    if (!failure || said.current.has(failure) || atTop()) return;
    said.current.add(failure);
    showToast({
      message: failure,
      icon: "cloud-offline-outline",
      tone: "warning",
    });
  }, [failure]);

  const waiting = held.has("digest") ? digest : null;
  useEffect(() => {
    if (!waiting || atTop()) return;
    const onlyMessages = waiting.total === waiting.counts.messages;
    showToast({
      message: `While you were away: ${digestLine(waiting)}`,
      icon: "notifications-outline",
      durationMs: 6000,
      action: {
        label: onlyMessages ? "Open messages" : "Open inbox",
        onPress: () => latest.current(onlyMessages ? "messages" : "inbox"),
      },
    });
  }, [waiting]);
}
