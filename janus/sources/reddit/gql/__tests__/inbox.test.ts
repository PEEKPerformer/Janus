import { NotAuthenticatedError, ParseError } from "../../../../core/errors";
import { parseId } from "../../../../core/ids";
import { parseCursor } from "../../cursor";
import { rid } from "../../mappers/shared";
import { isPreflight, isRefused } from "../../routeMarks";
import { GqlAuthError } from "../errors";
import { mapGqlStandaloneComment } from "../mappers/comment";
import {
  groupInboxNodes,
  mapGqlNotification,
  type InboxGroup,
} from "../mappers/notification";
import { __resetGqlRegistryForTests } from "../operations";
import { gqlInbox, gqlUnreadCounts, inboxVariables } from "../reads/signedIn";
import {
  fakeGqlCtx,
  type FakeResponse,
  type FakeRoute,
} from "../testing/fakeCtx";
import { loadGqlFixture } from "../testing/fixtures";
import { COMMENT_FRAGMENT_VARIABLES } from "../vars";

beforeEach(() => __resetGqlRegistryForTests());

/*
 * GetInboxNotificationFeedV2-synthetic is made up: a guest can't read an
 * inbox, so its field names come from Hydra's and Amqx's code and its values
 * are invented. Tests that read it say "(synthetic)", so a device capture
 * can replace it and show which expectations were guesses.
 */
const SYNTHETIC = "GetInboxNotificationFeedV2-synthetic";
const feed = JSON.parse(loadGqlFixture(SYNTHETIC));
const nodes: any[] = feed.data.notificationInboxV2.elements.edges.map(
  (e: any) => e.node,
);
const uuid = (n: number) => `8a3c0f4e-1b2d-4c5e-9f00-00000000000${n}`;
const unread = { ids: new Set<string>() };

/** An inbox answer with these nodes, and a next page when `endCursor` is set. */
const inboxBody = (pageNodes: any[], endCursor?: string): FakeResponse => ({
  body: {
    data: {
      notificationInboxV2: {
        elements: {
          edges: pageNodes.map((node) => ({ node })),
          pageInfo: {
            endCursor: endCursor ?? null,
            hasNextPage: !!endCursor,
          },
        },
      },
    },
  },
});

/** A notification that isn't a reply or mention: Reddit's own suggestion. */
const suggestion = (n: number) => ({
  ...nodes[3],
  id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
});

/** A reply notification about comment `t1_<c>` on post `t3_<p>`. */
const reply = (id: string, c: string, extra: object = {}) => ({
  id,
  title: "u/dave replied to your comment in r/pics",
  body: "a reply",
  sentAt: "2026-10-28T10:00:00.000000+0000",
  readAt: null,
  deeplinkUrl: `https://www.reddit.com/r/pics/comments/1p/x/${c}/`,
  context: { messageType: "COMMENT_REPLY", post: { id: "t3_1p", title: "P" } },
  comment: { id: `t1_${c}` },
  ...extra,
});

const template = JSON.parse(loadGqlFixture("LiveCommentsByIds-mixed")).data
  .commentsByIds[0];
const REPLIES: Record<
  string,
  { permalink: string; author: string; markdown: string }
> = {
  t1_lmn0p1q: {
    permalink: "/r/pics/comments/1abcde/sunset_over_the_bay/lmn0p1q/",
    author: "alice",
    markdown: "Totally agree, that sunset is **unreal**.",
  },
  t1_rst2u3v: {
    permalink: "/r/AskReddit/comments/1fghij/whats_your_first_pet/rst2u3v/",
    author: "bob",
    markdown: "Mine was a golden retriever.",
  },
};

/** LiveCommentsByIds as Reddit answers it, null for `missing` and unknown ids. */
const liveComments =
  (missing: string[] = []): FakeRoute =>
  (vars: { ids: string[] }) => ({
    body: {
      data: {
        commentsByIds: vars.ids.map((id) => {
          const r = REPLIES[id];
          if (!r || missing.includes(id)) return null;
          return {
            ...template,
            id,
            permalink: r.permalink,
            authorInfo: { ...template.authorInfo, name: r.author },
            content: { ...template.content, markdown: r.markdown },
          };
        }),
      },
    },
  });

const signedIn = (responses: Record<string, FakeRoute>, budgetLow = false) =>
  fakeGqlCtx({ account: "me", responses, budgetLow });

