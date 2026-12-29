/**
 * Demo mode's inbox: replies and mentions on the fixture posts, a few of them
 * unread, so Notifications, the bell and the poller have something to show.
 * Read state is held in memory, per adapter.
 */
import type { AuthorRef, Notification, Post } from "../../core/model";
import type { InboxView } from "../../core/adapter";
import { buildId, dedupKey, parseId } from "../../core/ids";
import type { Page } from "../../core/pagination";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

interface Row {
  kind: "postReply" | "commentReply" | "mention";
  who: string;
  /** The fixture post it's on (its native id). */
  post: string;
  ageMs: number;
  unread?: boolean;
  body: string;
}

const ROWS: Record<"reddit" | "lemmy", Row[]> = {
  reddit: [
    {
      kind: "commentReply",
      who: "git_blame_me",
      post: "demo2",
      ageMs: 12 * MIN,
      unread: true,
      body: "Only 1,400? Wait until you see what the linter did to it.",
    },
    {
      kind: "mention",
      who: "two_faced_fan",
      post: "demo1",
      ageMs: 2 * HOUR,
      unread: true,
      body: "u/demo_reader you were asking about this the other day, it's the second paragraph.",
    },
    {
      kind: "postReply",
      who: "touched_grass_once",
      post: "demo3",
      ageMs: 3 * DAY,
      body: "Photo proof accepted. Nice clouds.",
    },
  ],
  lemmy: [
    {
      kind: "postReply",
      who: "openweb_enjoyer",
      post: "9002",
      ageMs: 25 * MIN,
      unread: true,
      body: "This is the first reader I've used where **both** halves feel finished. How do you file the saved ones?",
    },
    {
      kind: "commentReply",
      who: "curious_penguin",
      post: "9003",
      ageMs: 5 * HOUR,
      body: "> cross-posts folding into one card\n\nSame. I can't go back.",
    },
    {
      kind: "mention",
      who: "markdown_maven",
      post: "9004",
      ageMs: 2 * DAY,
      body: "@demo_reader@lemmy.world this is the film I meant.",
    },
  ],
};

/** The inbox one demo adapter serves. An instance with no posts has none. */
export class DemoInbox {
  private items: Notification[];

  constructor(
    source: "reddit" | "lemmy",
    instance: string,
    posts: Post[],
    author: (name: string) => AuthorRef,
    now: number,
  ) {
    this.items = posts.length
      ? ROWS[source].map((row, i): Notification => {
          const post =
            posts.find((p) => parseId(p.id).nativeId === row.post) ?? posts[0];
          const native = parseId(post.id).nativeId;
          const reddit = source === "reddit";
          return {
            id: buildId({
              source,
              instance,
              kind: "message",
              nativeId: `demo-inbox-${i}`,
            }),
            dedupKey: dedupKey(`demo-inbox-${instance}-${i}`),
            source,
            instance,
            kind: row.kind,
            read: !row.unread,
            createdAt: now - row.ageMs,
            author: author(row.who),
            subject: post.title,
            body: { markdown: row.body, text: row.body },
            contextRoute: {
              source,
              instance,
              kind: "post",
              params: reddit
                ? { permalink: `/r/${post.community.name}/comments/${native}/` }
                : { id: native },
            },
            ext: reddit
              ? { source: "reddit" }
              : {
                  source: "lemmy",
                  apId: `https://${instance}/comment/demo-inbox-${i}`,
                  local: true,
                },
          };
        })
      : [];
  }

  list(view: InboxView): Page<Notification> {
    return {
      items: this.items
        .filter((n) =>
          view === "unread"
            ? !n.read
            : view === "mentions"
              ? n.kind === "mention"
              : view === "replies"
                ? n.kind !== "mention"
                : view !== "messages",
        )
        .map((n) => ({ ...n })),
    };
  }

  unread(): number {
    return this.items.filter((n) => !n.read).length;
  }

  markRead(id: string, read: boolean): void {
    this.items = this.items.map((n) => (n.id === id ? { ...n, read } : n));
  }

  markAllRead(): void {
    this.items = this.items.map((n) => ({ ...n, read: true }));
  }
}
