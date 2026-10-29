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
