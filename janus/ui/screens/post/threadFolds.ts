/**
 * What you folded and unfolded in the threads you opened this session, so
 * coming back to one finds it as you left it. In memory only: tomorrow a
 * thread is read afresh.
 */
import type { CommentNode } from "../../../core/comment-tree";
import type { JanusId } from "../../../core/ids";
import type { Comment } from "../../../core/model";

/**
 * What the reader did, by comment: true folded it, false opened it. A comment
 * that isn't here is as the settings have it start.
 */
export type FoldChoices = ReadonlyMap<JanusId, boolean>;

const NONE: FoldChoices = new Map();
/** Threads remembered; the one touched longest ago goes first. */
const MAX_THREADS = 100;
const threads = new Map<JanusId, FoldChoices>();
/** The ones last opened with their replies folded. */
const startedFolded = new Set<JanusId>();

export function foldsIn(postId: JanusId): FoldChoices {
  return threads.get(postId) ?? NONE;
}

export function rememberFolds(postId: JanusId, folds: FoldChoices): void {
  threads.delete(postId);
  threads.set(postId, folds);
  if (threads.size > MAX_THREADS) {
    const oldest = threads.keys().next().value as JanusId;
    threads.delete(oldest);
    startedFolded.delete(oldest);
  }
}

/**
 * Whether a thread that opens with its replies folded has the rows it had when
 * you left it: it was opened that way this session, and what you opened in it
 * since is remembered.
 */
export function foldedAsBefore(postId: JanusId): boolean {
  return startedFolded.has(postId);
}

export function noteStart(postId: JanusId, repliesFolded: boolean): void {
  if (repliesFolded) startedFolded.add(postId);
  else startedFolded.delete(postId);
}

/** Test hook. */
export function __resetFolds(): void {
  threads.clear();
  startedFolded.clear();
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

/** How many comments under each of `hidden` are ones `is` picks (if any). */
export function countUnder(
  roots: readonly CommentNode[],
  hidden: ReadonlySet<JanusId>,
  is: (c: Comment) => boolean,
): Map<JanusId, number> {
  const count = (nodes: readonly CommentNode[]): number =>
    nodes.reduce((n, x) => n + (is(x.comment) ? 1 : 0) + count(x.replies), 0);
  const out = new Map<JanusId, number>();
  if (!hidden.size) return out;
  for (const r of roots) {
    const n = hidden.has(r.comment.id) ? count(r.replies) : 0;
    if (n) out.set(r.comment.id, n);
  }
  return out;
}

/**
 * "Start with replies folded": the top-level comments shown without what's
 * under them, being every one you haven't opened or folded yourself. One in
 * `collapsed` (AutoModerator's) is a single line already, count and all.
 */
export function unopenedIn(
  roots: readonly CommentNode[],
  folds: FoldChoices,
  collapsed: ReadonlySet<JanusId>,
): Set<JanusId> {
  return new Set(
    roots
      .filter(
        ({ comment: { id }, replies }) =>
          replies.length > 0 && !folds.has(id) && !collapsed.has(id),
      )
      .map((r) => r.comment.id),
  );
}
