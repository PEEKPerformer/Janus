import type {
  Comment,
  Notification,
  NotificationKind,
} from "../../../../core/model";
import * as S from "../../mappers/shared";
import { asFullname, parseGqlTimeMs } from "./shared";

/**
 * The inbox from Reddit's app GraphQL (GetInboxNotificationFeedV2) in the
 * shape the JSON inbox gives it (../../mappers/notification.ts), after
 * Hydra's api/gql/Inbox.ts.
 *
 * Reddit's inbox is a notification feed now, and most of it is Reddit's own
 * suggestions (trending posts, "because you joined r/…"), which the JSON
 * inbox never had. Only replies and username mentions are kept. A reply
 * that also mentions the account arrives twice, once as each, so rows are
 * grouped by the comment they're about: one row, with every notification
 * id behind it, so marking the row read marks both.
 */

export type InboxFilter = "all" | "replies" | "mentions";

/** One inbox row before its comment is read: every notification about one comment. */
export interface InboxGroup {
  /** In feed order. Each is marked read on its own. */
  notificationIds: string[];
  /** The comment the notifications are about (`t1_…`). */
  commentId: string;
  /** Its post (`t3_…`), when the notification or its link says. */
  postId?: string;
  postTitle?: string;
  kind: NotificationKind;
  /** Read only when every notification in the group is. */
  read: boolean;
  /** When the first notification was sent (epoch ms). */
  sentAt?: number;
  /** The notification's own copy of the text, for when the comment can't be read. */
  body?: string;
  /** Its title line ("u/alice replied to your comment in r/pics"). */
  title?: string;
  /** Reddit's link to the comment. */
  deeplinkUrl?: string;
}

/** What the session knows was read that Reddit may not show yet (reads lag writes). */
export interface InboxReadState {
  ids: ReadonlySet<string>;
  /** When "mark all read" last ran (epoch ms). */
  allReadAt?: number;
}

const MENTION = "USERNAME_MENTION";
const REPLY_SET = new Set(["POST_REPLY", "COMMENT_REPLY", MENTION]);

/**
 * Notification ids are uuids. Anything else could carry the `,` the row id
 * joins them with, or look like a JSON inbox fullname (`t1_…`), which
 * markRead sends to the JSON route instead.
 */
const NOTIFICATION_ID = /^[A-Za-z0-9-]+$/;

/** The JSON inbox's subjects, for a row whose post title is unknown. */
const SUBJECT: Partial<Record<NotificationKind, string>> = {
  commentReply: "comment reply",
  postReply: "post reply",
  mention: "username mention",
};

const messageTypeOf = (node: any): string =>
  typeof node?.context?.messageType === "string"
    ? node.context.messageType
    : "";

const text = (v: unknown): string | undefined =>
  typeof v === "string" && v ? v : undefined;

/**
 * The comment a reply or mention is about. A mention has no `comment`, but
 * its link ends in the comment: `…/comments/<post>/<slug>/<comment>/`.
 */
