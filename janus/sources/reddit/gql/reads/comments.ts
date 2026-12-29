import type { JanusId } from "../../../../core/ids";
import { parseId } from "../../../../core/ids";
import { NotFoundError } from "../../../../core/errors";
import { hangContinuation } from "../../../../core/comment-tree";
import type { Comment } from "../../../../core/model";
import type { Page } from "../../../../core/pagination";
import { rid, rkey } from "../../mappers/shared";
import { isFinal } from "../../routeMarks";
import type { GqlCtx } from "../context";
import { GqlSchemaError } from "../errors";
import {
  mapGqlComments,
  mapGqlStandaloneComment,
  type GqlCommentTree,
  type GqlLoadMoreRef,
} from "../mappers/comment";
import { asFullname } from "../mappers/shared";
import {
  COMMENT_FRAGMENT_VARIABLES,
  COMMENT_SORT,
  POST_COMMENTS_VARIABLES,
} from "../vars";

/**
 * Threads and comments through Reddit's app GraphQL (after Hydra's
 * api/gql/PostDetail.ts). PostComments serves a thread's first page and
 * every "load more": the same op, with `after` set to a stub's cursor.
 *
 * Asked plainly, PostComments sends 10 roots with every reply behind a
 * stub. Asked with a crafted "exclude no roots" cursor, it sends up to 200
 * comments with their replies inline, the way the JSON thread reads. That
 * cursor is undocumented, so when Reddit refuses it the thread is read the
 * plain way plus one page of further roots, and telemetry hears about it.
 */

/** The thread's first page as a "load more" page: up to 200 comments, replies inline. */
export const CRAFTED_FIRST_PAGE = "commenttree:00000000,::0:exr:";

/** PostComments' page size cap; it ignores anything larger. */
const MAX_COMMENTS = 200;
/** LiveCommentsByIds ids per request, the inbox page Hydra sends in one. */
const IDS_PER_REQUEST = 50;

const COMMENT_FULLNAME = /^t1_[a-z0-9]+$/i;

/**
 * A cursor for every reply of a comment. Reddit doesn't check the 8-hex
 * prefix, so one can be built from the parent alone when a stored cursor
 * stops working. A post's replies are its roots: the crafted first page.
 */
export function craftedChildrenCursor(parentFullname: string): string {
  return parentFullname.startsWith("t3_")
    ? CRAFTED_FIRST_PAGE
    : `commenttree:00000000,::1:d1:${parentFullname}`;
}

/**
 * A cursor for a thread's roots other than `shown` (ids without `t1_`).
 * Reddit's own "more comments" stub lists the roots before it this way.
 */
export function craftedRootsCursor(shown: readonly string[]): string {
  return `${CRAFTED_FIRST_PAGE}${shown.join(",")}`;
}

/**
 * PostComments' variables: Hydra's whole set (Reddit rejects a request
 * missing one), the post, and the sort as Reddit's enum. `sort` is a Janus
 * sort id or an enum a ref carries; with none, or one Reddit has no enum
 * for, Reddit applies the post's suggested sort. `count` defaults to the
 * cap.
 */
export function postCommentsVariables(
  postFullname: string,
  o: { sort?: string; after?: string; count?: number },
): Record<string, unknown> {
  const sortType = o.sort ? COMMENT_SORT[o.sort.toLowerCase()] : undefined;
  return {
    ...POST_COMMENTS_VARIABLES,
    id: postFullname,
    ...(o.count !== undefined && {
      count: Math.max(1, Math.min(MAX_COMMENTS, Math.floor(o.count))),
    }),
    ...(sortType && { sortType }),
    ...(o.after && { after: o.after }),
  };
}

type ForestData = {
  postInfoById: {
    commentCount?: number | null;
    commentForest?: {
      appliedSort?: string | null;
      trees?: GqlCommentTree[] | null;
    } | null;
  } | null;
};

interface Forest {
  /** Null when Reddit sent the post but no forest. */
  trees: GqlCommentTree[] | null;
  appliedSort?: string;
  commentCount: number;
}

