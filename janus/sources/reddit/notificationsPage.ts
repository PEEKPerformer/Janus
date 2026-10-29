import { decode } from "html-entities";

import type { Notification, NotificationKind } from "../../core/model";
import {
  REDDIT_INSTANCE,
  REDDIT_SOURCE,
  rid,
  rkey,
  richText,
} from "./mappers/shared";

/**
 * The inbox without the JSON API: reddit.com's own notifications page.
 * The site renders it from an HTML partial,
 * `/svc/shreddit/notifications-inbox-content/20/route?render-mode=partial`,
 * which answers only a signed-in session (signed out it redirects to the
 * login page). Each row is a `<notification-item>`:
 *
 *   <notification-item notification-id="<uuid>" message-type="COMMENT_REPLY" …>
 *     <rpl-inbox-row hoverable [selected] inaccessibleHref="<permalink>">
 *       title "u/<who> replied to your comment in r/<sub>", the reply's text,
 *       <faceplate-timeago ts="<iso>">, and a <notification-context-menu>
 *       carrying comment-id="t1_…" (post-id/subreddit-id on post rows)
 *
 * `selected` marks an unread row. Reddit mixes its own suggestions
 * ("Because you joined r/…", trending posts, milestones) into the same
 * list; the JSON inbox never had those, so only replies and mentions are
 * kept. Ids are the notification's uuid, as on the app API route, so either
 * route's rows can be marked read the same way.
 *
 * Regex over the stable custom elements and attributes, not class names.
 * Pure and fixture-tested (a signed-in capture, Oct 2026). A changed page
 * reads as an empty inbox, never a crash.
 */

export const NOTIFICATIONS_PARTIAL_PATH =
  "/svc/shreddit/notifications-inbox-content/20/route?render-mode=partial";

/** The partial's URL: the first page, or the `next` path a page pointed to. */
export function notificationsPartialUrl(next?: string): string {
  return `https://www.reddit.com${next ?? NOTIFICATIONS_PARTIAL_PATH}`;
}

const KINDS: Record<string, NotificationKind> = {
  COMMENT_REPLY: "commentReply",
  POST_REPLY: "postReply",
  USERNAME_MENTION: "mention",
};

const attr = (tag: string, name: string): string | undefined => {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return m ? decode(m[1]) : undefined;
};

const text = (html: string | undefined): string =>
  decode((html ?? "").replace(/<[^>]+>/g, ""))
    .replace(/\s+/g, " ")
    .trim();

/** A permalink as the inbox's context route wants it: path + query. */
function pathOf(href: string | undefined): string | undefined {
  if (!href) return undefined;
  try {
    const u = new URL(href, "https://www.reddit.com");
    return /^\/r\/[^/]+\/comments\//.test(u.pathname)
      ? `${u.pathname}${u.search}`
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * One page of the notifications partial: its replies and mentions in order,
 * how many of them are unread, and the next page's path when there is one.
 */
export function parseNotificationsPartial(html: string): {
  items: Notification[];
  unread: number;
  next?: string;
} {
  const items: Notification[] = [];
  const seen = new Set<string>();
  for (const m of html.matchAll(
    /<notification-item\s[^>]*>[\s\S]*?<\/notification-item>/g,
  )) {
    const block = m[0];
    const open = /^<notification-item\s[^>]*>/.exec(block)![0];
    const kind = KINDS[attr(open, "message-type") ?? ""];
    const uuid = attr(open, "notification-id");
    if (!kind || !uuid || seen.has(uuid)) continue;
    seen.add(uuid);
    const row = /<rpl-inbox-row\s[^>]*>/.exec(block)?.[0] ?? "";
    const menu = /<notification-context-menu\s[^>]*>/.exec(block)?.[0] ?? "";
    const commentId = attr(menu, "comment-id");
    const title = text(
      /data-testid="title"[^>]*>([\s\S]*?)<\/div>/.exec(block)?.[1],
    );
    const body = text(
      /data-testid="body"[^>]*>\s*<span[^>]*>([\s\S]*?)<\/span>/.exec(
        block,
      )?.[1],
    );
    const ts = /<faceplate-timeago[^>]*\sts="([^"]+)"/.exec(block)?.[1];
    const created = ts ? Date.parse(ts) : NaN;
    const who = /\bu\/([A-Za-z0-9_-]+)/.exec(title)?.[1];
    const sub = /\bin r\/([A-Za-z0-9_]+)/.exec(title)?.[1];
    const permalink = pathOf(
      attr(row, "inaccessibleHref") ??
        /<a\s[^>]*href="([^"]*)"/.exec(block)?.[1],
    );
    items.push({
      id: rid("message", uuid),
      // The comment's fullname, as the JSON inbox keys the same reply.
      dedupKey: rkey(commentId ?? uuid),
      source: REDDIT_SOURCE,
      instance: REDDIT_INSTANCE,
      kind,
      read: !/\sselected[\s>]/.test(row),
      createdAt: Number.isFinite(created) ? created : 0,
      author: who
        ? { id: rid("user", who), username: who, handle: `u/${who}` }
        : undefined,
      subject: sub ? `r/${sub}` : undefined,
      body: richText(body),
      contextRoute: permalink
        ? {
            source: REDDIT_SOURCE,
            instance: REDDIT_INSTANCE,
            kind: "post",
            params: { permalink },
          }
        : undefined,
      // Reddit marks a notification read, never unread.
      ext: { source: "reddit", markUnread: false },
    });
  }
  let next: string | undefined;
  for (const p of html.matchAll(
    /<faceplate-partial\s[^>]*src="(\/svc\/shreddit\/notifications-inbox-content\/[^"]*)"/g,
  ))
    next = decode(p[1]);
  return { items, unread: items.filter((n) => !n.read).length, next };
}
