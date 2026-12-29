/**
 * Maps a Reddit inbox Thing (t1 comment reply / mention, or t4 private message)
 * into the unified Notification model. Pure + testable.
 */
import type { Notification, NotificationKind } from "../../../core/model";
import { bodyText } from "./bodyMedia";
import { rid, rkey, REDDIT_SOURCE, REDDIT_INSTANCE } from "./shared";

function inboxKind(child: any): NotificationKind {
  if (child.kind === "t4") return "privateMessage";
  if (child.data?.type === "post_reply") return "postReply";
  const subject = String(child.data?.subject ?? "").toLowerCase();
  if (subject.includes("mention")) return "mention";
  return "commentReply";
}

export function mapRedditNotification(child: any): Notification {
  const d = child?.data ?? {};
  const author: string = d.author ?? "";
  return {
    id: rid("message", d.name ?? ""),
    dedupKey: rkey(d.name ?? ""),
    source: REDDIT_SOURCE,
    instance: REDDIT_INSTANCE,
    kind: inboxKind(child),
    read: !d.new, // Reddit's `new` is true when UNREAD
    createdAt: (d.created_utc ?? 0) * 1000,
    author: author
      ? { id: rid("user", author), username: author, handle: `u/${author}` }
      : undefined,
    // A reply's or a mention's own subject is only "comment reply" or
    // "username mention"; the post's title says which thread it's in, as
    // the app API's inbox does. A private message keeps its subject.
    subject: (child?.kind === "t1" && d.link_title) || d.subject || undefined,
    body: bodyText(d.body, d.body_html, d.media_metadata),
    contextRoute: d.context
      ? {
          source: REDDIT_SOURCE,
          instance: REDDIT_INSTANCE,
          kind: "post",
          params: { permalink: d.context },
        }
      : undefined,
    ext: { source: "reddit" },
  };
}
