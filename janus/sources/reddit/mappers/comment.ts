import type { Comment, LoadMoreRef } from "../../../core/model";
import type { JanusId } from "../../../core/ids";
import { Vote } from "../../../core/vote";
import { bodyText } from "./bodyMedia";
import * as S from "./shared";

function distinguished(d: any): "moderator" | "admin" | null {
  if (d === "moderator") return "moderator";
  if (d === "admin") return "admin";
  return null;
}

interface MapExtra {
  parentId?: JanusId;
  depth: number;
  childCount: number;
  loadMore?: LoadMoreRef;
}

function mapComment(data: any, postId: JanusId, extra: MapExtra): Comment {
  return {
    id: S.rid("comment", data.name),
    dedupKey: S.rkey(data.name),
    source: "reddit",
    instance: S.REDDIT_INSTANCE,
    postId,
    parentId: extra.parentId,
    author: S.authorRef(
      data.author,
      S.flairOf({
        text: data.author_flair_text,
        richtext: data.author_flair_richtext,
        background: data.author_flair_background_color,
        color: data.author_flair_text_color,
      }),
    ),
    body: bodyText(data.body, data.body_html, data.media_metadata),
    createdAt: (data.created ?? 0) * 1000,
    editedAt: data.edited ? data.edited * 1000 : undefined,
    score: data.ups ?? 0,
    scoreHidden: !!data.score_hidden,
    userVote: S.voteFromLikes(data.likes),
    saved: !!data.saved,
    isOP: !!data.is_submitter,
    isStickied: !!data.stickied,
    distinguished: distinguished(data.distinguished),
    depth: extra.depth,
    childCount: extra.childCount,
    loadMore: extra.loadMore,
    permalinkRoute: {
      source: "reddit",
      instance: S.REDDIT_INSTANCE,
      kind: "post",
      params: { permalink: data.permalink ?? "" },
    },
    ext: { source: "reddit", distinguished: distinguished(data.distinguished) },
  };
}

function repliesChildren(data: any): any[] {
  // Reddit replies is either "" (none) or a Listing object.
  if (data.replies && typeof data.replies === "object") {
    return data.replies.data?.children ?? [];
  }
  return [];
}

type RedditMoreRef = Extract<LoadMoreRef, { kind: "reddit" }>;

function moreToRef(
  moreData: any,
  depth: number,
  sort: string | undefined,
): RedditMoreRef {
  const parent = moreData.parent_id;
  const childIds: string[] = moreData.children ?? [];
  return {
    kind: "reddit",
    childIds,
    // Counted here, not `moreData.depth`: that one starts at 0 wherever the
    // request did, so in a load-more it isn't the thread's.
    depth,
    ...(moreData.count > childIds.length && { missingCount: moreData.count }),
    ...(sort && { sort }),
    // The comment (t1_) or post (t3_) the replies hang under, so the app API
    // route can load them by a cursor built from it (gql/reads/comments.ts).
    ...(typeof parent === "string" && parent && { parentId: parent }),
  };
}

/**
 * Flatten Reddit's nested comment listing into a FLAT Comment[] with parentId
 * and depth set, so the source-agnostic core CommentTree builder can re-nest it
 * the same way it nests Lemmy comments. Per-comment `loadMore` comes from a
 * `more` node inside that comment's replies; the top-level `more` (more root
 * comments) is returned separately for the adapter to hang on the last root.
 *
 * `at` places comments that are part of a thread: `rootChildren` start at
 * `depth` and hang under the comment their own `parent_id` names (a post
 * means none), and each stub keeps the thread's `sort`. Without it they are
 * mapped as they stand, with no parent.
 */
export function flattenRedditComments(
  rootChildren: any[],
  postId: JanusId,
  at?: { depth?: number; sort?: string },
): { comments: Comment[]; topLevelMore?: RedditMoreRef } {
  const out: Comment[] = [];

  const walk = (
    children: any[],
    parentId: JanusId | undefined,
    depth: number,
  ) => {
    for (const child of children) {
      if (child.kind !== "t1") continue;
      const data = child.data;
      const replies = repliesChildren(data);
      const moreNode = replies.find((c) => c.kind === "more");
      const t1Replies = replies.filter((c) => c.kind === "t1");
      const childCount =
        t1Replies.length +
        (moreNode
          ? (moreNode.data.count ?? moreNode.data.children?.length ?? 0)
          : 0);
      const comment = mapComment(data, postId, {
        parentId,
        depth,
        childCount,
        loadMore: moreNode
          ? moreToRef(moreNode.data, depth + 1, at?.sort)
          : undefined,
      });
      out.push(comment);
      walk(t1Replies, comment.id, depth + 1);
    }
  };

  const base = at?.depth ?? 0;
  for (const child of rootChildren) {
    const parent = at && child.data?.parent_id;
    walk(
      [child],
      typeof parent === "string" && parent.startsWith("t1_")
        ? S.rid("comment", parent)
        : undefined,
      base,
    );
  }

  const rootMore = rootChildren.find((c) => c.kind === "more");
  return {
    comments: out,
    topLevelMore: rootMore
      ? moreToRef(rootMore.data, base, at?.sort)
      : undefined,
  };
}

/**
 * The comment `/api/comment` just created, from the `things[0].data` it
 * answers with. Over oauth that's the JSON comment. www (cookie + modhash)
 * answers with its "api-html" render instead: `id` is the fullname,
 * `contentText` the markdown, `contentHTML` the HTML, and there's no
 * `name`, author, score or date. Mapped as a listing comment it had no
 * author, and drawing it crashed the app.
 *
 * What Reddit leaves out comes from what was sent: the signed-in author, the
 * markdown, just now, upvoted. `parentId` always comes from the request: a
 * lone thing has no tree around it.
 */
export function mapPostedComment(
  data: any,
  sent: {
    postId: JanusId;
    /** The comment replied to; undefined for a top-level comment. */
    parentId?: JanusId;
    markdown: string;
    /** The signed-in account's username. */
    author: string;
    now: number;
  },
): Comment {
  if (typeof data?.name === "string" && typeof data?.author === "string") {
    const [full] = flattenRedditComments(
      [{ kind: "t1", data }],
      sent.postId,
    ).comments;
    if (full) return { ...full, parentId: sent.parentId };
  }
  const named = [data?.name, data?.id].find(
    (v): v is string => typeof v === "string" && v.startsWith("t1_"),
  );
  // Reddit's ids have no underscore after the prefix, so a made-up one can't
  // collide with a real comment.
  const fullname = named ?? `t1_local_${sent.now.toString(36)}`;
  const text =
    typeof data?.contentText === "string" && data.contentText
      ? data.contentText
      : sent.markdown;
  const html =
    typeof data?.contentHTML === "string" ? data.contentHTML : undefined;
  return {
    id: S.rid("comment", fullname),
    dedupKey: S.rkey(fullname),
    source: "reddit",
    instance: S.REDDIT_INSTANCE,
    postId: sent.postId,
    parentId: sent.parentId,
    author: S.authorRef(sent.author),
    body: bodyText(text, html),
    createdAt: sent.now,
    score: 1,
    scoreHidden: false,
    userVote: Vote.Up,
    saved: false,
    isOP: false,
    isStickied: false,
    distinguished: null,
    depth: 0,
    childCount: 0,
    permalinkRoute: S.postRoute(""),
    ext: { source: "reddit", distinguished: null },
  };
}
