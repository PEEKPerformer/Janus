/**
 * What you folded and unfolded in the threads you opened this session, so
 * coming back to one finds it as you left it. In memory only: tomorrow a
 * thread is read afresh.
 */
import type { CommentNode } from "../../../core/comment-tree";
import type { JanusId } from "../../../core/ids";

/**
 * What the reader did, by comment: true folded it, false opened it. A comment
 * that isn't here is as the settings have it start.
 */
export type FoldChoices = ReadonlyMap<JanusId, boolean>;

const NONE: FoldChoices = new Map();
/** Threads remembered; the one touched longest ago goes first. */
const MAX_THREADS = 100;
const threads = new Map<JanusId, FoldChoices>();

export function foldsIn(postId: JanusId): FoldChoices {
  return threads.get(postId) ?? NONE;
}

export function rememberFolds(postId: JanusId, folds: FoldChoices): void {
  threads.delete(postId);
  threads.set(postId, folds);
  if (threads.size > MAX_THREADS)
    threads.delete(threads.keys().next().value as JanusId);
}

/** Test hook. */
export function __resetFolds(): void {
  threads.clear();
}

/** The comments that are folded: what you chose, over how they start. */
export function foldedIn(
  roots: readonly CommentNode[],
  folds: FoldChoices,
  start: { autoModerator: boolean },
): Set<JanusId> {
  const folded = new Set<JanusId>();
  for (const [id, on] of folds) if (on) folded.add(id);
  if (start.autoModerator)
    for (const { comment: c } of roots)
      if (
        !folds.has(c.id) &&
        c.author.username?.toLowerCase() === "automoderator"
      )
        folded.add(c.id);
  return folded;
}

/**
 * "Start with replies folded": the top-level comments shown without what's
 * under them, being every one you haven't opened or folded yourself.
 */
export function unopenedIn(
  roots: readonly CommentNode[],
  folds: FoldChoices,
): Set<JanusId> {
  return new Set(
    roots
      .filter((r) => r.replies.length > 0 && !folds.has(r.comment.id))
      .map((r) => r.comment.id),
  );
}
