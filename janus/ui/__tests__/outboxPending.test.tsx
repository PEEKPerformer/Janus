/**
 * O4: the offline outbox, seen from the thread — queued replies show in place
 * as greyed "pending" comments (and are swapped for the server's comment when
 * they send, never duplicated), and queued votes show on their vote control
 * as pending.
 */
import React from "react";
import { Alert } from "react-native";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import {
  clearOutbox,
  drainOutbox,
  dropQueuedVote,
  enqueueComment,
  enqueueVote,
  listOutbox,
  onOutboxCommentSent,
  queuedCommentsFor,
  queuedVoteFor,
} from "../../app/outbox";
import { __setOffline } from "../../app/offline";
import { Vote } from "../../core/vote";
import { NetworkError, ParseError } from "../../core/errors";
import { buildId } from "../../core/ids";
import type { SourceAdapter } from "../../core/adapter";
import type { Comment, Post } from "../../core/model";
import type { VisibleComment } from "../../core/comment-tree";
import { mapLemmyComment, mapLemmyPost } from "../../sources/lemmy/mappers";
import {
  lemmyCommentsFixture,
  lemmyListFixture,
} from "../../sources/lemmy/__fixtures__/lemmySamples";
import {
  pendingReplyComment,
  withPendingReplies,
  withQueuedVote,
} from "../outboxPending";
import { VoteControl } from "../components/VoteControl";
import { commentA11yLabel } from "../components/CommentItem";
import {
  MAYBE_SENT_REPLY_NOTE,
  PendingCommentRow,
  PENDING_REPLY_NOTE,
} from "../screens/post/PendingCommentRow";
import { PostScreen } from "../screens/PostScreen";
import { AdapterProvider } from "../AdapterContext";
import { SettingsProvider } from "../SettingsContext";
import { ToastProvider } from "../components/Toast";
import { DEFAULT_SETTINGS, type JanusSettings } from "../../app/settingsStore";
import { makeAdapters, mockNavigation, mockRoute } from "./testUtils";

const post = mapLemmyPost(lemmyListFixture.posts[0], "lemmy.world");
const comments: Comment[] = lemmyCommentsFixture.comments.map((cv: unknown) =>
  mapLemmyComment(cv, post.id, "lemmy.world"),
);
const top = comments.find((c) => c.body.text === "OP top comment")!;
const child = comments.find((c) => c.body.text === "A reply")!;

const me = {
  id: buildId({
    source: "lemmy",
    instance: "lemmy.world",
    kind: "user",
    nativeId: "me",
  }),
  source: "lemmy" as const,
  instance: "lemmy.world",
  username: "me",
  isGuest: false,
};

beforeEach(() => {
  clearOutbox();
  __setOffline(false);
});
afterAll(() => __setOffline(false));

function row(c: Comment, depth: number, extra: Partial<VisibleComment> = {}) {
  return {
    comment: c,
    depth,
    descendantCount: 0,
    hasChildren: false,
    collapsed: false,
    ...extra,
  } as VisibleComment;
}

function queuedReply(parentId: string, markdown: string, now = 1) {
  enqueueComment(
    { postId: post.id, parentId, markdown, postTitle: post.title },
    now,
  );
  const entry = queuedCommentsFor(post.id).at(-1)!;
  return { entry, comment: pendingReplyComment(entry, post, me)! };
}

describe("outbox lookups", () => {
  it("queuedVoteFor tracks the latest queued vote; dropQueuedVote forgets it", () => {
    expect(queuedVoteFor("t1")).toBeNull();
    enqueueVote("t1", Vote.Up, 1);
    expect(queuedVoteFor("t1")).toBe(Vote.Up);
    enqueueVote("t1", Vote.None, 2);
    expect(queuedVoteFor("t1")).toBe(Vote.None);
    dropQueuedVote("t1");
    expect(queuedVoteFor("t1")).toBeNull();
    expect(listOutbox()).toHaveLength(0);
  });

  it("queuedCommentsFor lists only that thread's replies", () => {
    enqueueComment(
      { postId: post.id, parentId: post.id, markdown: "a", postTitle: "x" },
      1,
    );
    enqueueComment(
      { postId: "other", parentId: "other", markdown: "b", postTitle: "y" },
      2,
    );
    expect(queuedCommentsFor(post.id).map((e) => e.action)).toEqual([
      expect.objectContaining({ markdown: "a" }),
    ]);
  });

  it("a sent reply is announced with the server's comment before it leaves the outbox", async () => {
    queuedReply(top.id, "hello");
    const created = {
      ...child,
      id: "lemmy:lemmy.world:comment:500",
    } as Comment;
    const seen: { queued: number; id: string }[] = [];
    const off = onOutboxCommentSent(({ created: c }) =>
      seen.push({ queued: queuedCommentsFor(post.id).length, id: c.id }),
    );
    const adapter = {
      submitComment: jest.fn(async () => created),
      vote: jest.fn(),
    } as unknown as SourceAdapter;
    await drainOutbox(() => adapter);
    off();
    expect(seen).toEqual([{ queued: 1, id: created.id }]);
    expect(queuedCommentsFor(post.id)).toHaveLength(0);
  });
});