async function readForest(
  ctx: GqlCtx,
  vars: Record<string, unknown>,
): Promise<Forest> {
  const { data } = await ctx.run<ForestData>("PostComments", vars);
  // A null post is classify's NotFoundError (onNullRoot "not_found").
  const info = data.postInfoById;
  const forest = info?.commentForest;
  return {
    trees: Array.isArray(forest?.trees) ? forest.trees : null,
    appliedSort: forest?.appliedSort ?? undefined,
    commentCount: Number(info?.commentCount) || 0,
  };
}

/**
 * Whether Reddit may have refused the cursor itself: a variable or schema
 * error, or an input it rejected while running ("Reddit rejected …", a
 * final answer that would otherwise end the read). A missing post, a
 * retired hash, a block or a backend failure would fail any cursor alike.
 */
function cursorRefused(e: unknown): boolean {
  return (
    e instanceof GqlSchemaError || (e instanceof NotFoundError && isFinal(e))
  );
}

/** A thread that isn't there, in the words getPost uses. */
function postGone(e: unknown): unknown {
  return e instanceof NotFoundError && !isFinal(e)
    ? new NotFoundError("Post not found.")
    : e;
}

const isAbort = (e: unknown, ctx: GqlCtx) =>
  (e as Error)?.name === "AbortError" || !!ctx.signal?.aborted;

/**
 * The rest of a response's own level (further roots, or further replies to
 * the comment a stub was under) is the continuation of the last comment at
 * that level, whatever stub of its own that comment has.
 */
function hangRest(comments: Comment[], rest: GqlLoadMoreRef | undefined) {
  if (rest)
    hangContinuation(comments, rest, {
      parentId: rest.parentId ? rid("comment", rest.parentId) : undefined,
    });
}

const postFullnameOf = (postId: JanusId) =>
  asFullname("t3_", parseId(postId).nativeId);

/**
 * A thread's first page. There's no pager: the further roots are the last
 * root's continuation, a `reddit-gql` stub, and each ref carries the sort
 * Reddit applied, so loading more keeps the order.
 */
export async function gqlComments(
  ctx: GqlCtx,
  postId: JanusId,
  opts: { sort?: string; limit?: number } = {},
): Promise<Page<Comment>> {
  const post = postFullnameOf(postId);
  const postPermalink = ctx.postMeta(postId)?.permalink;
  const count = Math.min(opts.limit ?? MAX_COMMENTS, MAX_COMMENTS);
  const read = (after?: string, sort = opts.sort) =>
    readForest(ctx, postCommentsVariables(post, { sort, after, count })).catch(
      (e) => {
        throw postGone(e);
      },
    );
  const map = (forest: Forest, sort = forest.appliedSort) =>
    mapGqlComments(forest.trees ?? [], { postId, postPermalink, sort });

  const crafted = await read(CRAFTED_FIRST_PAGE).catch((e) => {
    if (cursorRefused(e)) return undefined;
    throw e;
  });
  // An empty forest on a thread with comments is the cursor ignored, not
  // an empty thread.
  if (
    crafted?.trees &&
    (crafted.trees.length > 0 || crafted.commentCount === 0)
  ) {
    const { comments, rest } = map(crafted);
    hangRest(comments, rest);
    return { items: comments };
  }

  ctx.event({
    kind: "op",
    op: "PostComments",
    outcome: "schema_error",
    code: "PostComments:crafted",
  });
  const plain = map(await read());
  const comments = plain.comments;
  let rest = plain.rest;
  // The plain page holds 10 roots: follow its "more comments" once, for
  // about as many as the crafted page would have had, in the sort Reddit
  // applied. A failed follow keeps what's loaded.
  if (rest) {
    try {
      const next = map(await read(rest.cursor, rest.sort), rest.sort);
      const seen = new Set(comments.map((c) => c.id));
      comments.push(...next.comments.filter((c) => !seen.has(c.id)));
      rest = next.rest;
    } catch (e) {
      if (isAbort(e, ctx)) throw e;
    }
  }
  hangRest(comments, rest);
  return { items: comments };
}

/**
 * The comments behind one stub, flat, starting at `ref.depth`. If Reddit
 * says the stub's level goes on, that stub is the last one's continuation.
 *
 * A stored cursor Reddit refuses (or answers with nothing while the stub
 * promised replies) is rebuilt once from the parent: every reply of it,
 * the ones already shown included, which the thread view drops as
 * duplicates.
 */
