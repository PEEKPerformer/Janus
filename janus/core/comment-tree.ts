/**
 * The single, source-agnostic comment-tree machinery. Both adapters return a
 * FLAT Comment[] (each with `parentId` + `depth`); `buildCommentTree` re-nests
 * them, and `flattenVisible` turns the tree (plus a collapsed-set) back into a
 * flat, depth-tagged list so the UI can render each comment as its OWN
 * virtualized FlashList row instead of mounting whole subtrees at once.
 */

import type { Comment, LoadMoreRef } from "./model";
import type { JanusId } from "./ids";

export interface CommentNode {
  comment: Comment;
  replies: CommentNode[];
}

/**
 * Build a forest from a flat list, preserving input order at every level.
 * Hardened against malformed federated data: a comment that is its own parent,
 * or whose parent chain would form a cycle, degrades to a root rather than
 * vanishing (zero roots) or causing infinite recursion downstream.
 */
export function buildCommentTree(flat: Comment[]): CommentNode[] {
  const nodes = new Map<JanusId, CommentNode>();
  for (const comment of flat) nodes.set(comment.id, { comment, replies: [] });

  const wouldCycle = (childId: JanusId, parentId: JanusId): boolean => {
    let cursor: JanusId | undefined = parentId;
    let hops = 0;
    while (cursor && hops < 10_000) {
      if (cursor === childId) return true;
      cursor = nodes.get(cursor)?.comment.parentId;
      hops++;
    }
    return false;
  };

  const roots: CommentNode[] = [];
  for (const comment of flat) {
    const node = nodes.get(comment.id)!;
    const pid = comment.parentId;
    const parent = pid && pid !== comment.id ? nodes.get(pid) : undefined;
    if (parent && !wouldCycle(comment.id, pid!)) parent.replies.push(node);
    else roots.push(node);
  }
  return roots;
}

/**
 * `next`, with each row that says the same as one in `prev` replaced by that
 * one. Flattening makes every row anew, so folding one comment would have the
 * list draw all of them again.
 */
export function keepSameRows(
  prev: readonly VisibleComment[],
  next: VisibleComment[],
): VisibleComment[] {
  const key = (v: VisibleComment) =>
    v.loadMore ? `more:${loadMoreKey(v)}` : v.comment.id;
  const had = new Map(prev.map((v) => [key(v), v]));
  return next.map((v) => {
    const old = had.get(key(v));
    return old &&
      old.comment === v.comment &&
      old.depth === v.depth &&
      old.descendantCount === v.descendantCount &&
      old.hasChildren === v.hasChildren &&
      old.collapsed === v.collapsed &&
      old.repliesHidden === v.repliesHidden &&
      old.loadMore === v.loadMore &&
      old.continuation === v.continuation
      ? old
      : v;
  });
}

/** Total comment count in a forest. */
export function countComments(forest: CommentNode[]): number {
  let n = 0;
  for (const node of forest) n += 1 + countComments(node.replies);
  return n;
}

export interface VisibleComment {
  comment: Comment;
  depth: number;
  /** Total descendants in the full subtree (for the collapsed "+N" badge). */
  descendantCount: number;
  hasChildren: boolean;
  collapsed: boolean;
  /** Its replies are folded away, the comment itself isn't. */
  repliesHidden?: boolean;
  /**
   * When set, this row is a "load more replies" affordance for `comment` (whose
   * subtree was truncated by the server). `comment` carries the parent context.
   */
  loadMore?: LoadMoreRef;
  /**
   * The load-more row is `comment`'s continuation: more comments at its own
   * level (its siblings, or further roots), not its replies.
   */
  continuation?: boolean;
}

/**
 * The key a load-more row's state (loaded, loading, failed) is kept under:
 * the comment's id for its replies, `<id>#more` for the rest of its level,
 * so a comment can have both rows at once. Not an id of anything.
 */
export function loadMoreKey(row: {
  comment: Comment;
  continuation?: boolean;
}): JanusId {
  return row.continuation
    ? (`${row.comment.id}#more` as JanusId)
    : row.comment.id;
}

/**
 * Hangs `ref`, the rest of a level, as the continuation of the level's last
 * comment in `comments`: the last at `level.depth` (default `ref.depth`),
 * under `level.parentId` when one is given. Comments loaded through it
 * carry their parent (none for roots), so buildCommentTree puts them after
 * that comment's siblings, where its row was. Returns false when there is
 * no comment at that level.
 */
export function hangContinuation(
  comments: readonly Comment[],
  ref: LoadMoreRef,
  level: { depth?: number; parentId?: JanusId } = {},
): boolean {
  const depth = level.depth ?? ref.depth;
  for (let i = comments.length - 1; i >= 0; i--) {
    const c = comments[i];
    if (c.depth !== depth || (level.parentId && c.parentId !== level.parentId))
      continue;
    c.continuation = ref;
    return true;
  }
  return false;
}

/**
 * How many of each comment's replies are missing from `comments`, for a
 * source that only says how many a comment has in all (Lemmy's
 * `child_count`). Each missing reply counts once, against the deepest loaded
 * comment it is known to be under, so a gap shows where it is and not again
 * on every comment above it.
 */
