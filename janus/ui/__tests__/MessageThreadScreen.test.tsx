import React from "react";
import { StyleSheet } from "react-native";
import { act, screen, fireEvent, waitFor } from "@testing-library/react-native";
import {
  MessageThreadScreen,
  echoedLocalIds,
} from "../screens/MessageThreadScreen";
import {
  renderWithAdapters,
  makeAdapters,
  mockNavigation,
  mockRoute,
} from "./testUtils";
import { ToastProvider } from "../components/Toast";
import { buildId } from "../../core/ids";
import {
  addFailedMessage,
  draftKeys,
  writeCommentDraft,
  peekCommentDraft,
  getFailedMessages,
} from "../../app/drafts";

const corr = buildId({
  source: "lemmy",
  instance: "lemmy.world",
  kind: "user",
  nativeId: "bob",
});

const dm = (id: string, text: string, fromMe: boolean): any => ({
  id: buildId({
    source: "lemmy",
    instance: "lemmy.world",
    kind: "message",
    nativeId: id,
  }),
  dedupKey: `dk-${id}`,
  source: "lemmy",
  instance: "lemmy.world",
  read: true,
  createdAt: 1700000000000,
  from: { id: corr, username: "bob", handle: "bob" },
  to: { id: corr, username: "bob", handle: "bob" },
  body: { text },
  fromMe,
});

const props = {
  navigation: mockNavigation as any,
  route: mockRoute({
    correspondentId: corr,
    source: "lemmy",
    instance: "lemmy.world",
    handle: "bob",
  }) as any,
};