export async function gqlMoreComments(
  ctx: GqlCtx,
  postId: JanusId,
  ref: GqlLoadMoreRef,
): Promise<Comment[]> {
  const post = postFullnameOf(postId);
  // Only a real fullname goes into a cursor, never the thread mapper's
  // synthetic t1_deleted_<i>.
  const from =
    ref.parentId && /^t[13]_[a-z0-9]+$/i.test(ref.parentId)
      ? ref.parentId
      : undefined;
  // A post as the parent (a JSON thread's further roots) means roots.
  const parent = from?.startsWith("t1_") ? from : undefined;
  const rebuilt = from && craftedChildrenCursor(from);
  const retry = rebuilt !== ref.cursor ? rebuilt : undefined;
  const read = (after: string) =>
    readForest(
      ctx,
      postCommentsVariables(post, { sort: ref.sort, after }),
    ).catch((e) => {
      throw postGone(e);
    });

  let forest = await read(ref.cursor).catch((e) => {
    if (retry && cursorRefused(e)) return undefined;
    throw e;
  });
  if (retry && (!forest || (!forest.trees?.length && ref.missingCount > 0))) {
    ctx.event({
      kind: "op",
      op: "PostComments",
      outcome: "schema_error",
      code: "PostComments:cursor",
    });
    forest = await read(retry);
  }

  const { comments, rest } = mapGqlComments(forest?.trees ?? [], {
    postId,
    postPermalink: ctx.postMeta(postId)?.permalink,
    baseDepth: ref.depth,
    baseParentId: parent,
    sort: ref.sort ?? forest?.appliedSort,
  });
  hangRest(comments, rest);
  return comments;
}

/**
 * One comment with up to `parents` of the comments above it, topmost first,
 * and its replies, as the app opens a link to a comment (after Hydra's
 * api/gql/PostDetail.ts). What else each of them has is a stub on it.
 */
export async function gqlConversation(
  ctx: GqlCtx,
  postId: JanusId,
  commentFullname: string,
  opts: { sort?: string; parents: number },
): Promise<Comment[]> {
  const gone = () => new NotFoundError("Comment not found.");
  if (!COMMENT_FULLNAME.test(commentFullname)) throw gone();
  const forest = await readForest(ctx, {
    ...postCommentsVariables(postFullnameOf(postId), { sort: opts.sort }),
    focusedCommentContext: {
      commentId: commentFullname,
      isFocusedThreadOnly: true,
      minDeepCommentParents: opts.parents,
    },
    numParents: opts.parents,
  }).catch((e) => {
    throw postGone(e);
  });
  const { comments } = mapGqlComments(forest.trees ?? [], {
    postId,
    postPermalink: ctx.postMeta(postId)?.permalink,
    sort: forest.appliedSort,
  });
  if (!comments.some((c) => c.dedupKey === rkey(commentFullname))) throw gone();
  return comments;
}

/**
 * Comments by fullname, in the order asked, null where Reddit has none to
 * show: no such comment, or a deleted one, which comes back without the
 * permalink that says which post it was on. Ids that aren't real comment
 * fullnames (the thread mapper's t1_deleted_<i>) are never sent.
 */
export async function gqlCommentsByIds(
  ctx: GqlCtx,
  fullnames: string[],
): Promise<(Comment | null)[]> {
  const ids = [...new Set(fullnames.filter((f) => COMMENT_FULLNAME.test(f)))];
  const nodes = new Map<string, any>();
  for (let i = 0; i < ids.length; i += IDS_PER_REQUEST) {
    const { data } = await ctx.run<{ commentsByIds?: any[] | null }>(
      "LiveCommentsByIds",
      { ...COMMENT_FRAGMENT_VARIABLES, ids: ids.slice(i, i + IDS_PER_REQUEST) },
    );
    // Slots come back in the order asked; matching by id doesn't rely on it.
    for (const node of data.commentsByIds ?? [])
      if (typeof node?.id === "string") nodes.set(node.id, node);
  }
  return fullnames.map((f) => mapGqlStandaloneComment(nodes.get(f)) ?? null);
}
