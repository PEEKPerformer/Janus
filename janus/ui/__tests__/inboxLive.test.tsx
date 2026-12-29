/**
 * Keeping up while a screen is open: the poller's findings reach the inbox,
 * the messages list and an open conversation, and its toast only tells you
 * what the screen in front doesn't show.
 */
import React from "react";
import { AppState, Text } from "react-native";
import {
  act,
  fireEvent,
  renderHook,
  screen,
} from "@testing-library/react-native";

import {
  __resetLiveUnread,
  onInboxPoll,
  publishPoll,
  publishUnread,
  useLiveUnread,
} from "../inboxLive";
import { InboxPollerService, offScreen } from "../InboxPollerService";
import { BACK_AFTER_MS, LIVE_DM_MS } from "../useLiveConversation";
import { InboxScreen } from "../screens/InboxScreen";
import { MessagesScreen } from "../screens/MessagesScreen";
import { MessageThreadScreen } from "../screens/MessageThreadScreen";
import { ToastProvider } from "../components/Toast";
import {
  INBOX_CACHE,
  inboxKey,
  patchInboxReadState,
  unreadKey,
} from "../../app/userCaches";
import {
  __resetForegroundClock,
  noteAppState,
} from "../../app/foregroundClock";
import type { PollResult } from "../../app/notify/poller";
import type { FreshItem } from "../../app/notify/types";
import type { Notification, NotificationKind } from "../../core/model";
import { buildId, type JanusId } from "../../core/ids";
import {
  makeAdapters,
  mockNavigation,
  mockRoute,
  renderWithAdapters,
  settle,
} from "./testUtils";

const lemmyId = (kind: "user" | "message", nativeId: string) =>
  buildId({ source: "lemmy", instance: "lemmy.world", kind, nativeId });
const me = {
  account: {
    id: lemmyId("user", "me"),
    source: "lemmy" as const,
    instance: "lemmy.world",
    username: "me",
    isGuest: false,
  },
};
const bob = { id: lemmyId("user", "bob"), username: "bob", handle: "bob" };

const note = (
  n: string,
  kind: NotificationKind,
  over: Partial<Notification> = {},
): Notification => ({
  id: lemmyId("message", n),
  dedupKey: `dk-${n}` as Notification["dedupKey"],
  source: "lemmy",
  instance: "lemmy.world",
  kind,
  read: false,
  createdAt: Date.now(),
  author: bob,
  body: { text: `text ${n}` },
  ext: { source: "lemmy", apId: "x", local: true },
  ...over,
});
const poll = (items: Notification[]): PollResult => ({
  at: Date.now(),
  fresh: [],
  unread: { inbox: items.length, messages: 0 },
  accounts: [
    {
      accountId: me.account.id,
      accountLabel: "me@lemmy.world",
      counts: { inbox: items.length, messages: 0 },
      items,
      fresh: [],
    },
  ],
});
const dm = (n: string, text: string, fromMe: boolean, at: number): any => ({
  id: lemmyId("message", n),
  dedupKey: `dk-${n}`,
  source: "lemmy",
  instance: "lemmy.world",
  read: fromMe,
  createdAt: at,
  from: fromMe ? { ...bob, id: me.account.id } : bob,
  to: fromMe ? bob : { ...bob, id: me.account.id },
  body: { text },
  fromMe,
});

afterEach(() => {
  __resetLiveUnread();
  __resetForegroundClock();
  mockNavigation.navigate.mockClear();
});

/** What iOS tells the screens' own listeners. */
const appState = (...states: string[]) => {
  const { calls } = (AppState.addEventListener as jest.Mock).mock;
  for (const state of states)
    for (const [event, fn] of calls) if (event === "change") fn(state);
};
/** Off to another app and back. */
const leaveAndReturn = () => {
  noteAppState("background");
  noteAppState("active");
};

