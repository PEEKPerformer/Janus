import type { SourceAdapter } from "../core/adapter";
import { isConnectivityError } from "../core/errors";
import type { JanusId } from "../core/ids";
import type { Comment } from "../core/model";
import { track } from "../app/analytics";
import { isOffline } from "../app/offline";
import { enqueueComment, sendMayHaveLanded } from "../app/outbox";
import { bumpUsage } from "../app/usageStats";

export interface ReplyInput {
  postId: JanusId;
  /** The comment replied to, or the post itself. */
  parentId: JanusId;
  markdown: string;
  /** Names the reply in the outbox list. */
  postTitle: string;
}

export type SentReply =
  | { queued: false; created: Comment }
  /** In the outbox: `offline` = never tried, else it never got through. */
  | { queued: true; offline: boolean };

/**
 * Send a reply from wherever it was written (a thread, the inbox). It queues
 * in the outbox only when it can't have left: offline, or a connection that
 * never got through. Any other failure is thrown for the composer to say,
 * including no answer in time, when it may have posted (writeErrorInfo).
 */
export async function sendReply(
  adapter: SourceAdapter,
  { postTitle, ...input }: ReplyInput,
): Promise<SentReply> {
  if (isOffline()) {
    enqueueComment({ ...input, postTitle });
    return { queued: true, offline: true };
  }
  try {
    const created = await adapter.submitComment(input);
    void bumpUsage("commentsPosted", Date.now());
    track("comment_submitted", {
      source: adapter.source,
      top_level: input.parentId === input.postId,
    });
    return { queued: false, created };
  } catch (e) {
    if (!isConnectivityError(e) || sendMayHaveLanded(e)) throw e;
    enqueueComment({ ...input, postTitle });
    return { queued: true, offline: false };
  }
}

/** What a queued reply's toast says. */
export function queuedReplyMessage(sent: { offline: boolean }): string {
  return sent.offline
    ? "Queued — posts when you're online"
    : "Queued — posts when you're back";
}
