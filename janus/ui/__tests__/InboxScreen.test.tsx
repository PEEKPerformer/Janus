import React from "react";
import { StyleSheet } from "react-native";
import { act, screen, fireEvent, waitFor } from "@testing-library/react-native";
import { State, type PanGesture } from "react-native-gesture-handler";
import {
  fireGestureHandler,
  getByGestureTestId,
} from "react-native-gesture-handler/jest-utils";
import { InboxScreen } from "../screens/InboxScreen";
import { ToastProvider } from "../components/Toast";
import {
  renderWithAdapters,
  makeAdapters,
  mockNavigation,
  mockRoute,
} from "./testUtils";
import { buildId } from "../../core/ids";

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
    expect(screen.getByText("replied to your comment")).toBeTruthy();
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

  describe("dragging a row", () => {
    const mount = async () => {
      const markRead = jest.fn(async () => {});
      renderWithAdapters(<InboxScreen {...props} />, {
        adapters: makeAdapters({
          lemmy: {
            ...signedIn,
            getInbox: async () => ({ items: [notif("1", false)] }),
            markRead,
          },
        }),
      });
      await screen.findByText("notification 1");
      return markRead;
    };

    it("marks it read on letting go, not when the system cuts the drag short", async () => {
      const markRead = await mount();
      const release = (state: typeof State.END | typeof State.CANCELLED) =>
        act(() =>
          fireGestureHandler(getByGestureTestId("inbox-swipe"), [
            { state: State.BEGAN, translationX: 0 },
            { state: State.ACTIVE, translationX: 80 },
            { translationX: 80 },
            { state, translationX: 80 },
          ]),
        );
      release(State.CANCELLED);
      expect(markRead).not.toHaveBeenCalled();
      release(State.END);
      await waitFor(() =>
        expect(markRead).toHaveBeenCalledWith(notif("1", false).id, true),
      );
    });

    it("lights up once letting go would do it, and leaves the edge to swipe back", async () => {
      await mount();
      const fill = () =>
        StyleSheet.flatten(
          screen.getByTestId("inbox-swipe-backing", {
            includeHiddenElements: true,
          }).props.style,
        ).backgroundColor;
      const pan = getByGestureTestId("inbox-swipe") as PanGesture;
      expect(pan.config.hitSlop).toEqual({ left: -32 });
      const atRest = fill();
      act(() => pan.handlers.onUpdate!({ translationX: 40 } as never));
      expect(fill()).toBe(atRest);
      act(() => pan.handlers.onUpdate!({ translationX: 80 } as never));
      expect(fill()).not.toBe(atRest);
    });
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
});