describe("withQueuedVote", () => {
  const server = { vote: Vote.None, score: 10 };
  it("local optimistic state wins (already counted)", () => {
    const local = { vote: Vote.Up, score: 11 };
    expect(withQueuedVote(server, local, Vote.Up)).toBe(local);
  });
  it("a queued vote applies to the server copy's score", () => {
    expect(withQueuedVote(server, undefined, Vote.Up)).toEqual({
      vote: Vote.Up,
      score: 11,
    });
    expect(
      withQueuedVote({ vote: Vote.Up, score: 10 }, undefined, Vote.Down),
    ).toEqual({ vote: Vote.Down, score: 8 });
  });
  it("nothing queued (or the same vote) changes nothing", () => {
    expect(withQueuedVote(server, undefined, null)).toBeUndefined();
    expect(withQueuedVote(server, undefined, Vote.None)).toBeUndefined();
  });
});

describe("withPendingReplies", () => {
  const known = new Set<string>([top.id, child.id]);
  const visible = [row(top, 0, { hasChildren: true }), row(child, 1)];

  it("returns the same list when nothing is queued", () => {
    expect(withPendingReplies(visible, [], known)).toBe(visible);
  });

  it("a reply to the post goes on top; a reply to a comment after its subtree", () => {
    const toPost = queuedReply(post.id, "to post", 1);
    const toTop = queuedReply(top.id, "to top", 2);
    const toChild = queuedReply(child.id, "to child", 3);
    const out = withPendingReplies(visible, [toPost, toTop, toChild], known);
    expect(out.map((r) => [r.comment.body.text, r.depth])).toEqual([
      ["to post", 0],
      ["OP top comment", 0],
      ["A reply", 1],
      ["to child", 2],
      ["to top", 1],
    ]);
    expect(out.filter((r) => r.pending)).toHaveLength(3);
    expect(out[3].comment.depth).toBe(2);
  });

  it("a collapsed parent hides its pending replies", () => {
    const toTop = queuedReply(top.id, "to top", 2);
    const collapsed = [
      row(top, 0, { collapsed: true, hasChildren: true, descendantCount: 1 }),
    ];
    expect(
      withPendingReplies(collapsed, [toTop], known).map((r) => r.comment.id),
    ).toEqual([top.id]);
  });

  it("a parent that isn't loaded at all shows the reply at the top", () => {
    const orphan = queuedReply("lemmy:lemmy.world:comment:404", "orphan", 2);
    const out = withPendingReplies(visible, [orphan], known);
    expect(out[0].comment.body.text).toBe("orphan");
    expect(out[0].depth).toBe(0);
  });
});

describe("pending UI", () => {
  it("VoteControl marks a queued vote as pending for VoiceOver and visually", () => {
    render(
      <VoteControl score={5} userVote={Vote.Up} onVote={() => {}} pending />,
    );
    expect(screen.getByLabelText("Upvote").props.accessibilityValue).toEqual({
      text: "Pending, sends when you're back online",
    });
    expect(screen.getByLabelText("Score 5 points, vote pending")).toBeTruthy();
  });

  it("VoteControl without a queued vote has no marker", () => {
    render(<VoteControl score={5} userVote={Vote.Up} onVote={() => {}} />);
    expect(
      screen.getByLabelText("Upvote").props.accessibilityValue?.text,
    ).toBeUndefined();
    expect(screen.getByLabelText("Score 5 points")).toBeTruthy();
  });

  it("a comment's VoiceOver label says its vote is pending", () => {
    const label = commentA11yLabel({
      comment: top,
      depth: 0,
      score: 51,
      collapsed: false,
      descendantCount: 0,
      edited: false,
      saved: false,
      isOwn: false,
      isNew: false,
      body: "x",
      missing: null,
      votePending: true,
    });
    expect(label).toContain("vote pending");
  });

  it("a pending reply reads as yours, pending, with its text", () => {
    const { entry, comment } = queuedReply(top.id, "hello **there**");
    render(
      <PendingCommentRow
        row={{
          comment: { ...comment, depth: 1 },
          depth: 1,
          descendantCount: 0,
          hasChildren: false,
          collapsed: false,
          pending: { entryId: entry.id, failed: false, queuedAt: 1 },
        }}
        colorfulRails={false}
      />,
    );
    expect(
      screen.getByLabelText(
        `Your reply, reply level 2. ${PENDING_REPLY_NOTE}. hello there`,
      ),
    ).toBeTruthy();
  });
});