describe("groupInboxNodes (synthetic)", () => {
  it("keeps replies and mentions, one row per comment", () => {
    const groups = groupInboxNodes(nodes, unread, "all");
    // The trending post and the private message notice aren't inbox rows.
    expect(groups.map((g) => g.commentId)).toEqual([
      "t1_lmn0p1q",
      "t1_rst2u3v",
    ]);
    // The reply that also mentions the account came twice: one row.
    expect(groups[0]).toEqual({
      notificationIds: [uuid(1), uuid(2)],
      commentId: "t1_lmn0p1q",
      postId: "t3_1abcde",
      postTitle: "Sunset over the bay",
      kind: "commentReply",
      read: false,
      sentAt: Date.UTC(2026, 9, 28, 12, 0, 0),
      body: "Totally agree, that sunset is unreal.",
      title: "u/alice replied to your comment in r/pics",
      deeplinkUrl:
        "https://www.reddit.com/r/pics/comments/1abcde/sunset_over_the_bay/lmn0p1q/?context=3",
    });
    expect(groups[1]).toMatchObject({
      notificationIds: [uuid(3)],
      postId: "t3_1fghij",
      kind: "postReply",
      read: true,
    });
  });

  it("filters replies and mentions the way the JSON inbox's folders do", () => {
    const replies = groupInboxNodes(nodes, unread, "replies");
    expect(replies.map((g) => [g.commentId, g.kind])).toEqual([
      ["t1_lmn0p1q", "commentReply"],
      ["t1_rst2u3v", "postReply"],
    ]);
    // Among mentions the double one is a mention, and still carries both
    // ids, so reading it here reads the reply too.
    const mentions = groupInboxNodes(nodes, unread, "mentions");
    expect(mentions).toHaveLength(1);
    expect(mentions[0]).toMatchObject({
      commentId: "t1_lmn0p1q",
      kind: "mention",
      notificationIds: [uuid(1), uuid(2)],
    });
  });

  it("finds a mention's comment and post in its link", () => {
    const [mention] = groupInboxNodes([nodes[1]], unread, "all");
    expect(mention).toMatchObject({
      notificationIds: [uuid(2)],
      commentId: "t1_lmn0p1q",
      postId: "t3_1abcde",
      postTitle: undefined,
      kind: "mention",
    });
  });

  it("counts follow-up replies, and nothing that merely carries a comment", () => {
    const followUp = reply("f-1", "aaa", {
      context: { messageType: "COMMENT_SUBSEQUENT_REPLY" },
    });
    const follow = reply("f-2", "bbb", {
      context: { messageType: "COMMENT_FOLLOW" },
    });
    const groups = groupInboxNodes([followUp, follow], unread, "all");
    expect(groups.map((g) => [g.commentId, g.kind])).toEqual([
      ["t1_aaa", "commentReply"],
    ]);
  });

  it("skips ids that aren't notification uuids", () => {
    // A comma would split the row id; a fullname would send markRead to
    // the JSON route.
    const groups = groupInboxNodes(
      [reply("a,b", "aaa"), reply("t1_bbb", "bbb"), reply("", "ccc")],
      unread,
      "all",
    );
    expect(groups).toEqual([]);
  });

  describe("read state", () => {
    const pair = [reply("r-1", "aaa"), reply("r-2", "aaa")];

    it("is read when Reddit says so", () => {
      const read = pair.map((n) => ({ ...n, readAt: "2026-10-28T11:00:00Z" }));
      expect(groupInboxNodes(read, unread, "all")[0].read).toBe(true);
    });

    it("is read only when every notification behind the row is", () => {
      const one = { ids: new Set(["r-1"]) };
      expect(groupInboxNodes(pair, one, "all")[0].read).toBe(false);
      const both = { ids: new Set(["r-1", "r-2"]) };
      expect(groupInboxNodes(pair, both, "all")[0].read).toBe(true);
    });

    it("is read when sent before this session marked everything read", () => {
      const sent = Date.UTC(2026, 9, 28, 10);
      const at = (allReadAt: number) =>
        groupInboxNodes(pair, { ids: new Set(), allReadAt }, "all")[0].read;
      expect(at(sent)).toBe(true);
      expect(at(sent - 1)).toBe(false);
    });
  });
});