describe("MessageThreadScreen", () => {
  it("renders the thread and sends an optimistic reply", async () => {
    const sendMessage = jest.fn(async () => {});
    const adapters = makeAdapters({
      lemmy: {
        account: {
          id: buildId({
            source: "lemmy",
            instance: "lemmy.world",
            kind: "user",
            nativeId: "me",
          }),
          source: "lemmy",
          instance: "lemmy.world",
          username: "me",
          isGuest: false,
        },
        getMessageThread: async () => ({
          items: [dm("pm:1", "hi there", false)],
        }),
        sendMessage,
      },
    });
    renderWithAdapters(<MessageThreadScreen {...props} />, {
      adapters,
      initialScope: "lemmy",
    });

    expect(await screen.findByText("hi there")).toBeTruthy();

    fireEvent.changeText(screen.getByLabelText("Message text"), "hello back");
    fireEvent.press(screen.getByLabelText("Send message"));

    await waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith({
        to: corr,
        markdown: "hello back",
      }),
    );
    expect(await screen.findByText("hello back")).toBeTruthy();
  });

  const me = {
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

  it("shows a sending bubble at once, then a failed one that retries on tap", async () => {
    let fail = true;
    const sendMessage = jest.fn(
      () =>
        new Promise<void>((resolve, reject) =>
          setTimeout(() => (fail ? reject(new Error("x")) : resolve()), 20),
        ),
    );
    const adapters = makeAdapters({
      lemmy: {
        ...me,
        getMessageThread: async () => ({ items: [] }),
        sendMessage,
      },
    });
    renderWithAdapters(<MessageThreadScreen {...props} />, { adapters });
    fireEvent.changeText(
      await screen.findByLabelText("Message text"),
      "are you there",
    );
    fireEvent.press(screen.getByLabelText("Send message"));
    // Instant bubble, marked as sending, input cleared.
    expect(screen.getByText("are you there")).toBeTruthy();
    expect(screen.getByText("Sending…")).toBeTruthy();
    expect(screen.getByLabelText("Message text").props.value).toBe("");

    expect(
      await screen.findByText("Not delivered · Tap to retry"),
    ).toBeTruthy();
    // The failed bubble says so, and offers retry as a custom action.
    const failed = screen.getByLabelText(
      /^You, .*: are you there\. Not delivered$/,
    );
    expect(
      failed.props.accessibilityActions.map((a: { name: string }) => a.name),
    ).toContain("Retry sending");
    fail = false;
    fireEvent.press(screen.getByText("Not delivered · Tap to retry"));
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(
        screen.queryByText("Not delivered · Tap to retry"),
      ).not.toBeOnTheScreen(),
    );
    expect(screen.getByText("are you there")).toBeTruthy();
  });

  it("says a send failed above the message box, not over it", async () => {
    const adapters = makeAdapters({
      lemmy: {
        ...me,
        getMessageThread: async () => ({ items: [] }),
        sendMessage: async () => {
          throw new Error("x");
        },
      },
    });
    renderWithAdapters(
      <ToastProvider>
        <MessageThreadScreen {...props} />
      </ToastProvider>,
      { adapters },
    );
    const input = await screen.findByLabelText("Message text");
    fireEvent(screen.getByTestId("dm-composer"), "layout", {
      nativeEvent: { layout: { height: 104 } },
    });
    fireEvent.changeText(input, "are you there");
    fireEvent.press(screen.getByLabelText("Send message"));
    const layer = await screen.findByTestId("toast-layer");
    expect(StyleSheet.flatten(layer.props.style).bottom).toBeGreaterThanOrEqual(
      104,
    );
  });

  it("labels bubbles with sender and time, with menu actions (A17)", async () => {
    const adapters = makeAdapters({
      lemmy: {
        ...me,
        getMessageThread: async () => ({
          items: [dm("pm:1", "**hi** there", false), dm("pm:2", "yo", true)],
        }),
      },
    });
    renderWithAdapters(<MessageThreadScreen {...props} />, { adapters });
    const theirs = await screen.findByLabelText(/^bob, .+ ago: hi there$/);
    expect(screen.getByLabelText(/^You, .+ ago: yo$/)).toBeTruthy();
    expect(theirs.props.accessibilityHint).toBeUndefined();
    // VoiceOver speaks the native action name, so it is the label.
    expect(
      theirs.props.accessibilityActions.map((a: { name: string }) => a.name),
    ).toEqual(["Copy", "More options"]);
    fireEvent(theirs, "accessibilityAction", {
      nativeEvent: { actionName: "menu" },
    });
    expect(await screen.findByText("Select text")).toBeTruthy();
  });

  it("announces a sent message", async () => {
    const sendMessage = jest.fn(async () => {});
    const adapters = makeAdapters({
      lemmy: {
        ...me,
        getMessageThread: async () => ({ items: [] }),
        sendMessage,
      },
    });
    renderWithAdapters(<MessageThreadScreen {...props} />, { adapters });
    fireEvent.changeText(await screen.findByLabelText("Message text"), "hey");
    fireEvent.press(screen.getByLabelText("Send message"));
    await waitFor(() =>
      expect(
        (globalThis as { __announcements?: string[] }).__announcements,
      ).toContain("Message sent"),
    );
  });

  it("marks received unread messages read when the thread opens", async () => {
    const markRead = jest.fn(async () => {});
    const unread = { ...dm("pm:7", "ping", false), read: false };
    const mine = { ...dm("pm:8", "pong", true), read: false };
    const adapters = makeAdapters({
      lemmy: {
        ...me,
        getMessageThread: async () => ({ items: [unread, mine] }),
        markRead,
      },
    });
    renderWithAdapters(<MessageThreadScreen {...props} />, { adapters });
    await screen.findByText("ping");
    await waitFor(() => expect(markRead).toHaveBeenCalledWith(unread.id, true));
    expect(markRead).toHaveBeenCalledTimes(1);
  });

  it("restores and keeps a per-conversation draft", async () => {
    const key = draftKeys.dm("lemmy", "lemmy.world", corr);
    writeCommentDraft(key, "half typed");
    const sendMessage = jest.fn(async () => {});
    const adapters = makeAdapters({
      lemmy: {
        ...me,
        getMessageThread: async () => ({ items: [] }),
        sendMessage,
      },
    });
    renderWithAdapters(<MessageThreadScreen {...props} />, { adapters });
    await waitFor(() =>
      expect(screen.getByLabelText("Message text").props.value).toBe(
        "half typed",
      ),
    );
    fireEvent.press(screen.getByLabelText("Send message"));
    await waitFor(() => expect(sendMessage).toHaveBeenCalled());
    expect(peekCommentDraft(key)).toBeUndefined();
  });

  it("says which account is sending", async () => {
    const adapters = makeAdapters({
      lemmy: { ...me, getMessageThread: async () => ({ items: [] }) },
    });
    renderWithAdapters(<MessageThreadScreen {...props} />, { adapters });
    const input = await screen.findByLabelText("Message text");
    // Said once, by the pill — not again in a wrapping placeholder.
    expect(input.props.placeholder).toBe("Message");
    expect(screen.getByLabelText("as me on lemmy.world")).toBeTruthy();
  });

  it("a failed send survives leaving the thread (review #5)", async () => {
    const key = draftKeys.dm("lemmy", "lemmy.world", corr);
    const sendMessage = jest.fn(async (): Promise<void> => {
      throw new Error("rate limited");
    });
    const adapters = makeAdapters({
      lemmy: {
        ...me,
        getMessageThread: async () => ({ items: [] }),
        sendMessage,
      },
    });
    const first = renderWithAdapters(<MessageThreadScreen {...props} />, {
      adapters,
    });
    fireEvent.changeText(
      await screen.findByLabelText("Message text"),
      "don't lose me",
    );
    fireEvent.press(screen.getByLabelText("Send message"));
    expect(
      await screen.findByText("Not delivered · Tap to retry"),
    ).toBeTruthy();
    expect(getFailedMessages(key).map((m) => m.text)).toEqual([
      "don't lose me",
    ]);
    first.unmount(); // back out of the thread

    renderWithAdapters(<MessageThreadScreen {...props} />, { adapters });
    expect(await screen.findByText("don't lose me")).toBeTruthy();
    expect(screen.getByText("Not delivered · Tap to retry")).toBeTruthy();
    // A successful retry forgets it.
    sendMessage.mockImplementation(async () => {});
    fireEvent.press(screen.getByText("Not delivered · Tap to retry"));
    await waitFor(() => expect(getFailedMessages(key)).toEqual([]));
  });

  it("one that got no answer may have been sent: a tap never resends it", async () => {
    const { NetworkError } = jest.requireActual("../../core/errors");
    const key = draftKeys.dm("lemmy", "lemmy.world", corr);
    const sendMessage = jest.fn(async (): Promise<void> => {
      throw new NetworkError("lemmy.world timed out.");
    });
    const history = jest.fn(
      async (): Promise<{ items: any[] }> => ({
        items: [],
      }),
    );
    const adapters = makeAdapters({
      lemmy: { ...me, getMessageThread: history, sendMessage },
    });
    const first = renderWithAdapters(<MessageThreadScreen {...props} />, {
      adapters,
    });
    fireEvent.changeText(await screen.findByLabelText("Message text"), "hey");
    fireEvent.press(screen.getByLabelText("Send message"));
    const note = await screen.findByText(
      "May have been sent · Tap for options",
      { includeHiddenElements: true },
    );
    expect(screen.queryByText("Not delivered · Tap to retry")).toBeNull();
    fireEvent.press(note);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    // Sending it again is there, as a choice.
    expect(await screen.findByText("Send again")).toBeTruthy();
    first.unmount();

    // Back later: the server has it, so the kept copy is gone for good.
    history.mockResolvedValue({
      items: [{ ...dm("pm:77", "hey", true), createdAt: Date.now() }],
    });
    renderWithAdapters(<MessageThreadScreen {...props} />, { adapters });
    await waitFor(() => expect(getFailedMessages(key)).toEqual([]));
    expect(screen.getAllByText("hey")).toHaveLength(1);
    expect(screen.queryByText(/May have been sent/)).toBeNull();
  });

  it.each([
    ["a failed one", false],
    ["one that may have been sent", true],
  ])("sending %s again later shows it once", async (_which, maybeSent) => {
    // Written ten minutes ago, on an earlier visit.
    addFailedMessage(draftKeys.dm("lemmy", "lemmy.world", corr), {
      id: "local:old",
      text: "still on for today?",
      ts: Date.now() - 10 * 60_000,
      maybeSent,
    });
    const onServer: any[] = [
      { ...dm("pm:1", "see you", false), createdAt: Date.now() - 5 * 60_000 },
    ];
    const sendMessage = jest.fn(async () => {
      onServer.push({
        ...dm("pm:2", "still on for today?", true),
        createdAt: Date.now(),
      });
    });
    const adapters = makeAdapters({
      lemmy: {
        ...me,
        getMessageThread: async () => ({ items: [...onServer] }),
        sendMessage,
      },
    });
    renderWithAdapters(<MessageThreadScreen {...props} />, { adapters });
    await screen.findByText("see you");
    if (maybeSent) {
      fireEvent.press(
        screen.getByText("May have been sent · Tap for options", {
          includeHiddenElements: true,
        }),
      );
      fireEvent.press(await screen.findByText("Send again"));
    } else fireEvent.press(screen.getByText("Not delivered · Tap to retry"));
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    // The server's copy arrives, stamped when it was sent.
    fireEvent.press(await screen.findByLabelText("Check for new messages"));
    await waitFor(() =>
      expect(
        screen.getByTestId(`dm-bubble-${onServer[1].id}`),
      ).toBeOnTheScreen(),
    );
    expect(screen.getAllByText("still on for today?")).toHaveLength(1);
  });
});

