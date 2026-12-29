import React from "react";
import { act, screen, fireEvent } from "@testing-library/react-native";
import { MessagesScreen } from "../screens/MessagesScreen";
import { ToastProvider } from "../components/Toast";
import {
  renderWithAdapters,
  makeAdapters,
  mockNavigation,
  mockRoute,
  settle,
} from "./testUtils";
import { buildId } from "../../core/ids";

const props = {
  navigation: mockNavigation as any,
  route: mockRoute(undefined) as any,
};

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

describe("MessagesScreen", () => {
  it("offers Sign in when no account is signed in", async () => {
    renderWithAdapters(<MessagesScreen {...props} />);
    expect(screen.getByText("Not signed in")).toBeTruthy();
    expect(screen.getByText("Sign in")).toBeTruthy();
    await settle();
  });

  it("explains where new messages start", async () => {
    const adapters = makeAdapters({
      lemmy: { ...me, getConversations: async () => ({ items: [] }) },
    });
    renderWithAdapters(
      <ToastProvider>
        <MessagesScreen {...props} />
      </ToastProvider>,
      { adapters },
    );
    await screen.findByText("No messages");
    fireEvent.press(screen.getByLabelText("New message"));
    expect(
      await screen.findByText("Open someone's profile and tap Message"),
    ).toBeTruthy();
  });

  it("labels a conversation with who, unread, source, time and excerpt (A18)", async () => {
    const bob = {
      id: buildId({
        source: "lemmy",
        instance: "lemmy.world",
        kind: "user",
        nativeId: "bob",
      }),
      handle: "bob@lemmy.world",
      name: "bob",
    };
    const convo: any = {
      id: bob.id,
      source: "lemmy",
      instance: "lemmy.world",
      correspondent: bob,
      unreadCount: 2,
      lastMessage: {
        id: "m1",
        source: "lemmy",
        instance: "lemmy.world",
        read: false,
        createdAt: Date.now() - 5 * 60_000,
        from: bob,
        to: bob,
        body: { text: "**See** you tomorrow" },
        fromMe: false,
      },
    };
    const adapters = makeAdapters({
      lemmy: { ...me, getConversations: async () => ({ items: [convo] }) },
    });
    renderWithAdapters(<MessagesScreen {...props} />, { adapters });
    expect(
      await screen.findByLabelText(
        "Conversation with bob@lemmy.world, 2 unread, lemmy.world, 5 minutes ago. See you tomorrow",
      ),
    ).toBeTruthy();
  });

  const conversation = (
    who: string,
    message: string,
    createdAt: number,
    unreadCount = 0,
  ): any => {
    const id = buildId({
      source: "lemmy",
      instance: "lemmy.world",
      kind: "user",
      nativeId: who,
    });
    const person = { id, handle: who, username: who };
    return {
      id,
      source: "lemmy",
      instance: "lemmy.world",
      correspondent: person,
      unreadCount,
      lastMessage: {
        id: `m-${who}-${createdAt}`,
        source: "lemmy",
        instance: "lemmy.world",
        read: unreadCount === 0,
        createdAt,
        from: person,
        to: person,
        body: { text: message },
        fromMe: false,
      },
    };
  };
  const listProps = () =>
    screen.UNSAFE_root.find(
      (n: { props: Record<string, any> }) =>
        typeof n.props.onEndReached === "function",
    ).props;

  it("an older page never rewinds a conversation to an old message", async () => {
    const now = Date.now();
    const getConversations = jest.fn(async (page: any) =>
      page.cursor === 2
        ? { items: [conversation("bob", "from last month", now - 9e6, 1)] }
        : {
            items: [conversation("bob", "newest from bob", now - 1000, 2)],
            nextCursor: 2,
          },
    );
    const adapters = makeAdapters({ lemmy: { ...me, getConversations } });
    renderWithAdapters(<MessagesScreen {...props} />, { adapters });
    await screen.findByText("newest from bob");
    await act(async () => listProps().onEndReached());
    expect(getConversations).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("from last month")).toBeNull();
    // Unread ones on both pages count.
    expect(
      screen.getByLabelText(/^Conversation with bob, 3 unread/),
    ).toBeTruthy();
  });

  it("says which account it couldn't check, and tries again on a tap", async () => {
    const { NetworkError } = jest.requireActual("../../core/errors");
    const reddit = {
      account: {
        ...me.account,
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
    let down = true;
    const adapters = makeAdapters({
      lemmy: {
        ...me,
        getConversations: async () => ({
          items: [conversation("bob", "hello", 1000)],
        }),
      },
      reddit: {
        ...reddit,
        getConversations: async () => {
          if (down) throw new NetworkError("Network request timed out");
          return { items: [] };
        },
      },
    });
    renderWithAdapters(<MessagesScreen {...props} />, { adapters });
    await screen.findByText("hello");
    down = false;
    fireEvent.press(
      screen.getByRole("button", {
        name: "Couldn't check Reddit — tap to retry",
      }),
    );
    await settle();
    expect(screen.queryByTestId("failed-accounts")).not.toBeOnTheScreen();
    expect(screen.getByText("hello")).toBeTruthy();
  });
});