export function missingReplies(
  comments: readonly Comment[],
): Map<JanusId, number> {
  const byId = new Map(comments.map((c) => [c.id, c]));
  const parentOf = (c: Comment) =>
    c.parentId === c.id ? undefined : c.parentId && byId.get(c.parentId);
  const loaded = new Map<JanusId, number>();
  for (const c of comments) {
    // Bounded: malformed federated data can name parents in a circle.
    let up = parentOf(c);
    for (let hops = 0; up && hops < 200; up = parentOf(up), hops++)
      loaded.set(up.id, (loaded.get(up.id) ?? 0) + 1);
  }
  const short = (c: Comment) =>
    Math.max(0, c.childCount - (loaded.get(c.id) ?? 0));
  const out = new Map<JanusId, number>();
  for (const c of comments) if (short(c)) out.set(c.id, short(c));
  for (const c of comments) {
    const parent = parentOf(c);
    const n = short(c);
    if (n && parent) out.set(parent.id, (out.get(parent.id) ?? 0) - n);
  }
  for (const [id, n] of out) if (n <= 0) out.delete(id);
  return out;
}

/**
 * Comments in `shown` whose "load more" has nothing left behind it once
 * `answer` is in: the ones it brought back without a row of their own.
 *
 * Lemmy and Reddit's app API say on every comment what they left out of it,
 * but Reddit's JSON sends the comments above a linked one with only the
 * reply on the way there, and doesn't mention the others. So a Reddit row
 * also has to have got what it promised: the replies it names, or as many
 * new ones as it counted.
 */
export function filledRows(
  answer: readonly Comment[],
  shown: ReadonlyMap<string, Comment>,
): JanusId[] {
  const byId = new Map(answer.map((c) => [c.id, c]));
  const has = (native: string) =>
    answer.some((c) => c.id.endsWith(`:${native}`));
  const came = new Map<JanusId, number>();
  for (const c of answer) {
    if (shown.has(c.id)) continue;
    // Bounded: malformed federated data can name parents in a circle.
    let up = c.parentId;
    for (let hops = 0; up && hops < 200; up = byId.get(up)?.parentId, hops++)
      came.set(up, (came.get(up) ?? 0) + 1);
  }
  const kept = (c: Comment, ref: LoadMoreRef) => {
    if (ref.kind === "lemmy-subtree" || ref.kind === "lemmy-roots") return true;
    if (ref.kind === "reddit")
      return (
        ref.childIds.length > 0 && ref.childIds.every((id) => has(`t1_${id}`))
      );
    if (ref.kind === "hn") return ref.ids.every((id) => has(String(id)));
    return ref.missingCount > 0 && (came.get(c.id) ?? 0) >= ref.missingCount;
  };
  return answer
    .filter((c) => {
      const ref = shown.get(c.id)?.loadMore;
      return ref && !c.loadMore && kept(c, ref);
    })
    .map((c) => c.id);
}

/**
 * Depth-first flatten of the visible comments given a set of collapsed ids.
 * Subtree sizes are memoized in a single O(n) pass so toggling collapse is cheap
 * even on large threads. Comments whose subtree was truncated emit an extra
 * "load more" row (unless their id is in `loadedMore`, e.g. already expanded).
 * A comment with a continuation emits one more row after that, at its own
 * depth (unless `loadedMore` has its `loadMoreKey`). It shows while the
 * comment is collapsed too: it belongs to the level, not the subtree.
 * One in `repliesHidden` shows itself but nothing under it.
 */
export function flattenVisible(
  forest: CommentNode[],
  collapsed: Set<JanusId>,
  loadedMore?: Set<JanusId>,
  repliesHidden?: ReadonlySet<JanusId>,
): VisibleComment[] {
  const sizes = new Map<JanusId, number>();
  const measure = (node: CommentNode): number => {
    let n = 0;
    for (const child of node.replies) n += 1 + measure(child);
    sizes.set(node.comment.id, n);
    return n;
  };
  forest.forEach(measure);

  const out: VisibleComment[] = [];
  const walk = (node: CommentNode, depth: number) => {
    const isCollapsed = collapsed.has(node.comment.id);
    const hidesReplies = !isCollapsed && !!repliesHidden?.has(node.comment.id);
    out.push({
      comment: node.comment,
      depth,
      descendantCount: sizes.get(node.comment.id) ?? 0,
      hasChildren: node.replies.length > 0,
      collapsed: isCollapsed,
      ...(hidesReplies && { repliesHidden: true }),
    });
    if (!isCollapsed && !hidesReplies) {
      for (const child of node.replies) walk(child, depth + 1);
      const more = node.comment.loadMore;
      if (more && !loadedMore?.has(node.comment.id)) {
        out.push({
          comment: node.comment,
          depth: depth + 1,
          descendantCount: 0,
          hasChildren: false,
          collapsed: false,
          loadMore: more,
        });
      }
    }
    const rest = node.comment.continuation;
    if (
      rest &&
      !loadedMore?.has(
        loadMoreKey({ comment: node.comment, continuation: true }),
      )
    ) {
      out.push({
        comment: node.comment,
        depth,
        descendantCount: 0,
        hasChildren: false,
        collapsed: false,
        loadMore: rest,
        continuation: true,
      });
    }
  };
  forest.forEach((root) => walk(root, 0));
  return out;
}
