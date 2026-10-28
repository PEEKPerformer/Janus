import type { JanusId } from "../../../../core/ids";
import type { Comment, LoadMoreRef } from "../../../../core/model";
import * as S from "../../mappers/shared";
import {
  gqlCount,
  gqlDistinguished,
  gqlVote,
  parseGqlTimeMs,
  postIdFromPermalink,
  subFromPermalink,
} from "./shared";

/**
 * Comments from Reddit's app GraphQL (PostComments' commentForest and
 * LiveCommentsByIds) in the shape the JSON mapper (../../mappers/comment.ts)
 * gives them, after Hydra's api/gql/PostDetail.ts.
 *
 * PostComments sends a thread flat and depth-first, the order
 * flattenRedditComments emits: each entry is a comment or a "more" stub,
 * with its depth relative to the request and the parent's absolute
 * fullname. So mapping is one walk, and core/comment-tree's
 * buildCommentTree nests the result unchanged.
 */

export type GqlLoadMoreRef = Extract<LoadMoreRef, { kind: "reddit-gql" }>;

/** One entry of `commentForest.trees`. */
export interface GqlCommentTree {
  /** Relative to the request: 0 for its shallowest level, below 0 for a focused comment's parents. */
  depth: number;
  /** The parent comment's fullname; null for a root. */
  parentId: string | null;
  /** Every descendant, inline or behind a stub. */
  childCount: number;
  /** A Comment or DeletedComment, or null on a stub. */
  node: any | null;
  more: { count: number; cursor: string; isTooDeepForCount: boolean } | null;
}

export interface GqlCommentsContext {
  postId: JanusId;
  /** The post's permalink, for comments that come without one (deleted). */
  postPermalink?: string;
  /** Janus depth of the response's shallowest level: 0 for a thread, ref.depth for a load-more. */
  baseDepth?: number;
  /** The sort the response was made under (`appliedSort`), stamped into every ref. */
  sort?: string;
  /** Fullname the shallowest level hangs under (a load-more's parent); undefined for roots. */
  baseParentId?: string;
}

/**
 * Comment media (`![img](<id>)`, `![gif](giphy|<id>)`) with the URLs
 * Reddit sends alongside in `richtextMedia`. The JSON route leaves the bare
 * ids, so its image chip has nothing to open. Ids with no asset stay as
 * they are; a giphy id without one links to Giphy (Hydra's RichText.ts
 * does the same).
 */