describe("the poller's toast", () => {
  const fresh = (item: Notification): FreshItem => ({
    accountId: me.account.id,
    accountLabel: "me@lemmy.world",
    kind: item.kind === "privateMessage" ? "messages" : "replies",
    item,
  });
  const reply = fresh(note("1", "commentReply"));
  const fromBob = fresh(note("2", "privateMessage"));
  const fromAmy = fresh(
    note("3", "privateMessage", {
      author: { ...bob, id: lemmyId("user", "amy") },
    }),
  );
  const all = [reply, fromBob, fromAmy];

  it("leaves out only what the screen in front lists", () => {
    expect(offScreen(all, { name: "Home" })).toEqual(all);
    expect(offScreen(all, { name: "Inbox" })).toEqual([fromBob, fromAmy]);
    expect(offScreen(all, { name: "Messages" })).toEqual([reply]);
    expect(
      offScreen(all, {
        name: "MessageThread",
        params: { correspondentId: bob.id },
      }),
    ).toEqual([reply, fromAmy]);
  });
});

it("the polled unread total follows what you read in Janus", () => {
  const key = unreadKey([me.account.id]);
  const { result } = renderHook(() => useLiveUnread(key));
  act(() => publishUnread({ key, total: 4, at: 1 }));
  act(() =>
    patchInboxReadState(["x"], true, -1, { accounts: [me.account.id] }),
  );
  expect(result.current?.total).toBe(3);
  // Another account's reading isn't this one's.
  act(() =>
    patchInboxReadState(["y"], true, -1, {
      accounts: [lemmyId("user", "other")],
    }),
  );
  expect(result.current?.total).toBe(3);
  act(() => patchInboxReadState("all", true, "zero"));
  expect(result.current?.total).toBe(0);
});

it("an open inbox takes what the poller found, without asking again", async () => {
  const getInbox = jest.fn(async () => ({
    items: [note("1", "commentReply", { read: true, createdAt: 1000 })],
  }));
  const adapters = makeAdapters({ lemmy: { ...me, getInbox } });
  renderWithAdapters(
    <InboxScreen
      navigation={mockNavigation as any}
      route={mockRoute(undefined) as any}
    />,
    { adapters },
  );
  await screen.findByText("text 1");
  await act(async () =>
    publishPoll(poll([note("2", "mention"), note("3", "privateMessage")])),
  );
  expect(screen.getByText("text 2")).toBeTruthy();
  // Messages have their own screen.
  expect(screen.queryByText("text 3")).toBeNull();
  // The same reply from another Reddit route: other id, same key.
  await act(async () =>
    publishPoll(
      poll([
        note("2b", "mention", {
          dedupKey: "dk-2" as Notification["dedupKey"],
          body: { text: "text 2" },
        }),
      ]),
    ),
  );
  expect(screen.getAllByText("text 2")).toHaveLength(1);
  expect(getInbox).toHaveBeenCalledTimes(1);
});

it("an open tab that doesn't list a new one says so, with a way to it", async () => {
  const reply = note("2", "commentReply");
  const adapters = makeAdapters({
    lemmy: {
      ...me,
      getInbox: async (view: string) => ({
        items: view === "activity" ? [reply] : [],
      }),
    } as object,
  });
  renderWithAdapters(
    <ToastProvider>
      <InboxScreen
        navigation={mockNavigation as any}
        route={mockRoute(undefined) as any}
      />
    </ToastProvider>,
    { adapters },
  );
  await settle();
  const polled = (item: Notification, kind: FreshItem["kind"]) => ({
    ...poll([item]),
    fresh: [
      {
        accountId: me.account.id,
        accountLabel: "me@lemmy.world",
        kind,
        item,
      },
    ],
  });
  fireEvent.press(screen.getByLabelText("Replies"));
  await settle();
  // This tab lists it.
  await act(async () => publishPoll(polled(reply, "replies")));
  expect(screen.getByText("text 2")).toBeTruthy();
  expect(screen.queryByText("1 new reply")).toBeNull();

  fireEvent.press(screen.getByLabelText("Mentions"));
  await settle();
  // The poller's own toast has this one.
  await act(async () =>
    publishPoll(polled(note("3", "privateMessage"), "messages")),
  );
  expect(screen.queryByText("Show")).toBeNull();
  await act(async () => publishPoll(polled(reply, "replies")));
  expect(screen.queryByText("text 2")).toBeNull();
  expect(screen.getByText("1 new reply")).toBeTruthy();
  await act(async () => fireEvent.press(screen.getByText("Show")));
  expect(screen.getByText("text 2")).toBeTruthy();
});