describe("mapGqlNotification (synthetic)", () => {
  const [double, postReply] = groupInboxNodes(nodes, unread, "all");
  const comment = (id: string) =>
    mapGqlStandaloneComment(
      (liveComments() as any)({ ids: [id] }).body.data.commentsByIds[0],
    )!;

  it("maps a row the way the JSON inbox maps a reply", () => {
    const n = mapGqlNotification(double, comment("t1_lmn0p1q"));
    expect(n).toEqual({
      id: rid("message", `${uuid(1)},${uuid(2)}`),
      dedupKey: "t1_lmn0p1q",
      source: "reddit",
      instance: "www.reddit.com",
      kind: "commentReply",
      read: false,
      createdAt: Date.UTC(2026, 9, 28, 12),
      author: {
        id: rid("user", "alice"),
        username: "alice",
        handle: "u/alice",
      },
      subject: "Sunset over the bay",
      body: {
        markdown: "Totally agree, that sunset is **unreal**.",
        text: "Totally agree, that sunset is **unreal**.",
      },
      contextRoute: {
        source: "reddit",
        instance: "www.reddit.com",
        kind: "post",
        params: {
          permalink:
            "/r/pics/comments/1abcde/sunset_over_the_bay/lmn0p1q/?context=3",
        },
      },
      // Reddit has no way to mark it unread.
      ext: { source: "reddit", markUnread: false },
    });
  });

  it("gives a one-notification row the id the notifications page gives it", () => {
    const n = mapGqlNotification(postReply, comment("t1_rst2u3v"));
    expect(n.id).toBe(rid("message", uuid(3)));
    expect(parseId(n.id).nativeId.split(",")).toEqual([uuid(3)]);
    expect(n.kind).toBe("postReply");
    expect(n.read).toBe(true);
  });

  it("falls back to the notification's own text when the comment is gone", () => {
    const n = mapGqlNotification(postReply, null);
    expect(n.body).toEqual({
      markdown: "Mine was a golden retriever.",
      text: "Mine was a golden retriever.",
    });
    // Who, from the title line, as the notifications page reads it.
    expect(n.author?.username).toBe("bob");
    expect(n.contextRoute?.params.permalink).toBe(
      "/r/AskReddit/comments/1fghij/whats_your_first_pet/rst2u3v/?context=3",
    );
    expect(n.createdAt).toBe(Date.UTC(2026, 9, 27, 8, 30));
  });

  it("names the post when it can, else says what the JSON inbox says", () => {
    const g = (kind: InboxGroup["kind"]): InboxGroup => ({
      notificationIds: ["x"],
      commentId: "t1_x",
      kind,
      read: false,
    });
    expect(mapGqlNotification(g("mention"), null, "A title").subject).toBe(
      "A title",
    );
    expect(mapGqlNotification(g("mention"), null).subject).toBe(
      "username mention",
    );
    expect(mapGqlNotification(g("commentReply"), null).subject).toBe(
      "comment reply",
    );
    expect(mapGqlNotification(g("postReply"), null).subject).toBe("post reply");
  });
});

