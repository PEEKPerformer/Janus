import React from "react";
import { act, screen, fireEvent, waitFor } from "@testing-library/react-native";
import { InboxScreen } from "../screens/InboxScreen";
import { ToastProvider } from "../components/Toast";
import { getAccountLedger, putAccountLedger } from "../../app/notify/ledger";
import {
  renderWithAdapters,
  makeAdapters,
  mockNavigation,
  mockRoute,
} from "./testUtils";
import { buildId } from "../../core/ids";
import { listOutbox } from "../../app/outbox";
import { MAX_AUTO_CHAIN } from "../hooks";

const signedIn = {
  account: {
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
  },
};

const notif = (n: string, read: boolean): any => ({
  id: buildId({
    source: "lemmy",
    instance: "lemmy.world",
    kind: "message",
    nativeId: `reply:${n}`,
  }),
  dedupKey: `dk-${n}`,
  source: "lemmy",
  instance: "lemmy.world",
  kind: "commentReply",
  read,
  createdAt: 1700000000000,
  author: {
    id: buildId({
      source: "lemmy",
      instance: "lemmy.world",
      kind: "user",
      nativeId: "bob",
    }),
    username: "bob",
    handle: "bob",
  },
  body: { text: `notification ${n}` },
  ext: { source: "lemmy", apId: "x", local: true },
});

const props = {
  navigation: mockNavigation as any,
  route: mockRoute(undefined) as any,
};