it("what you read stays read on disk when a poll brings someone else's", async () => {
  const redditId = buildId({
    source: "reddit",
    instance: "www.reddit.com",
    kind: "user",
    nativeId: "me",
  });
  const mine = note("1", "commentReply", { createdAt: 1000 });
  const lemmyMarkRead = jest.fn(async () => {});
  const adapters = makeAdapters({
    lemmy: {
      ...me,
      getInbox: async () => ({ items: [mine] }),
      markRead: lemmyMarkRead,
    },
    reddit: {
      account: {
        ...me.account,
        id: redditId,
        source: "reddit",
        instance: "www.reddit.com",
      },
      getInbox: async () => ({ items: [] }),
    },
  });
  renderWithAdapters(
    <InboxScreen
      navigation={mockNavigation as any}
      route={mockRoute(undefined) as any}
    />,
    { adapters },
  );
  fireEvent(
    await screen.findByLabelText(/^bob replied to your comment, unread/),
    "accessibilityAction",
    { nativeEvent: { actionName: "toggleRead" } },
  );
  await settle();
  expect(lemmyMarkRead).toHaveBeenCalledWith(mine.id, true);
  // Lemmy has nothing unread now, so only Reddit's page was read.
  await act(async () =>
    publishPoll(poll([note("2", "mention", { source: "reddit" })])),
  );
  const saved = INBOX_CACHE.read<{ items: Notification[] }>(
    inboxKey([redditId, me.account.id], "all"),
    Date.now(),
    Number.MAX_SAFE_INTEGER,
  )!.value.items;
  expect(saved.map((n) => [n.body.text, n.read])).toEqual([
    ["text 2", false],
    ["text 1", true],
  ]);
});

describe("Messages", () => {
  const convo = (last: any, unreadCount: number): any => ({
    id: bob.id,
    source: "lemmy",
    instance: "lemmy.world",
    correspondent: bob,
    lastMessage: last,
    unreadCount,
  });

  it("a conversation you opened is read, and catches up when you're back", async () => {
    let focus!: () => void;
    const navigation = {
      ...mockNavigation,
      navigate: jest.fn(),
      addListener: jest.fn((event: string, fn: () => void) => {
        if (event === "focus") focus = fn;
        return () => {};
      }),
    };
    let last = dm("1", "are you there", false, 1000);
    const getConversations = jest.fn(async () => ({
      items: [convo(last, last.fromMe ? 0 : 1)],
    }));
    const adapters = makeAdapters({ lemmy: { ...me, getConversations } });
    renderWithAdapters(
      <MessagesScreen
        navigation={navigation as any}
        route={mockRoute(undefined) as any}
      />,
      { adapters },
    );
    await screen.findByText("are you there");
    const row = /^Conversation with bob/;
    expect(screen.getByLabelText(row).props.accessibilityLabel).toContain(
      "1 unread",
    );
    // Focus alone costs nothing.
    await act(async () => focus());
    expect(getConversations).toHaveBeenCalledTimes(1);

    fireEvent.press(screen.getByLabelText(row));
    expect(screen.getByLabelText(row).props.accessibilityLabel).not.toContain(
      "unread",
    );
    last = dm("2", "yes, here", true, 2000);
    await act(async () => focus());
    expect(screen.getByText("You: yes, here")).toBeTruthy();
    expect(getConversations).toHaveBeenCalledTimes(2);
  });

  it("asks again when the poller saw a newer message", async () => {
    let last = dm("1", "first", false, 1000);
    const getConversations = jest.fn(async () => ({
      items: [convo(last, 1)],
    }));
    const adapters = makeAdapters({ lemmy: { ...me, getConversations } });
    renderWithAdapters(
      <MessagesScreen
        navigation={mockNavigation as any}
        route={mockRoute(undefined) as any}
      />,
      { adapters },
    );
    await screen.findByText("first");
    // One it already shows.
    await act(async () =>
      publishPoll(poll([note("1", "privateMessage", { createdAt: 1000 })])),
    );
    expect(getConversations).toHaveBeenCalledTimes(1);
    last = dm("2", "second", false, 2000);
    await act(async () =>
      publishPoll(poll([note("2", "privateMessage", { createdAt: 2000 })])),
    );
    expect(screen.getByText("second")).toBeTruthy();
  });
});