describe("gqlInbox (synthetic)", () => {
  it("reads a page of notifications, then the replies themselves", async () => {
    const ctx = signedIn({
      GetInboxNotificationFeedV2: SYNTHETIC,
      LiveCommentsByIds: liveComments(),
    });
    const page = await gqlInbox(ctx, "all", {});
    expect(ctx.calls).toEqual([
      {
        op: "GetInboxNotificationFeedV2",
        vars: { pageSize: 50, includeAnnouncement: false },
      },
      {
        op: "LiveCommentsByIds",
        vars: {
          ...COMMENT_FRAGMENT_VARIABLES,
          ids: ["t1_lmn0p1q", "t1_rst2u3v"],
        },
      },
    ]);
    expect(page.items.map((n) => [n.dedupKey, n.kind, n.read])).toEqual([
      ["t1_lmn0p1q", "commentReply", false],
      ["t1_rst2u3v", "postReply", true],
    ]);
    expect(page.items.map((n) => n.author?.username)).toEqual(["alice", "bob"]);
    // Reddit's cursor is opaque, and the rows' ids are this route's own.
    expect(page.nextCursor).toBe("g:c3ludGhldGljLWN1cnNvci0x");
  });

  it("continues from its own cursor and no other", async () => {
    expect(inboxVariables("abc")).toEqual({
      pageSize: 50,
      includeAnnouncement: false,
      after: "abc",
    });
    const ctx = signedIn({
      GetInboxNotificationFeedV2: inboxBody([]),
    });
    await gqlInbox(ctx, "all", { cursor: parseCursor("g:abc") });
    expect(ctx.calls[0].vars.after).toBe("abc");

    for (const cursor of ["t1_abc", "j:t1_abc", "w:/svc/x", "gqo:x"]) {
      const other = signedIn({ GetInboxNotificationFeedV2: SYNTHETIC });
      const e = await gqlInbox(other, "all", {
        cursor: parseCursor(cursor),
      }).catch((x) => x);
      expect(e).toBeInstanceOf(ParseError);
      expect(isPreflight(e)).toBe(true);
      expect(other.calls).toEqual([]);
    }
  });

  it("falls back to the notification's text for a reply Reddit can't return", async () => {
    const ctx = signedIn({
      GetInboxNotificationFeedV2: SYNTHETIC,
      LiveCommentsByIds: liveComments(["t1_rst2u3v"]),
    });
    const page = await gqlInbox(ctx, "replies", {});
    const gone = page.items[1];
    expect(gone.dedupKey).toBe("t1_rst2u3v");
    expect(gone.body.text).toBe("Mine was a golden retriever.");
    expect(gone.author?.username).toBe("bob");
    expect(gone.subject).toBe("What's your first pet?");
  });

  it("keeps the rows when LiveCommentsByIds itself is retired", async () => {
    const ctx = fakeGqlCtx({
      account: "me",
      responses: { GetInboxNotificationFeedV2: SYNTHETIC },
      usable: { LiveCommentsByIds: false, LiveCommentsByIdsAmqx: false },
    });
    const page = await gqlInbox(ctx, "all", {});
    expect(page.items.map((n) => n.body.text)).toEqual([
      "Totally agree, that sunset is unreal.",
      "Mine was a golden retriever.",
    ]);
    expect(ctx.events).toContainEqual({
      kind: "op",
      op: "LiveCommentsByIds",
      outcome: "partial_data",
      code: "inbox",
    });
  });

  it("asks PostsByIds for the title a mention doesn't carry", async () => {
    const mentionOnly = inboxBody([nodes[1]]);
    const posts = JSON.parse(loadGqlFixture("PostsByIds-variety")).data
      .postsInfoByIds;
    const post = posts.find((p: any) => p?.id === "t3_1x65iks");
    const ctx = signedIn({
      GetInboxNotificationFeedV2: mentionOnly,
      LiveCommentsByIds: liveComments(),
      PostsByIds: (vars) => ({
        body: {
          data: {
            postsInfoByIds: vars.ids.map((id: string) => ({
              ...post,
              id,
              postTitle: "Sunset over the bay",
              title: "Sunset over the bay",
            })),
          },
        },
      }),
    });
    const page = await gqlInbox(ctx, "mentions", {});
    expect(ctx.calls.map((c) => c.op)).toEqual([
      "GetInboxNotificationFeedV2",
      "LiveCommentsByIds",
      "PostsByIds",
    ]);
    expect(ctx.calls[2].vars.ids).toEqual(["t3_1abcde"]);
    expect(page.items[0]).toMatchObject({
      kind: "mention",
      subject: "Sunset over the bay",
    });
  });

  it("does without the title when the window is low or PostsByIds fails", async () => {
    const mentionOnly = inboxBody([nodes[1]]);
    const low = signedIn(
      {
        GetInboxNotificationFeedV2: mentionOnly,
        LiveCommentsByIds: liveComments(),
      },
      true,
    );
    const page = await gqlInbox(low, "all", {});
    expect(low.calls.map((c) => c.op)).not.toContain("PostsByIds");
    expect(page.items[0].subject).toBe("username mention");

    const failing = signedIn({
      GetInboxNotificationFeedV2: mentionOnly,
      LiveCommentsByIds: liveComments(),
      PostsByIds: { status: 503, body: "" },
    });
    const again = await gqlInbox(failing, "all", {});
    expect(again.items[0].subject).toBe("username mention");
  });

  it("reads past pages with no replies, at most five", async () => {
    const pages =
      (replyOn?: number): FakeRoute =>
      (_vars, n) =>
        inboxBody(
          n === replyOn ? [suggestion(n), nodes[2]] : [suggestion(n)],
          `cursor-${n + 1}`,
        );
    const found = signedIn({
      GetInboxNotificationFeedV2: pages(2),
      LiveCommentsByIds: liveComments(),
    });
    const page = await gqlInbox(found, "all", {});
    expect(
      found.calls
        .filter((c) => c.op === "GetInboxNotificationFeedV2")
        .map((c) => c.vars.after),
    ).toEqual([undefined, "cursor-1", "cursor-2"]);
    expect(page.items.map((n) => n.dedupKey)).toEqual(["t1_rst2u3v"]);
    expect(page.nextCursor).toBe("g:cursor-3");

    const none = signedIn({ GetInboxNotificationFeedV2: pages() });
    expect(await gqlInbox(none, "all", {})).toEqual({ items: [] });
    expect(none.calls).toHaveLength(5);
  });

  it("ends at an empty last page", async () => {
    const ctx = signedIn({
      GetInboxNotificationFeedV2: inboxBody([suggestion(1)]),
    });
    expect(await gqlInbox(ctx, "all", {})).toEqual({
      items: [],
      nextCursor: undefined,
    });
    expect(ctx.calls).toHaveLength(1);
  });

  it("remembers what this session marked read", async () => {
    const ctx = signedIn({
      GetInboxNotificationFeedV2: SYNTHETIC,
      LiveCommentsByIds: liveComments(),
    });
    ctx.cache.inboxRead.add(uuid(1));
    let page = await gqlInbox(ctx, "all", {});
    // The mention behind the same row is still unread.
    expect(page.items[0].read).toBe(false);
    ctx.cache.inboxRead.add(uuid(2));
    page = await gqlInbox(ctx, "all", {});
    expect(page.items[0].read).toBe(true);

    const all = signedIn({
      GetInboxNotificationFeedV2: SYNTHETIC,
      LiveCommentsByIds: liveComments(),
    });
    all.cache.inboxAllReadAt = Date.UTC(2026, 9, 28, 12, 0, 1);
    page = await gqlInbox(all, "all", {});
    expect(page.items.every((n) => n.read)).toBe(true);
  });

  it("says a lapsed session is signed out, never an empty inbox", async () => {
    const answers: FakeRoute[] = [
      // The guest's answer: NOT_AUTHENTICATED on the elements.
      "GetInboxNotificationFeedV2-guest",
      // A null feed with nothing said about it.
      { body: { data: { notificationInboxV2: null } } },
      // NOT_AUTHENTICATED beside data.
      {
        body: {
          data: {
            notificationInboxV2: {
              elements: { edges: [], pageInfo: { endCursor: null } },
            },
          },
          errors: [
            {
              message: "Authentication required",
              path: ["notificationInboxV2", "elements", "edges", 0],
              extensions: { code: "NOT_AUTHENTICATED" },
            },
          ],
        },
      },
    ];
    for (const answer of answers) {
      const ctx = signedIn({ GetInboxNotificationFeedV2: answer });
      const e = await gqlInbox(ctx, "all", {}).catch((x) => x);
      expect(e).toBeInstanceOf(NotAuthenticatedError);
      expect(e).toBeInstanceOf(GqlAuthError);
      expect(isRefused(e)).toBe(true);
      expect(isPreflight(e)).toBe(false);
    }
  });
});