describe("InboxScreen", () => {
  it("lists notifications and marks one read on tap", async () => {
    const markRead = jest.fn(async () => {});
    const adapters = makeAdapters({
      lemmy: {
        ...signedIn,
        getInbox: async () => ({
          items: [notif("1", false), notif("2", true)],
        }),
        markRead,
      },
    });
    renderWithAdapters(<InboxScreen {...props} />, {
      adapters,
      initialScope: "lemmy",
    });

    expect(await screen.findByText("notification 1")).toBeTruthy();
    expect(screen.getByText("notification 2")).toBeTruthy();

    fireEvent.press(screen.getByText("notification 1"));
    await waitFor(() =>
      expect(markRead).toHaveBeenCalledWith(notif("1", false).id, true),
    );
  });

  it("marks all read", async () => {
    const markAllRead = jest.fn(async () => {});
    const adapters = makeAdapters({
      lemmy: {
        ...signedIn,
        getInbox: async () => ({ items: [notif("1", false)] }),
        markAllRead,
      },
    });
    renderWithAdapters(<InboxScreen {...props} />, {
      adapters,
      initialScope: "lemmy",
    });
    await screen.findByText("notification 1");
    fireEvent.press(screen.getByLabelText("Mark all as read"));
    // W24: confirms first.
    expect(markAllRead).not.toHaveBeenCalled();
    // The sheet's confirm row (the header button shares the title).
    await screen.findByText("Mark all read across 1 account?");
    fireEvent.press(screen.getAllByText("Mark all read").at(-1)!);
    await waitFor(() => expect(markAllRead).toHaveBeenCalled());
  });

  it("mark-all failing for one account still counts the other as read", async () => {
    const reddit = {
      ...signedIn.account,
      id: buildId({
        source: "reddit",
        instance: "www.reddit.com",
        kind: "user",
        nativeId: "me",
      }),
      source: "reddit" as const,
      instance: "www.reddit.com",
    };
    for (const id of [reddit.id, signedIn.account.id])
      putAccountLedger(id, {
        seen: [],
        seeded: true,
        counts: { inbox: 4, messages: 1 },
      });
    const adapters = makeAdapters({
      reddit: {
        account: reddit,
        getInbox: async () => ({ items: [] }),
        markAllRead: jest.fn(async () => {
          throw new Error("boom");
        }),
      },
      lemmy: {
        ...signedIn,
        getInbox: async () => ({ items: [notif("1", false)] }),
        markAllRead: jest.fn(async () => {}),
      },
    });
    renderWithAdapters(<InboxScreen {...props} />, { adapters });
    await screen.findByText("notification 1");
    fireEvent.press(screen.getByLabelText("Mark all as read"));
    await screen.findByText("Mark all read across 2 accounts?");
    fireEvent.press(screen.getAllByText("Mark all read").at(-1)!);
    await waitFor(() =>
      expect(getAccountLedger(signedIn.account.id).counts).toEqual({
        inbox: 0,
        messages: 0,
      }),
    );
    expect(getAccountLedger(reddit.id).counts).toEqual({
      inbox: 4,
      messages: 1,
    });
  });

  it("filters to replies, refetching with that filter", async () => {
    const getInbox = jest.fn(async () => ({ items: [notif("1", false)] }));
    const adapters = makeAdapters({ lemmy: { ...signedIn, getInbox } });
    renderWithAdapters(<InboxScreen {...props} />, {
      adapters,
      initialScope: "lemmy",
    });
    await screen.findByText("notification 1");
    fireEvent.press(screen.getByLabelText("Replies"));
    await waitFor(() =>
      expect(getInbox).toHaveBeenCalledWith("replies", expect.anything()),
    );
  });

  it("opens the Messages screen from the header chat button", async () => {
    const adapters = makeAdapters({
      lemmy: {
        ...signedIn,
        getInbox: async () => ({ items: [notif("1", false)] }),
      },
    });
    renderWithAdapters(<InboxScreen {...props} />, {
      adapters,
      initialScope: "lemmy",
    });
    await screen.findByText("notification 1");
    fireEvent.press(screen.getByLabelText("Messages"));
    expect(mockNavigation.navigate).toHaveBeenCalledWith("Messages");
  });

  it("excludes private messages from the activity list", async () => {
    const pm = {
      ...notif("9", false),
      kind: "privateMessage" as const,
      body: { text: "a private message" },
    };
    const adapters = makeAdapters({
      lemmy: {
        ...signedIn,
        getInbox: async () => ({ items: [notif("1", false), pm] }),
      },
    });
    renderWithAdapters(<InboxScreen {...props} />, {
      adapters,
      initialScope: "lemmy",
    });
    await screen.findByText("notification 1");
    expect(screen.queryByText("a private message")).toBeNull();
  });

  // A reply notification that points at a comment in a post.
  const withTarget = (n: string, read: boolean): any => ({
    ...notif(n, read),
    contextRoute: {
      source: "lemmy",
      instance: "lemmy.world",
      kind: "comment",
      params: { id: "5", commentId: "77" },
    },
  });
  const postId = buildId({
    source: "lemmy",
    instance: "lemmy.world",
    kind: "post",
    nativeId: "5",
  });
  const commentId = buildId({
    source: "lemmy",
    instance: "lemmy.world",
    kind: "comment",
    nativeId: "77",
  });

  it("describes each row in plain language, for sight and VoiceOver", async () => {
    const adapters = makeAdapters({
      lemmy: {
        ...signedIn,
        getInbox: async () => ({
          items: [notif("1", false), { ...notif("2", true), kind: "mention" }],
        }),
      },
    });
    renderWithAdapters(<InboxScreen {...props} />, { adapters });
    await screen.findByText("notification 1");
    expect(screen.getByText("replied to you")).toBeTruthy();
    expect(screen.getByText("mentioned you")).toBeTruthy();
    expect(
      screen.getByLabelText(/^bob replied to your comment, unread,/),
    ).toBeTruthy();
    expect(screen.getByLabelText(/^bob mentioned you, /)).toBeTruthy();
    // A18: source, spoken time and the excerpt are in the label.
    const label = screen.getByLabelText(/^bob replied to your comment, unread,/)
      .props.accessibilityLabel as string;
    expect(label).toMatch(/lemmy\.world/);
    expect(label).toMatch(/ ago\. notification 1$|just now\. notification 1$/);
  });

  it("toasts with a Retry when a notification can't be opened", async () => {
    const getPost = jest.fn(async () => {
      throw new Error("gone");
    });
    const adapters = makeAdapters({
      lemmy: {
        ...signedIn,
        getInbox: async () => ({ items: [withTarget("1", true)] }),
        getPost,
        markRead: jest.fn(async () => {}),
      },
    });
    renderWithAdapters(
      <ToastProvider>
        <InboxScreen {...props} />
      </ToastProvider>,
      { adapters },
    );
    fireEvent.press(await screen.findByText("notification 1"));
    expect(
      await screen.findByText("Couldn't open — it may have been deleted"),
    ).toBeTruthy();
    expect(getPost).toHaveBeenCalledWith(postId);
  });

  it("marks a read notification unread from the long-press menu", async () => {
    const markRead = jest.fn(async () => {});
    const adapters = makeAdapters({
      lemmy: {
        ...signedIn,
        getInbox: async () => ({ items: [notif("2", true)] }),
        markRead,
      },
    });
    renderWithAdapters(<InboxScreen {...props} />, { adapters });
    await screen.findByText("notification 2");
    fireEvent(
      screen.getByLabelText(/^bob replied to your comment, (?!unread)/),
      "longPress",
    );
    fireEvent.press(await screen.findByText("Mark unread"));
    await waitFor(() =>
      expect(markRead).toHaveBeenCalledWith(notif("2", true).id, false),
    );
  });

  describe("a row Reddit can't mark unread (app API or notifications page)", () => {
    const reddit = {
      account: {
        id: buildId({
          source: "reddit",
          instance: "www.reddit.com",
          kind: "user",
          nativeId: "me",
        }),
        source: "reddit" as const,
        instance: "www.reddit.com",
        username: "me",
        isGuest: false,
      },
    };
    const row = (n: string, read: boolean): any => ({
      ...notif(n, read),
      id: buildId({
        source: "reddit",
        instance: "www.reddit.com",
        kind: "message",
        nativeId: `uuid-${n}`,
      }),
      source: "reddit",
      instance: "www.reddit.com",
      ext: { source: "reddit", markUnread: false },
    });
    const show = (items: any[], markRead = jest.fn(async () => {})) => {
      const adapters = makeAdapters({
        reddit: { ...reddit, getInbox: async () => ({ items }), markRead },
      });
      renderWithAdapters(<InboxScreen {...props} />, {
        adapters,
        initialSource: "reddit",
        initialScope: "reddit",
      });
      return markRead;
    };

    it("offers no Mark unread in its menu or its VoiceOver actions", async () => {
      show([row("2", true)]);
      await screen.findByText("notification 2");
      const label = /^bob replied to your comment, (?!unread)/;
      const actions = screen
        .getByLabelText(label)
        .props.accessibilityActions.map((a: any) => a.label);
      expect(actions).not.toContain("Mark unread");
      expect(actions).toContain("More options");
      fireEvent(screen.getByLabelText(label), "longPress");
      expect(await screen.findByText("Copy text")).toBeTruthy();
      expect(screen.queryByText("Mark unread")).toBeNull();
    });

    it("still marks it read", async () => {
      const markRead = show([row("1", false)]);
      await screen.findByText("notification 1");
      const label = /^bob replied to your comment, unread,/;
      expect(
        screen
          .getByLabelText(label)
          .props.accessibilityActions.map((a: any) => a.label),
      ).toContain("Mark read");
      fireEvent(screen.getByLabelText(label), "accessibilityAction", {
        nativeEvent: { actionName: "toggleRead" },
      });
      await waitFor(() =>
        expect(markRead).toHaveBeenCalledWith(row("1", false).id, true),
      );
    });
  });

  it("toggles read via the row's swipe action (VoiceOver custom action)", async () => {
    const markRead = jest.fn(async () => {});
    const adapters = makeAdapters({
      lemmy: {
        ...signedIn,
        getInbox: async () => ({ items: [notif("1", false)] }),
        markRead,
      },
    });
    renderWithAdapters(<InboxScreen {...props} />, { adapters });
    await screen.findByText("notification 1");
    fireEvent(
      screen.getByLabelText(/^bob replied to your comment, unread,/),
      "accessibilityAction",
      { nativeEvent: { actionName: "toggleRead" } },
    );
    await waitFor(() =>
      expect(markRead).toHaveBeenCalledWith(notif("1", false).id, true),
    );
  });

  it("replies in place, with the owning account, without opening the post", async () => {
    const submitComment = jest.fn(async () => ({}) as any);
    const adapters = makeAdapters({
      lemmy: {
        ...signedIn,
        getInbox: async () => ({ items: [withTarget("1", true)] }),
        submitComment,
        markRead: jest.fn(async () => {}),
      },
    });
    renderWithAdapters(<InboxScreen {...props} />, { adapters });
    await screen.findByText("notification 1");
    fireEvent(
      screen.getByLabelText(/^bob replied to your comment, (?!unread)/),
      "accessibilityAction",
      { nativeEvent: { actionName: "reply" } },
    );
    expect(await screen.findByText("Replying to bob")).toBeTruthy();
    fireEvent.changeText(screen.getByLabelText("Comment text"), "thanks!");
    fireEvent.press(screen.getByLabelText("Post comment"));
    await waitFor(() =>
      expect(submitComment).toHaveBeenCalledWith({
        postId,
        parentId: commentId,
        markdown: "thanks!",
      }),
    );
    expect(mockNavigation.navigate).not.toHaveBeenCalledWith(
      "Post",
      expect.anything(),
    );
    await waitFor(() =>
      expect(screen.queryByText("Replying to bob")).not.toBeOnTheScreen(),
    );
  });

  it("keeps the reply composer open with an inline error when the reply fails", async () => {
    const { NetworkError } = jest.requireActual("../../core/errors");
    const submitComment = jest.fn(async () => {
      throw new NetworkError("Lemmy: rate_limit_error", 400);
    });
    const adapters = makeAdapters({
      lemmy: {
        ...signedIn,
        getInbox: async () => ({ items: [withTarget("1", true)] }),
        submitComment,
      },
    });
    renderWithAdapters(<InboxScreen {...props} />, { adapters });
    await screen.findByText("notification 1");
    fireEvent(
      screen.getByLabelText(/^bob replied to your comment, (?!unread)/),
      "longPress",
    );
    fireEvent.press(await screen.findByText("Reply"));
    fireEvent.changeText(await screen.findByLabelText("Comment text"), "hello");
    fireEvent.press(screen.getByLabelText("Post comment"));
    expect(
      await screen.findByText("Slow down — try again in a minute"),
    ).toBeTruthy();
    expect(screen.getByText("Replying to bob")).toBeTruthy();
  });

  describe("a reply the network fails", () => {
    const { NetworkError } = jest.requireActual("../../core/errors");
    const reply = async (submitComment: () => Promise<any>) => {
      const adapters = makeAdapters({
        lemmy: {
          ...signedIn,
          getInbox: async () => ({
            items: [{ ...withTarget("1", true), subject: "The Post" }],
          }),
          getPost: async () => ({ id: postId, title: "The Post" }) as any,
          submitComment,
        },
      });
      renderWithAdapters(
        <ToastProvider>
          <InboxScreen {...props} />
        </ToastProvider>,
        { adapters },
      );
      await screen.findByText("notification 1");
      fireEvent(
        screen.getByLabelText(/^bob replied to your comment, (?!unread)/),
        "accessibilityAction",
        { nativeEvent: { actionName: "reply" } },
      );
      fireEvent.changeText(
        await screen.findByLabelText("Comment text"),
        "from the train",
      );
      fireEvent.press(screen.getByLabelText("Post comment"));
    };

    it("queues when it never got through, as it does in a thread", async () => {
      await reply(async () => {
        throw new NetworkError("Couldn't reach lemmy.world.");
      });
      expect(
        await screen.findByText("Queued — posts when you're back"),
      ).toBeTruthy();
      expect(listOutbox().map((e) => e.action)).toEqual([
        {
          kind: "comment",
          postId,
          parentId: commentId,
          markdown: "from the train",
          postTitle: "The Post",
        },
      ]);
      expect(screen.queryByText("Replying to bob")).toBeNull();
    });

    it("points at the thread when no answer came: it may have posted", async () => {
      await reply(async () => {
        throw new NetworkError("lemmy.world timed out.");
      });
      expect(
        await screen.findByText(
          /^lemmy\.world didn't answer — your reply may have posted\./,
        ),
      ).toBeTruthy();
      expect(listOutbox()).toEqual([]);
      expect(screen.queryByLabelText("Retry")).toBeNull();
      fireEvent.press(screen.getByText("Open thread"));
      await waitFor(() =>
        expect(mockNavigation.navigate).toHaveBeenCalledWith(
          "Post",
          expect.objectContaining({ focusCommentId: commentId }),
        ),
      );
    });
  });

  it("badges the Messages button with unread DMs and mentions them when caught up", async () => {
    const adapters = makeAdapters({
      lemmy: {
        ...signedIn,
        getInbox: async () => ({ items: [] }),
        getUnreadCounts: async () => ({ inbox: 0, messages: 3 }),
      },
    });
    renderWithAdapters(<InboxScreen {...props} />, { adapters });
    expect(
      await screen.findByText("No new notifications — 3 unread messages."),
    ).toBeTruthy();
    fireEvent.press(screen.getByText("Open Messages"));
    expect(mockNavigation.navigate).toHaveBeenCalledWith("Messages");
  });

  it("marking all read takes the messages count along", async () => {
    const adapters = makeAdapters({
      lemmy: {
        ...signedIn,
        getInbox: async () => ({ items: [] }),
        getUnreadCounts: async () => ({ inbox: 0, messages: 3 }),
        markAllRead: async () => {},
      },
    });
    renderWithAdapters(<InboxScreen {...props} />, { adapters });
    await screen.findByText("No new notifications — 3 unread messages.");
    fireEvent.press(screen.getByLabelText("Mark all as read"));
    await screen.findByText("Mark all read across 1 account?");
    fireEvent.press(screen.getAllByText("Mark all read").at(-1)!);
    // Once the sheet has closed, which takes as long as the machine takes.
    await waitFor(
      () => expect(screen.queryByText(/3 unread messages/)).toBeNull(),
      { timeout: 4000 },
    );
  });

  it("a count that can't be read keeps the last one known", async () => {
    putAccountLedger(signedIn.account.id, {
      seen: [],
      seeded: true,
      counts: { inbox: 0, messages: 2 },
    });
    const adapters = makeAdapters({
      lemmy: {
        ...signedIn,
        getInbox: async () => ({ items: [] }),
        getUnreadCounts: async () => {
          throw new Error("slow");
        },
      },
    });
    renderWithAdapters(<InboxScreen {...props} />, { adapters });
    expect(
      await screen.findByText("No new notifications — 2 unread messages."),
    ).toBeTruthy();
  });

  it("puts back an account's items and says so when mark-all fails there", async () => {
    const adapters = makeAdapters({
      lemmy: {
        ...signedIn,
        getInbox: async () => ({ items: [notif("1", false)] }),
        markAllRead: jest.fn(async () => {
          throw new Error("boom");
        }),
      },
    });
    renderWithAdapters(
      <ToastProvider>
        <InboxScreen {...props} />
      </ToastProvider>,
      { adapters },
    );
    await screen.findByText("notification 1");
    fireEvent.press(screen.getByLabelText("Mark all as read"));
    // The sheet's confirm row (the header button shares the title).
    await screen.findByText("Mark all read across 1 account?");
    fireEvent.press(screen.getAllByText("Mark all read").at(-1)!);
    expect(
      await screen.findByText("Couldn't mark lemmy.world read"),
    ).toBeTruthy();
    expect(
      screen.getByLabelText(/^bob replied to your comment, unread,/, {
        includeHiddenElements: true,
      }),
    ).toBeTruthy();
  });

  describe("the Unread tab", () => {
    it("asks each server for what's unread, painting what All already has", async () => {
      let answer!: (page: { items: any[] }) => void;
      const getInbox = jest.fn((view: string) =>
        view === "unread"
          ? new Promise<{ items: any[] }>((r) => (answer = r))
          : Promise.resolve({ items: [notif("1", false), notif("2", true)] }),
      );
      const adapters = makeAdapters({ lemmy: { ...signedIn, getInbox } });
      renderWithAdapters(<InboxScreen {...props} />, { adapters });
      await screen.findByText("notification 2");
      fireEvent.press(screen.getByLabelText("Unread"));
      await waitFor(() =>
        expect(getInbox).toHaveBeenCalledWith("unread", expect.anything()),
      );
      // The unread one from All is up while the server answers.
      expect(screen.getByText("notification 1")).toBeTruthy();
      expect(screen.queryByText("notification 2")).toBeNull();
      // Then an older one that never made All's first page.
      await act(async () =>
        answer({ items: [notif("1", false), notif("9", false)] }),
      );
      expect(screen.getByText("notification 9")).toBeTruthy();
    });

    it("isn't caught up while more pages are being read", async () => {
      let page2!: (page: { items: any[] }) => void;
      const getInbox = jest.fn((view: string, page: any) =>
        view !== "unread"
          ? Promise.resolve({ items: [notif("2", true)] })
          : page.cursor
            ? new Promise<{ items: any[] }>((r) => (page2 = r))
            : // A page of private messages only, with more behind it.
              Promise.resolve({ items: [], nextCursor: 2 }),
      );
      const adapters = makeAdapters({ lemmy: { ...signedIn, getInbox } });
      renderWithAdapters(<InboxScreen {...props} />, { adapters });
      await screen.findByText("notification 2");
      fireEvent.press(screen.getByLabelText("Unread"));
      await waitFor(() =>
        expect(getInbox).toHaveBeenLastCalledWith(
          "unread",
          expect.objectContaining({ cursor: 2 }),
        ),
      );
      expect(screen.queryByText("All caught up")).toBeNull();
      await act(async () => page2({ items: [] }));
      expect(screen.getByText("All caught up")).toBeTruthy();
    });

    it("stops looking after a few empty pages, and offers older ones", async () => {
      let calls = 0;
      const getInbox = jest.fn(async (view: string) =>
        view === "unread"
          ? { items: [], nextCursor: ++calls + 1 }
          : { items: [notif("2", true)] },
      );
      const adapters = makeAdapters({ lemmy: { ...signedIn, getInbox } });
      renderWithAdapters(<InboxScreen {...props} />, { adapters });
      await screen.findByText("notification 2");
      fireEvent.press(screen.getByLabelText("Unread"));
      const older = await screen.findByText("Load older notifications");
      expect(screen.getByText("Nothing recent")).toBeTruthy();
      expect(calls).toBe(1 + MAX_AUTO_CHAIN);
      await act(async () => fireEvent.press(older));
      expect(calls).toBeGreaterThan(1 + MAX_AUTO_CHAIN);
    });
  });

  it("never says caught up for an account it couldn't check", async () => {
    const { NetworkError } = jest.requireActual("../../core/errors");
    const reddit = {
      account: {
        ...signedIn.account,
        id: buildId({
          source: "reddit",
          instance: "www.reddit.com",
          kind: "user",
          nativeId: "me",
        }),
        source: "reddit" as const,
        instance: "www.reddit.com",
      },
    };
    const adapters = makeAdapters({
      lemmy: { ...signedIn, getInbox: async () => ({ items: [] }) },
      reddit: {
        ...reddit,
        getInbox: async () => {
          throw new NetworkError("Network request timed out");
        },
      },
    });
    renderWithAdapters(<InboxScreen {...props} />, { adapters });
    expect(
      await screen.findByText("Couldn't check Reddit — tap to retry"),
    ).toBeTruthy();
    expect(screen.getByText("Nothing else new")).toBeTruthy();
    expect(screen.queryByText("All caught up")).toBeNull();
  });
});
