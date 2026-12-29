import { useMemo, useSyncExternalStore } from "react";
import type { VisibleComment } from "../core/comment-tree";
import type { JanusId } from "../core/ids";
import type { Comment, Post } from "../core/model";
import { Vote } from "../core/vote";
import {
  outboxMayHavePosted,
  outboxVersion,
  queuedCommentsFor,
  queuedVoteFor,
  subscribeOutbox,
  type OutboxEntry,
} from "../app/outbox";

/**
 * The thread's view of the offline outbox: replies you queued show in place
 * as greyed "pending" comments, and a queued vote shows on its vote control
 * as pending, until the outbox sends them.
 */

/** Re-render on any outbox change. */
export function useOutboxVersion(): number {
  return useSyncExternalStore(subscribeOutbox, outboxVersion, outboxVersion);
}

/** The vote queued for `target`, or null — live. */
export function useQueuedVote(target: string): Vote | null {
  useOutboxVersion();
  return queuedVoteFor(target);
}

/**
 * The vote state to show for a target with a queued vote, given what the
 * screen knows: a local (optimistic) state wins — it's the same vote the
 * outbox holds, already counted — otherwise the queued direction is applied
 * to the server copy's score (a reopened thread).
 */
export function withQueuedVote(
  server: { vote: Vote; score: number },
  local: { vote: Vote; score: number } | undefined,
  queued: Vote | null,
): { vote: Vote; score: number } | undefined {
  if (local) return local;
  if (queued === null || queued === server.vote) return undefined;
  return { vote: queued, score: server.score + (queued - server.vote) };
}

/** A row in the thread list: a real comment, or one of your queued replies. */
export type ThreadRow = VisibleComment & {
  pending?: {
    entryId: string;
    failed: boolean;
    /** It went out, and may be in the thread already. */
    maybeSent?: boolean;
    queuedAt: number;
  };
};

export const PENDING_PREFIX = "pending:";

/** A queued reply as a Comment-shaped row (never sent anywhere). */
export function pendingReplyComment(
  entry: OutboxEntry,
  post: Post,
  me: { id?: string; username: string } | null,
): Comment | null {
  if (entry.action.kind !== "comment") return null;
  const a = entry.action;
  const username = me?.username ?? "you";
  return {
    id: `${PENDING_PREFIX}${entry.id}` as JanusId,
    dedupKey: `${PENDING_PREFIX}${entry.id}` as Comment["dedupKey"],
    source: post.source,
    instance: post.instance,
    postId: post.id,
    parentId: (a.parentId === post.id ? undefined : a.parentId) as
      | JanusId
      | undefined,
    author: {
      id: (me?.id ?? `${PENDING_PREFIX}me`) as JanusId,
      username,
      handle: username,
    },
    body: { markdown: a.markdown, text: a.markdown },
    createdAt: entry.queuedAt,
    score: 1,
    scoreHidden: true,
    userVote: Vote.Up,
    saved: false,
    isOP: false,
    isStickied: false,
    distinguished: null,
    depth: 0,
    childCount: 0,
    permalinkRoute: post.permalinkRoute,
    ext: post.ext,
  };
}

/**
 * Insert queued replies into the flattened thread: a reply to a comment goes
 * right after that comment's visible subtree (one level deeper); a reply to
 * the post goes at the top, where you'll see it. A reply under a collapsed
 * (or hidden) comment stays hidden with it; one whose parent isn't loaded at
 * all shows at the top level rather than vanishing. Pure.
 */
export function withPendingReplies(
  visible: VisibleComment[],
  pending: { entry: OutboxEntry; comment: Comment }[],
  known: { has: (id: string) => boolean },
): ThreadRow[] {
  if (pending.length === 0) return visible;
  const top: ThreadRow[] = [];
  const under = new Map<string, ThreadRow[]>();
  for (const { entry, comment } of pending) {
    const meta = {
      entryId: entry.id,
      failed: entry.status === "failed",
      maybeSent: outboxMayHavePosted(entry),
      queuedAt: entry.queuedAt,
    };
    const row = (depth: number): ThreadRow => ({
      comment: { ...comment, depth },
      depth,
      descendantCount: 0,
      hasChildren: false,
      collapsed: false,
      pending: meta,
    });
    const parent = comment.parentId;
    if (!parent || !known.has(parent)) top.push(row(0));
    else {
      const list = under.get(parent) ?? [];
      list.push(row(-1)); // depth fixed once the parent's row is found
      under.set(parent, list);
    }
  }
  if (under.size === 0) return [...top, ...visible];

  const out: ThreadRow[] = [...top];
  // Parents whose subtree we're inside, innermost last: flush their pending
  // replies when the walk leaves the subtree.
  const open: { id: string; depth: number }[] = [];
  const flushTo = (depth: number) => {
    while (open.length && open[open.length - 1].depth >= depth) {
      const p = open.pop()!;
      for (const r of under.get(p.id) ?? [])
        out.push({
          ...r,
          depth: p.depth + 1,
          comment: { ...r.comment, depth: p.depth + 1 },
        });
    }
  };
  for (const v of visible) {
    flushTo(v.depth);
    out.push(v);
    // A folded parent hides its pending replies along with the rest.
    if (
      !v.loadMore &&
      !v.collapsed &&
      !v.repliesHidden &&
      under.has(v.comment.id)
    )
      open.push({ id: v.comment.id, depth: v.depth });
  }
  flushTo(0);
  return out;
}

/** Queued replies on a thread, as rows-to-be — live. */
export function usePendingReplies(
  post: Post,
  me: { id?: string; username: string } | null,
): { entry: OutboxEntry; comment: Comment }[] {
  const v = useOutboxVersion();
  const meId = me?.id;
  const meName = me?.username;
  return useMemo(() => {
    const who = meName ? { id: meId, username: meName } : null;
    const out: { entry: OutboxEntry; comment: Comment }[] = [];
    for (const entry of queuedCommentsFor(post.id)) {
      const comment = pendingReplyComment(entry, post, who);
      if (comment) out.push({ entry, comment });
    }
    return out;
    // `v` re-reads the outbox on every change.
  }, [v, post, meId, meName]);
}