describe("Lemmy DM paging (plausible)", () => {
  it("pages past newest pages that hold none of this conversation", async () => {
    const getMessageThread = jest.fn(async (_who: unknown, page: any) =>
      page.cursor === 3
        ? { items: [dm("pm:40", "finally, bob", false)] }
        : { items: [], nextCursor: (page.cursor ?? 1) + 1 },
    );
    const adapters = makeAdapters({
      lemmy: {
        account: {
          id: corr,
          source: "lemmy",
          instance: "lemmy.world",
          username: "me",
          isGuest: false,
        },
        getMessageThread,
      } as any,
    });
    renderWithAdapters(<MessageThreadScreen {...props} />, { adapters });
    expect(await screen.findByText("finally, bob")).toBeTruthy();
    expect(getMessageThread).toHaveBeenCalledTimes(3);
  });

  it("someone you've never written to: an empty conversation, not a skeleton that never ends", async () => {
    let pages = 0;
    const getMessageThread = jest.fn(async () => ({
      items: [],
      nextCursor: ++pages + 1,
    }));
    const adapters = makeAdapters({ lemmy: { getMessageThread } as any });
    renderWithAdapters(<MessageThreadScreen {...props} />, { adapters });
    expect(screen.getByTestId("skeleton-row")).toBeOnTheScreen();
    await waitFor(() =>
      expect(screen.queryByTestId("skeleton-row")).not.toBeOnTheScreen(),
    );
    // The first page, and the eight it turns by itself.
    expect(getMessageThread).toHaveBeenCalledTimes(9);
  });
});