export function resolveCommentMedia(
  markdown: string,
  media?: any[] | null,
): string {
  if (!markdown.includes("![")) return markdown;
  const urls = new Map<string, string>();
  for (const m of media ?? [])
    if (typeof m?.id === "string" && typeof m.url === "string" && m.url)
      urls.set(m.id, m.url);
  return markdown.replace(
    /!\[(img|gif)\]\(([^()\s]+)((?:\s+"[^"]*")?)\)/g,
    (whole, kind: string, ref: string, caption: string) => {
      const giphy = /^giphy\|([^|]+)/.exec(ref);
      const url =
        urls.get(ref) ??
        (giphy
          ? (urls.get(`giphy|${giphy[1]}`) ??
            `https://giphy.com/gifs/${giphy[1]}`)
          : undefined);
      if (!url) return whole;
      // A bracket or space would end the markdown link early.
      const safe = url.replace(/[()\s]/g, (c) => encodeURIComponent(c));
      return `![${kind}](${safe}${caption})`;
    },
  );
}

/**
 * A gone comment's body, in the words removalReasonOf (reddit-adapter.ts)
 * and the UI key on: "[deleted]" when its author deleted it, "[removed]"
 * when a moderator or Reddit took it down.
 */
function goneText(node: any): "[deleted]" | "[removed]" {
  const by = node.removedByCategory;
  return !by || by === "DELETED" ? "[deleted]" : "[removed]";
}

/**
 * A comment that comes without a permalink (a DeletedComment) gets one
 * under its post's, as Hydra builds it. A post permalink with no slug
 * would read the comment's id as one, hence the `_`.
 */
function permalinkUnder(postPermalink: string, fullname: string): string {
  let path = postPermalink
    .replace(/^https?:\/\/[^/]+/, "")
    .replace(/[?#].*$/, "");
  if (!path.endsWith("/")) path += "/";
  path = path.replace(/\/comments\/([a-z0-9]+)\/$/i, "/comments/$1/_/");
  return /^t1_[a-z0-9]+$/i.test(fullname)
    ? `${path}${fullname.slice(3)}/`
    : path;
}

interface Place {
  postId: JanusId;
  parentId?: string;
  depth: number;
  postPermalink?: string;
}

/** One Comment or DeletedComment node, with no replies counted yet. */
function toComment(node: any, fullname: string, at: Place): Comment {
  const gone =
    node.__typename !== "Comment" || !!node.isRemoved || !node.content;
  let body: Comment["body"];
  if (gone) {
    const text = goneText(node);
    body = { markdown: text, text };
  } else {
    const markdown: string = node.content.markdown ?? "";
    body = markdown
      ? {
          markdown,
          text: resolveCommentMedia(markdown, node.content.richtextMedia),
        }
      : {};
  }
  const permalink: string =
    typeof node.permalink === "string"
      ? node.permalink
      : at.postPermalink
        ? permalinkUnder(at.postPermalink, fullname)
        : "";
  const distinguished = gqlDistinguished(node.distinguishedAs);
  return {
    id: S.rid("comment", fullname),
    dedupKey: S.rkey(fullname),
    source: "reddit",
    instance: S.REDDIT_INSTANCE,
    postId: at.postId,
    parentId: at.parentId ? S.rid("comment", at.parentId) : undefined,
    // The JSON API names the author "[deleted]" on removed comments too.
    author: S.authorRef(
      gone ? "[deleted]" : (node.authorInfo?.name ?? "[deleted]"),
    ),
    body,
    createdAt: parseGqlTimeMs(node.createdAt) ?? 0,
    editedAt: parseGqlTimeMs(node.editedAt),
    score: gqlCount(node.score),
    scoreHidden: !!node.isScoreHidden,
    userVote: gqlVote(node.voteState),
    saved: !!node.isSaved,
    isOP: !!node.isOP,
    isStickied: !!node.isStickied,
    distinguished,
    depth: at.depth,
    childCount: 0,
    permalinkRoute: S.postRoute(permalink),
    // Author flair stays unset, as on the JSON route.
    ext: { source: "reddit", distinguished },
  };
}

/**
 * A DeletedComment in PostComments has no id, but the entries under it
 * name it as their parent. Reddit only keeps a deleted comment that has
 * replies, so one nearly always follows (after Hydra's
 * getDeletedCommentId).
 */
function deletedCommentId(
  trees: GqlCommentTree[],
  i: number,
): string | undefined {
  const depth = trees[i].depth;
  for (let j = i + 1; j < trees.length && trees[j].depth > depth; j++) {
    const parent = trees[j].parentId;
    if (trees[j].depth === depth + 1 && parent) return parent;
  }
  return undefined;
}

const isEntry = (t: unknown): t is GqlCommentTree =>
  !!t && typeof t === "object" && Number.isFinite((t as any).depth);

/**
 * A PostComments forest as flat comments, each with `parentId` and `depth`
 * set the way flattenRedditComments sets them, and each stub as the
 * `reddit-gql` loadMore of the comment it belongs to.
 *
 * A stub whose parent isn't in the response is either `rest`, the
 * continuation of the response's own level (more roots, or more replies
 * to `baseParentId`), or one of `orphans` (a focused comment's siblings
 * when its parents weren't asked for). Never throws: it maps what it can.
 */
export function mapGqlComments(
  trees: GqlCommentTree[],
  ctx: GqlCommentsContext,
): { comments: Comment[]; rest?: GqlLoadMoreRef; orphans: GqlLoadMoreRef[] } {
  const entries = (Array.isArray(trees) ? trees : []).filter(isEntry);
  const comments: Comment[] = [];
  const orphans: GqlLoadMoreRef[] = [];
  let rest: GqlLoadMoreRef | undefined;
  if (!entries.length) return { comments, orphans };

  const base = ctx.baseDepth ?? 0;
  // Depths are relative, and negative for a focused comment's parents.
  const min = Math.min(...entries.map((t) => t.depth));
  const byFullname = new Map<string, Comment>();
  // The latest comment at each level, for an entry that names no parent.
  const latest: string[] = [];

  entries.forEach((t, i) => {
    const level = t.depth - min;
    const parent = t.parentId ?? (level > 0 ? latest[level - 1] : undefined);
    const owner = parent ? byFullname.get(parent) : undefined;
    if (t.node) {
      // A deleted comment whose replies didn't come gets a made-up id:
      // unique within the response, and never sent anywhere.
      const fullname: string =
        t.node.id ?? deletedCommentId(entries, i) ?? `t1_deleted_${i}`;
      const comment = toComment(t.node, fullname, {
        postId: ctx.postId,
        parentId: parent,
        depth: base + level,
        postPermalink: ctx.postPermalink,
      });
      comments.push(comment);
      byFullname.set(fullname, comment);
      latest[level] = fullname;
      latest.length = level + 1;
      // childCount the way the JSON mapper counts it: direct replies here,
      // plus what the stub under the comment says is missing.
      if (owner) owner.childCount += 1;
      return;
    }
    if (!t.more) return;
    const missingCount = gqlCount(t.more.count);
    if (owner) owner.childCount += missingCount;
    if (typeof t.more.cursor !== "string" || !t.more.cursor) return;
    const ref: GqlLoadMoreRef = {
      kind: "reddit-gql",
      cursor: t.more.cursor,
      missingCount,
      depth: base + level,
      ...(t.parentId && { parentId: t.parentId }),
      ...(ctx.sort && { sort: ctx.sort }),
      ...(t.parentId == null && { topLevel: true }),
      ...(t.more.isTooDeepForCount && { tooDeep: true }),
    };
    if (owner) {
      // One stub per comment in practice. Were there two, only the first
      // could be loaded, so it carries both counts (as on the page route).
      owner.loadMore =
        owner.loadMore?.kind === "reddit-gql"
          ? {
              ...owner.loadMore,
              missingCount: owner.loadMore.missingCount + missingCount,
            }
          : ref;
    } else if (
      level === 0 &&
      (t.parentId ?? undefined) === ctx.baseParentId &&
      !rest
    ) {
      rest = ref;
    } else {
      orphans.push(ref);
    }
  });
  return { comments, rest, orphans };
}

/**
 * A comment shown out of its thread (a profile, the inbox, a re-read after
 * an edit), from LiveCommentsByIds. The post and community come from its
 * permalink: `/r/<sub>/comments/<post>/…`, or `/user/<name>/comments/…`
 * for a profile post, whose community JSON calls `u_<name>`. Undefined for
 * a null slot, or when there's no post to place it in (a DeletedComment
 * has an id here but no permalink).
 */
export function mapGqlStandaloneComment(
  node: any,
  opts: { postId?: JanusId; postTitle?: string; parentId?: JanusId } = {},
): Comment | undefined {
  if (
    !node ||
    (node.__typename !== "Comment" && node.__typename !== "DeletedComment") ||
    typeof node.id !== "string"
  )
    return undefined;
  const permalink =
    typeof node.permalink === "string" ? node.permalink : undefined;
  const postFullname = postIdFromPermalink(permalink);
  const postId =
    opts.postId ?? (postFullname ? S.rid("post", postFullname) : undefined);
  if (!postId) return undefined;
  const comment = toComment(node, node.id, { postId, depth: 0 });
  // Thread comments name their parent by fullname; here it's a Janus id.
  comment.parentId = opts.parentId;
  const sub = subFromPermalink(permalink);
  if (sub)
    comment.context = {
      community: S.communityRef(sub),
      postTitle: opts.postTitle || undefined,
    };
  return comment;
}
