import { readFileSync } from "fs";
import { join } from "path";

import {
  notificationsPartialUrl,
  parseNotificationsPartial,
} from "../notificationsPage";
import { notificationTarget } from "../../../ui/inboxTarget";

// The structure of a signed-in notifications partial (Oct 2026) with every
// name, id, link and text replaced: two of Reddit's own suggestions, a
// comment reply, a mention and a post reply (the last two are the reply row
// with its message-type changed).
const html = readFileSync(
  join(__dirname, "../__fixtures__/notificationsPartial.html"),
  "utf8",
);

describe("parseNotificationsPartial (reddit.com's notifications page)", () => {
  it("keeps replies and mentions, in order, and drops Reddit's suggestions", () => {
    const { items } = parseNotificationsPartial(html);
    expect(items.map((n) => n.kind)).toEqual([
      "commentReply",
      "mention",
      "postReply",
    ]);
  });

  it("reads a reply the way the JSON inbox would show it", () => {
    const [reply] = parseNotificationsPartial(html).items;
    expect(reply).toEqual({
      id: "reddit:www.reddit.com:message:00000000-0000-11f1-0000-000000000002",
      dedupKey: expect.stringContaining("t1_rep001"),
      source: "reddit",
      instance: "www.reddit.com",
      kind: "commentReply",
      read: false,
      createdAt: Date.parse("2026-10-27T18:06:54.450Z"),
      author: {
        id: "reddit:www.reddit.com:user:example_replier",
        username: "example_replier",
        handle: "u/example_replier",
      },
      subject: "r/testsub",
      body: {
        markdown: 'Do you have a source for that? "Quoted" & more',
        text: 'Do you have a source for that? "Quoted" & more',
      },
      contextRoute: {
        source: "reddit",
        instance: "www.reddit.com",
        kind: "post",
        params: {
          permalink:
            "/r/testsub/comments/1bbbbb1/a_thread_title/rep001/?context=1",
        },
      },
      // Reddit has no way to mark it unread.
      ext: { source: "reddit", markUnread: false },
    });
  });

  it("an unselected row is read; the count covers only kept rows", () => {
    const page = parseNotificationsPartial(html);
    expect(page.items.map((n) => n.read)).toEqual([false, false, true]);
    expect(page.unread).toBe(2);
  });

  it("opens on the reply's post and comment", () => {
    const t = notificationTarget(parseNotificationsPartial(html).items[1]);
    expect(t?.postId).toBe("reddit:www.reddit.com:post:1ccccc1");
    expect(t?.commentId).toBe("reddit:www.reddit.com:comment:t1_men002");
  });

  it("reads a reply on a profile post, and opens it", () => {
    const profile = html.replace(
      /https:\/\/www\.reddit\.com\/r\/testsub\/comments\/1bbbbb1\//g,
      "https://www.reddit.com/user/someone/comments/1bbbbb1/",
    );
    const [reply] = parseNotificationsPartial(profile).items;
    expect(reply.contextRoute?.params.permalink).toBe(
      "/user/someone/comments/1bbbbb1/a_thread_title/rep001/?context=1",
    );
    const t = notificationTarget(reply);
    expect(t?.postId).toBe("reddit:www.reddit.com:post:1bbbbb1");
    expect(t?.commentId).toBe("reddit:www.reddit.com:comment:t1_rep001");
  });

  describe("a reply that also mentions you (two rows, one comment)", () => {
    // The mention row names the reply's comment.
    const both = html.replace(/t1_men002/g, "t1_rep001");
    const uuid = (n: number) => `00000000-0000-11f1-0000-00000000000${n}`;

    it("is one row: the reply, with both notification ids", () => {
      const page = parseNotificationsPartial(both);
      expect(page.items.map((n) => n.kind)).toEqual([
        "commentReply",
        "postReply",
      ]);
      expect(page.items[0]).toMatchObject({
        id: `reddit:www.reddit.com:message:${uuid(2)},${uuid(3)}`,
        dedupKey: "t1_rep001",
        author: { username: "example_replier" },
        read: false,
      });
      expect(page.unread).toBe(1);
    });

    it("prefers the reply when the mention comes first", () => {
      const swapped = both
        .replace(
          `notification-id="${uuid(2)}" message-type="COMMENT_REPLY"`,
          `notification-id="${uuid(2)}" message-type="USERNAME_MENTION"`,
        )
        .replace(
          `notification-id="${uuid(3)}" message-type="USERNAME_MENTION"`,
          `notification-id="${uuid(3)}" message-type="COMMENT_REPLY"`,
        );
      const [row] = parseNotificationsPartial(swapped).items;
      expect(row).toMatchObject({
        id: `reddit:www.reddit.com:message:${uuid(2)},${uuid(3)}`,
        kind: "commentReply",
        // The reply row's own text and author.
        author: { username: "mention_author" },
        body: { text: "hey u/janus_tester, have a look at this" },
      });
    });

    it("is the mention when the inbox is filtered to mentions", () => {
      const [row] = parseNotificationsPartial(both, "mentions").items;
      expect(row).toMatchObject({
        id: `reddit:www.reddit.com:message:${uuid(2)},${uuid(3)}`,
        kind: "mention",
      });
      expect(parseNotificationsPartial(both, "replies").items[0].kind).toBe(
        "commentReply",
      );
    });

    it("stays unread while either notification is", () => {
      const replyRead = both.replace(
        /(<rpl-inbox-row hoverable) selected( role="none" inaccessibleHref="[^"]*rep001)/,
        "$1$2",
      );
      expect(replyRead).not.toBe(both);
      expect(parseNotificationsPartial(replyRead).items[0].read).toBe(false);
    });
  });

  it("follows a next-page partial when the page has one", () => {
    const more = `${html}<faceplate-partial loading="lazy" src="/svc/shreddit/notifications-inbox-content/20/route?render-mode=partial&amp;after=abc"></faceplate-partial>`;
    expect(parseNotificationsPartial(html).next).toBeUndefined();
    const next = parseNotificationsPartial(more).next;
    expect(next).toBe(
      "/svc/shreddit/notifications-inbox-content/20/route?render-mode=partial&after=abc",
    );
    expect(notificationsPartialUrl(next)).toBe(`https://www.reddit.com${next}`);
    expect(notificationsPartialUrl()).toBe(
      "https://www.reddit.com/svc/shreddit/notifications-inbox-content/20/route?render-mode=partial",
    );
  });

  it("an unrecognised page is an empty inbox, not a crash", () => {
    expect(parseNotificationsPartial("<html>login</html>")).toEqual({
      items: [],
      unread: 0,
      next: undefined,
    });
  });
});