it("what the lists ask by themselves waits behind what you ask for", async () => {
  const asked: string[] = [];
  const last = dm("1", "first", false, 1000);
  const adapters = makeAdapters({
    lemmy: {
      ...me,
      // Reddit's reads await their session first, so only a tagged adapter
      // (not runAtPriority around the call) gets the priority across.
      withPriority: (priority: string) => ({
        getConversations: async () => {
          asked.push(`messages ${priority}`);
          return {
            items: [
              {
                id: bob.id,
                source: "lemmy",
                instance: "lemmy.world",
                correspondent: bob,
                lastMessage: last,
                unreadCount: 1,
              },
            ],
          };
        },
        getInbox: async () => {
          asked.push(`inbox ${priority}`);
          return { items: [note("1", "commentReply")] };
        },
      }),
    } as object,
  });
  const nav = {
    navigation: mockNavigation as any,
    route: mockRoute(undefined) as any,
  };
  const open = async (screenOf: React.ReactElement) => {
    const { unmount } = renderWithAdapters(screenOf, { adapters });
    await settle();
    return unmount;
  };
  (await open(<InboxScreen {...nav} />))();
  (await open(<MessagesScreen {...nav} />))();
  expect(asked).toEqual(["inbox interactive", "messages interactive"]);
  // The second time they're painted from disk and read again behind that.
  asked.length = 0;
  (await open(<InboxScreen {...nav} />))();
  await open(<MessagesScreen {...nav} />);
  expect(asked).toEqual(["inbox visible", "messages visible"]);
  // The poller saw a newer message.
  asked.length = 0;
  await act(async () => publishPoll(poll([note("2", "privateMessage")])));
  expect(asked).toEqual(["messages visible"]);
});

describe("the poller", () => {
  const { currentState } = AppState;
  const setState = (s: unknown) =>
    ((AppState as { currentState: unknown }).currentState = s);
  afterEach(() => void setState(currentState));

  it("asks when you come back to the app, not after Control Center", async () => {
    setState("active");
    const getUnreadCounts = jest.fn(async () => ({ inbox: 0, messages: 0 }));
    renderWithAdapters(
      <InboxPollerService navRef={{ isReady: () => false } as any}>
        <Text>app</Text>
      </InboxPollerService>,
      { adapters: makeAdapters({ lemmy: { ...me, getUnreadCounts } }) },
    );
    await act(async () => appState("inactive", "active"));
    expect(getUnreadCounts).not.toHaveBeenCalled();
    await act(async () => leaveAndReturn());
    expect(getUnreadCounts).toHaveBeenCalledTimes(1);
  });
});