function renderThread(
  adapter: Partial<SourceAdapter>,
  p: Post = post,
  settings: Partial<JanusSettings> = {},
) {
  return render(
    <AdapterProvider
      adapters={makeAdapters({ lemmy: adapter })}
      initialSource="lemmy"
      initialScope="lemmy"
    >
      <SettingsProvider
        initial={{
          ...DEFAULT_SETTINGS,
          showCommentActionBar: true,
          ...settings,
        }}
      >
        <ToastProvider>
          <PostScreen
            navigation={mockNavigation as any}
            route={mockRoute({ post: p }) as any}
          />
        </ToastProvider>
      </SettingsProvider>
    </AdapterProvider>,
  );
}

describe("PostScreen: queued replies and votes", () => {
  it("an offline reply shows greyed under its parent, then becomes the real comment once sent", async () => {
    const created = mapLemmyComment(
      {
        comment: {
          id: 777,
          content: "written on the plane",
          path: "0.10.777",
          published: "2024-06-01T00:00:00Z",
          ap_id: "https://lemmy.world/comment/777",
        },
        creator: { name: "me" },
        counts: { score: 1 },
      },
      post.id,
      "lemmy.world",
    );
    const submitComment = jest.fn(async () => created);
    renderThread({
      account: me,
      getComments: async () => ({ items: comments }),
      submitComment,
      vote: jest.fn(async () => {}),
    } as unknown as Partial<SourceAdapter>);
    await screen.findByText("OP top comment");

    act(() => __setOffline(true));
    fireEvent.press(screen.getByLabelText(`Reply to ${top.author.handle}`));
    fireEvent.changeText(
      screen.getByLabelText("Comment text"),
      "written on the plane",
    );
    fireEvent.press(screen.getByLabelText("Post comment"));

    // Greyed in place, under its parent's subtree; no vote / reply on it.
    const pending = await screen.findByText(PENDING_REPLY_NOTE);
    expect(pending).toBeTruthy();
    expect(submitComment).not.toHaveBeenCalled();

    // Landing: the outbox sends it and the server's comment replaces the row.
    act(() => __setOffline(false));
    await act(async () => {
      await drainOutbox(
        () =>
          ({
            account: me, // queued as `me`, so it sends only as `me`
            submitComment,
            vote: jest.fn(),
          }) as unknown as SourceAdapter,
      );
    });
    await waitFor(() =>
      expect(screen.queryByText(PENDING_REPLY_NOTE)).not.toBeOnTheScreen(),
    );
    expect(screen.getAllByText("written on the plane")).toHaveLength(1);
    expect(submitComment).toHaveBeenCalledTimes(1);
  });

  it("with replies starting folded, one you queue is still there to see, and so is what it becomes", async () => {
    // The first has replies to fold, the other gets its first one from you.
    const alone = comments.find((c) => c.body.text === "Remote commenter")!;
    const said = (id: number, parent: Comment, content: string) => ({
      ...mapLemmyComment(
        {
          comment: {
            id,
            content,
            path: `0.${id}`,
            published: "2024-06-01T00:00:00Z",
            ap_id: `https://lemmy.world/comment/${id}`,
          },
          creator: { name: "me" },
          counts: { score: 1 },
        },
        post.id,
        "lemmy.world",
      ),
      parentId: parent.id,
    });
    const submitComment = jest
      .fn()
      .mockResolvedValueOnce(said(778, top, "to the first"))
      .mockResolvedValueOnce(said(779, alone, "to the other"));
    const adapter = {
      account: me,
      getComments: async () => ({ items: comments }),
      submitComment,
    } as unknown as SourceAdapter;
    renderThread(adapter, post, { startRepliesFolded: true });
    await screen.findByText("OP top comment");
    expect(screen.queryByText("A reply")).toBeNull();

    act(() => {
      queuedReply(top.id, "to the first", 1);
      queuedReply(alone.id, "to the other", 2);
    });
    expect(screen.getAllByText(PENDING_REPLY_NOTE)).toHaveLength(2);
    await act(async () => {
      await drainOutbox(() => adapter);
    });
    await waitFor(() =>
      expect(screen.queryByText(PENDING_REPLY_NOTE)).not.toBeOnTheScreen(),
    );
    expect(screen.getByText("to the first")).toBeTruthy();
    expect(screen.getByText("to the other")).toBeTruthy();
  });

  it("one queued deep in a branch before the thread was opened opens its way", async () => {
    queuedReply(child.id, "written yesterday");
    renderThread(
      {
        account: me,
        getComments: async () => ({ items: comments }),
      } as unknown as Partial<SourceAdapter>,
      post,
      { startRepliesFolded: true },
    );
    // Until the comments are in it sits at the top; then where it belongs.
    await screen.findByText("A reply");
    expect(screen.getByText("written yesterday")).toBeTruthy();
    // Folding the branch yourself still puts it away with the rest.
    fireEvent.press(screen.getByText("OP top comment"));
    expect(screen.queryByText("written yesterday")).toBeNull();
  });

  it("one that may have posted says so, and a tap discards it or sends it again", async () => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    const submitComment = jest.fn(async () => {
      throw new NetworkError("Lemmy HTTP 504", 504);
    });
    const adapter = {
      account: me,
      getComments: async () => ({ items: comments }),
      submitComment,
    } as unknown as SourceAdapter;
    enqueueComment({
      postId: post.id,
      parentId: post.id,
      markdown: "written on the plane",
      postTitle: post.title,
    });
    await drainOutbox(() => adapter);
    renderThread(adapter);
    const choose = async (text: string) => {
      fireEvent.press(await screen.findByText(MAYBE_SENT_REPLY_NOTE));
      const button = alert.mock.lastCall![2]!.find((b) => b.text === text);
      await act(async () => button!.onPress!());
    };
    await choose("Send again");
    expect(submitComment).toHaveBeenCalledTimes(2);
    await choose("Discard");
    expect(listOutbox()).toHaveLength(0);
    expect(screen.queryByText("written on the plane")).toBeNull();
    alert.mockRestore();
  });

  it("one answered with something unreadable is never sent again by itself", async () => {
    const submitComment = jest.fn(async () => {
      throw new ParseError("Reddit sent a web page where data was expected.");
    });
    enqueueComment({
      postId: post.id,
      parentId: post.id,
      markdown: "written on the plane",
      postTitle: post.title,
    });
    const adapter = { account: me, submitComment } as unknown as SourceAdapter;
    await drainOutbox(() => adapter);
    await drainOutbox(() => adapter);
    expect(submitComment).toHaveBeenCalledTimes(1);
    expect(listOutbox()[0]).toMatchObject({ maybeSent: true });
  });

  it("a post vote queued earlier shows as cast and pending when the thread reopens", async () => {
    enqueueVote(post.id, Vote.Up, 1, post.title);
    renderThread({
      account: me,
      getComments: async () => ({ items: comments }),
    } as unknown as Partial<SourceAdapter>);
    await screen.findByText("OP top comment");
    const up = screen
      .getAllByLabelText("Upvote")
      .find((e) => e.props.accessibilityValue?.text);
    expect(up?.props.accessibilityState).toEqual({ selected: true });
    expect(up?.props.accessibilityValue).toEqual({
      text: "Pending, sends when you're back online",
    });
  });

  it("a queued comment vote shows pending on that comment's control", async () => {
    enqueueVote(child.id, Vote.Down, 1);
    renderThread({
      account: me,
      getComments: async () => ({ items: comments }),
    } as unknown as Partial<SourceAdapter>);
    await screen.findByText("A reply");
    const down = screen.getAllByLabelText("Downvote comment");
    const pendingDown = down.filter((e) => e.props.accessibilityValue?.text);
    expect(pendingDown).toHaveLength(1);
    expect(pendingDown[0].props.accessibilityState).toEqual({
      selected: true,
    });
  });
});
