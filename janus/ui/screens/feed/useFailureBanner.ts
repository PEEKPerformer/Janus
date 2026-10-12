import { useState } from "react";

import {
  describePartialFailures,
  failureSignature,
  isGuestRedditBlock,
  type SourceFailure,
} from "../../feedFailures";
import type { Post } from "../../../core/model";

/**
 * Sources that failed while the rest of the feed loaded: a quiet banner,
 * never a full-screen error. For a guest, Reddit's 403 is the expected case.
 * Dismissal is per instance and keyed by the failure signature, so a NEW set
 * of failures brings the banner back. Hidden offline (the pack is the feed).
 */
export function useFailureBanner({
  failures,
  offline,
  items,
}: {
  failures: SourceFailure[];
  offline: boolean;
  items: Post[];
}): {
  visible: boolean;
  message: string;
  redditGuestBlocked: boolean;
  count: number;
  dismiss: () => void;
} {
  const failureSig = failureSignature(failures);
  const [dismissedFailures, setDismissedFailures] = useState("");
  const showFailureBanner =
    !offline && failures.length > 0 && failureSig !== dismissedFailures;
  const redditGuestBlocked = failures.some(isGuestRedditBlock);
  const failureMessage = showFailureBanner
    ? describePartialFailures(
        failures,
        Array.from(new Set(items.map((p) => p.source))),
      )
    : "";
  return {
    visible: showFailureBanner,
    message: failureMessage,
    redditGuestBlocked,
    count: failures.length,
    dismiss: () => setDismissedFailures(failureSig),
  };
}