describe("an open conversation", () => {
  const show = (over: object, navigation: object = mockNavigation) => {
    const adapters = makeAdapters({
      lemmy: { ...me, markRead: jest.fn(async () => {}), ...over },
    });
    renderWithAdapters(
      <ToastProvider>
        <MessageThreadScreen
          navigation={navigation as any}
          route={
            mockRoute({
              correspondentId: bob.id,
              source: "lemmy",
              instance: "lemmy.world",
              handle: "bob",
            }) as any
          }
        />
      </ToastProvider>,
      { adapters },
    );
  };
  afterEach(() => jest.useRealTimers());

  it("shows their answer without leaving, and keeps older messages", async () => {
    jest.useFakeTimers();
    let items = [dm("1", "question", true, 1000)];
    const getMessageThread = jest.fn(async () => ({ items }));
    const markRead = jest.fn(async () => {});
    show({ getMessageThread, markRead });
    await act(async () => {});
    expect(screen.getByText("question")).toBeTruthy();
    items = [dm("2", "answer", false, 2000)];
    await act(async () => {
      await jest.advanceTimersByTimeAsync(LIVE_DM_MS.lemmy + 10);
    });
    expect(screen.getByText("answer")).toBeTruthy();
    expect(screen.getByText("question")).toBeTruthy();
    expect(markRead).toHaveBeenCalledWith(lemmyId("message", "2"), true);
    expect(
      (globalThis as { __announcements?: string[] }).__announcements,
    ).toContain("New message from bob: answer");
  });

  it("coming back asks only when it wasn't read moments ago", async () => {
    jest.useFakeTimers();
    let focus!: () => void;
    const getMessageThread = jest.fn(async () => ({
      items: [dm("1", "question", true, 1000)],
    }));
    show(
      { getMessageThread },
      {
        ...mockNavigation,
        addListener: jest.fn((event: string, fn: () => void) => {
          if (event === "focus") focus = fn;
          return () => {};
        }),
      },
    );
    await act(async () => {});
    const wait = (ms: number) =>
      act(async () => {
        await jest.advanceTimersByTimeAsync(ms);
      });
    // Just opened: a glance at another app or screen has nothing to catch up on.
    await act(async () => {
      focus();
      leaveAndReturn();
    });
    expect(getMessageThread).toHaveBeenCalledTimes(1);
    await wait(BACK_AFTER_MS);
    // Control Center, down and up.
    await act(async () => appState("inactive", "active"));
    expect(getMessageThread).toHaveBeenCalledTimes(1);
    await act(async () => leaveAndReturn());
    expect(getMessageThread).toHaveBeenCalledTimes(2);
    // The timer waits its full time from that answer.
    await wait(LIVE_DM_MS.lemmy - 10);
    expect(getMessageThread).toHaveBeenCalledTimes(2);
    await wait(20);
    expect(getMessageThread).toHaveBeenCalledTimes(3);
  });

  it("asks when the poller saw one from them, not from someone else", async () => {
    let items = [dm("1", "question", true, 1000)];
    const getMessageThread = jest.fn(async () => ({ items }));
    show({ getMessageThread });
    await screen.findByText("question");
    await act(async () =>
      publishPoll(
        poll([
          note("9", "privateMessage", {
            author: { ...bob, id: lemmyId("user", "amy") as JanusId },
          }),
        ]),
      ),
    );
    expect(getMessageThread).toHaveBeenCalledTimes(1);
    items = [...items, dm("2", "answer", false, 2000)];
    await act(async () => publishPoll(poll([note("2", "privateMessage")])));
    expect(screen.getByText("answer")).toBeTruthy();
  });

  it("the header checks on demand, and says when there's nothing", async () => {
    show({
      getMessageThread: async () => ({
        items: [dm("1", "question", true, 1000)],
      }),
    });
    await screen.findByText("question");
    fireEvent.press(screen.getByLabelText("Check for new messages"));
    await settle();
    expect(screen.getByText("No new messages")).toBeTruthy();
  });

  it("the header's check doesn't wait behind a timed one held back", async () => {
    jest.useFakeTimers();
    const history = async () => ({ items: [dm("1", "question", true, 1000)] });
    // A low budget: what runs in the background isn't sent for now.
    const background = jest.fn(() => new Promise<any>(() => {}));
    const interactive = jest.fn(async () => ({
      items: [dm("2", "answer", false, 2000)],
    }));
    show({
      getMessageThread: history,
      withPriority: (priority: string) => ({
        getMessageThread: priority === "background" ? background : interactive,
      }),
    });
    await act(async () => {});
    await act(async () => {
      await jest.advanceTimersByTimeAsync(LIVE_DM_MS.lemmy + 10);
    });
    expect(background).toHaveBeenCalledTimes(1);
    await act(async () =>
      fireEvent.press(screen.getByLabelText("Check for new messages")),
    );
    expect(interactive).toHaveBeenCalledTimes(1);
    expect(screen.getByText("answer")).toBeTruthy();
  });
});

it("poll listeners unsubscribe", () => {
  const heard = jest.fn();
  onInboxPoll(heard)();
  publishPoll(poll([]));
  expect(heard).not.toHaveBeenCalled();
});