describe("gqlUnreadCounts (synthetic)", () => {
  it("counts the unread rows on the first page, in one request", async () => {
    const ctx = signedIn({ GetInboxNotificationFeedV2: SYNTHETIC });
    expect(await gqlUnreadCounts(ctx)).toEqual({ inbox: 1, messages: 0 });
    expect(ctx.calls).toEqual([
      {
        op: "GetInboxNotificationFeedV2",
        vars: { pageSize: 50, includeAnnouncement: false },
      },
    ]);
  });

  it("stops at 50, however much more is unread", async () => {
    const many = Array.from({ length: 60 }, (_, i) => reply(`u-${i}`, `c${i}`));
    const ctx = signedIn({
      GetInboxNotificationFeedV2: inboxBody(many, "more"),
    });
    expect(await gqlUnreadCounts(ctx)).toEqual({ inbox: 50, messages: 0 });
    expect(ctx.calls).toHaveLength(1);
  });

  it("leaves out what this session marked read", async () => {
    const ctx = signedIn({ GetInboxNotificationFeedV2: SYNTHETIC });
    ctx.cache.inboxRead.add(uuid(1));
    ctx.cache.inboxRead.add(uuid(2));
    expect(await gqlUnreadCounts(ctx)).toEqual({ inbox: 0, messages: 0 });
  });
});