describe("MessageThreadScreen: arrivals vs history (review-wave34 #1)", () => {
  const spoken = () =>
    (globalThis as { __announcements?: string[] }).__announcements ?? [];
  const at = (m: any, createdAt: number) => ({ ...m, createdAt });

  it("paging in OLDER history is not announced as a new message", async () => {
    const getMessageThread = jest.fn(async (_who: unknown, page: any) =>
      page.cursor === 2
        ? { items: [at(dm("pm:old", "from last year", false), 1000)] }
        : {
            items: [at(dm("pm:new", "latest from bob", false), 5000)],
            nextCursor: 2,
          },
    );
    const adapters = makeAdapters({
      lemmy: { getMessageThread } as any,
    });
    renderWithAdapters(<MessageThreadScreen {...props} />, { adapters });
    expect(await screen.findByText("latest from bob")).toBeTruthy();
    // Scrolling to the top pages in the older message.
    const list = screen.UNSAFE_root.find(
      (n: { props: Record<string, any> }) =>
        typeof n.props.onStartReached === "function",
    );
    await act(async () => {
      list.props.onStartReached();
    });
    expect(await screen.findByText("from last year")).toBeTruthy();
    expect(spoken().some((m) => m.startsWith("New message from"))).toBe(false);
  });
});

describe("DM echo dedupe (review #12)", () => {
  const local = (id: string, text: string, seen: string[]): any => ({
    msg: { ...dm(id, text, true), id },
    status: "sent",
    seen: new Set(seen),
  });

  it("an earlier identical message doesn't hide the new bubble", () => {
    const earlier = dm("pm:1", "ok", true);
    // "ok" sent again while the earlier "ok" was already loaded.
    expect(
      echoedLocalIds([earlier], [local("local:1", "ok", [earlier.id])]).size,
    ).toBe(0);
    // Its own server copy arrives: now it's echoed.
    const echo = dm("pm:2", "ok", true);
    expect([
      ...echoedLocalIds(
        [earlier, echo],
        [local("local:1", "ok", [earlier.id])],
      ),
    ]).toEqual(["local:1"]);
  });

  it("one server copy echoes one local bubble", () => {
    const echo = dm("pm:2", "ok", true);
    const out = echoedLocalIds(
      [echo],
      [local("local:1", "ok", []), local("local:2", "ok", [])],
    );
    expect([...out]).toEqual(["local:1"]);
  });
});