function commentIdOf(node: any): string | undefined {
  const id = text(node.comment?.id);
  if (id) return asFullname("t1_", id);
  const m = /\/comments\/[^/]+\/[^/]+\/([a-z0-9]+)\/?(?:[?#].*)?$/i.exec(
    String(node.deeplinkUrl ?? ""),
  );
  return m ? `t1_${m[1]}` : undefined;
}

function postIdOf(node: any): string | undefined {
  const id = text(node.context?.post?.id);
  if (id) return asFullname("t3_", id);
  const m = /\/comments\/([a-z0-9]+)\//i.exec(String(node.deeplinkUrl ?? ""));
  return m ? `t3_${m[1]}` : undefined;
}

function isRead(node: any, read: InboxReadState): boolean {
  if (node.readAt || read.ids.has(node.id)) return true;
  const sent = parseGqlTimeMs(node.sentAt);
  return (
    read.allReadAt !== undefined && sent !== undefined && sent <= read.allReadAt
  );
}

/**
 * A reply, a follow-up reply or a mention: anything else (suggestions,
 * announcements, chat and private message notices, awards) isn't an inbox
 * row on any other route.
 */
function inReplySet(node: any, type: string): boolean {
  return REPLY_SET.has(type) || (!!node.comment && type.includes("REPLY"));
}

function keeps(types: string[], filter: InboxFilter): boolean {
  if (filter === "mentions") return types.includes(MENTION);
  if (filter === "replies") return types.some((t) => t !== MENTION);
  return true;
}

/**
 * A row both a reply and a mention is a reply, except among mentions. A
 * post reply says so (the UI shows it differently); every other reply,
 * follow-ups included, is a comment reply.
 */
function kindOf(types: string[], filter: InboxFilter): NotificationKind {
  if (filter === "mentions") return "mention";
  if (types.includes("POST_REPLY")) return "postReply";
  if (types.some((t) => t !== MENTION)) return "commentReply";
  return "mention";
}

/**
 * One page of the notification feed as inbox rows, in feed order: replies
 * and mentions grouped by their comment, then filtered. A group is kept
 * when any of its notifications matches the filter, so a reply that also
 * mentions the account is a row among replies and among mentions alike,
 * and either row marks both notifications read.
 */
export function groupInboxNodes(
  nodes: any[],
  read: InboxReadState,
  filter: InboxFilter,
): InboxGroup[] {
  const groups = new Map<string, InboxGroup & { types: string[] }>();
  for (const node of nodes ?? []) {
    if (typeof node?.id !== "string" || !NOTIFICATION_ID.test(node.id))
      continue;
    const type = messageTypeOf(node);
    if (!inReplySet(node, type)) continue;
    const commentId = commentIdOf(node);
    if (!commentId) continue;
    const group = groups.get(commentId);
    if (group) {
      if (group.notificationIds.includes(node.id)) continue;
      group.notificationIds.push(node.id);
      group.types.push(type);
      group.read = group.read && isRead(node, read);
      group.postId ??= postIdOf(node);
      group.postTitle ??= text(node.context?.post?.title);
      group.sentAt ??= parseGqlTimeMs(node.sentAt);
      group.body ??= text(node.body);
      group.title ??= text(node.title);
      group.deeplinkUrl ??= text(node.deeplinkUrl);
    } else {
      groups.set(commentId, {
        notificationIds: [node.id],
        commentId,
        postId: postIdOf(node),
        postTitle: text(node.context?.post?.title),
        kind: "commentReply",
        read: isRead(node, read),
        sentAt: parseGqlTimeMs(node.sentAt),
        body: text(node.body),
        title: text(node.title),
        deeplinkUrl: text(node.deeplinkUrl),
        types: [type],
      });
    }
  }
  return [...groups.values()]
    .filter((g) => keeps(g.types, filter))
    .map(({ types, ...g }) => ({ ...g, kind: kindOf(types, filter) }));
}

/** Who a title line names ("u/alice replied to …"), as the page route reads it. */
function authorFromTitle(title?: string) {
  const who = title && /\bu\/([A-Za-z0-9_-]+)/.exec(title)?.[1];
  return who ? S.authorRef(who) : undefined;
}

/**
 * The thread at the comment, as the JSON inbox's `context` reads:
 * `/r/<sub>/comments/<post>/<slug>/<comment>/?context=3`. From the
 * comment's permalink, else from the notification's own link.
 */
function contextPath(
  comment: Comment | null,
  deeplinkUrl?: string,
): string | undefined {
  const permalink = comment?.permalinkRoute.params.permalink;
  if (permalink && /\/comments\//.test(permalink))
    return permalink.includes("?") ? permalink : `${permalink}?context=3`;
  if (!deeplinkUrl) return undefined;
  try {
    const u = new URL(deeplinkUrl, "https://www.reddit.com");
    return /\/comments\//.test(u.pathname)
      ? `${u.pathname}${u.search || "?context=3"}`
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * An inbox row. `comment` is the reply itself (LiveCommentsByIds), null when
 * Reddit couldn't return it (deleted): the row then shows the
 * notification's own copy of the text, and the author its title line
 * names.
 *
 * The id joins the group's notification ids, so markRead can mark each; a
 * row with one id is the id the notifications page route gives it. The
 * dedupKey is the comment's fullname, the key the JSON inbox gives the same
 * reply. The subject is the post's title, as on Lemmy, or the JSON inbox's
 * "comment reply" when the title is unknown.
 */
export function mapGqlNotification(
  g: InboxGroup,
  comment: Comment | null,
  postTitle?: string,
): Notification {
  const context = contextPath(comment, g.deeplinkUrl);
  return {
    id: S.rid("message", g.notificationIds.join(",")),
    dedupKey: S.rkey(g.commentId),
    source: S.REDDIT_SOURCE,
    instance: S.REDDIT_INSTANCE,
    kind: g.kind,
    read: g.read,
    createdAt: g.sentAt ?? comment?.createdAt ?? 0,
    author: comment?.author ?? authorFromTitle(g.title),
    subject: g.postTitle ?? postTitle ?? SUBJECT[g.kind],
    body: comment?.body.text ? comment.body : S.richText(g.body),
    contextRoute: context ? S.postRoute(context) : undefined,
    // Reddit marks a notification read, never unread.
    ext: { source: "reddit", markUnread: false },
  };
}