describe("MessageThreadScreen composer (shared markdown editor)", () => {
  const meAccount = {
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

  it("keeps formatting behind the Aa toggle, and formats the draft", async () => {
    const sendMessage = jest.fn(async () => {});
    const adapters = makeAdapters({
      lemmy: {
        account: meAccount,
        getMessageThread: async () => ({ items: [] }),
        sendMessage,
      },
    });
    renderWithAdapters(<MessageThreadScreen {...props} />, { adapters });
    const input = await screen.findByLabelText("Message text");
    // Collapsed by default: no format buttons.
    expect(screen.queryByLabelText("Bold")).toBeNull();
    const toggle = screen.getByLabelText("Formatting");
    expect(toggle.props.accessibilityState).toEqual({ expanded: false });

    fireEvent.press(toggle);
    expect(
      screen.getByLabelText("Formatting").props.accessibilityState,
    ).toEqual({ expanded: true });
    fireEvent.changeText(input, "hi");
    fireEvent(input, "selectionChange", {
      nativeEvent: { selection: { start: 0, end: 2 } },
    });
    fireEvent.press(screen.getByLabelText("Bold"));
    expect(screen.getByLabelText("Message text").props.value).toBe("**hi**");

    fireEvent.press(screen.getByLabelText("Send message"));
    await waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith({
        to: corr,
        markdown: "**hi**",
      }),
    );

    fireEvent.press(screen.getByLabelText("Formatting"));
    expect(screen.queryByLabelText("Bold")).toBeNull();
  });

  it("autocompletes @mentions through the conversation's account", async () => {
    jest.useFakeTimers();
    try {
      const search = jest.fn(async () => ({
        items: [
          {
            id: buildId({
              source: "lemmy",
              instance: "lemmy.world",
              kind: "user",
              nativeId: "alice",
            }),
            source: "lemmy",
            instance: "lemmy.world",
            username: "alice",
            handle: "alice",
            ext: { source: "lemmy" },
          },
        ],
      }));
      const adapters = makeAdapters({
        lemmy: {
          account: meAccount,
          getMessageThread: async () => ({ items: [] }),
          search,
        } as any,
      });
      renderWithAdapters(<MessageThreadScreen {...props} />, { adapters });
      await act(async () => {});
      const input = screen.getByLabelText("Message text");
      fireEvent(input, "focus");
      fireEvent.changeText(input, "ask @al");
      fireEvent(input, "selectionChange", {
        nativeEvent: { selection: { start: 7, end: 7 } },
      });
      act(() => jest.advanceTimersByTime(200));
      await act(async () => {});
      expect(search).toHaveBeenCalledWith(
        "al",
        "users",
        expect.objectContaining({ limit: 8 }),
      );
      // The strip shows even with the formatting bar collapsed.
      expect(screen.getByTestId("mention-suggestions")).toBeTruthy();
      expect(screen.queryByLabelText("Bold")).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });
});
