import React from "react";
import { act, render, screen, fireEvent } from "@testing-library/react-native";
import { MessagesScreen } from "../screens/MessagesScreen";
import { AdapterProvider, useAdapters } from "../AdapterContext";
import { AccountManager } from "../../app/AccountManager";
import { cleanName, recipientRows } from "../components/NewMessageSheet";
import {
  renderWithAdapters,
  makeAdapters,
  makeMockAdapter,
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

const redditUser = (name: string) =>
  buildId({
    source: "reddit",
    instance: "www.reddit.com",
    kind: "user",
    nativeId: name,
  });

describe("MessagesScreen", () => {
  it("offers Sign in when no account is signed in", async () => {
    renderWithAdapters(<MessagesScreen {...props} />);
    expect(screen.getByText("Not signed in")).toBeTruthy();
    expect(screen.getByText("Sign in")).toBeTruthy();
    await settle();
  });

  it("starts a new message by looking the person up", async () => {
    jest.useFakeTimers();
    try {
      const amy = {
        id: buildId({
          source: "lemmy",
          instance: "lemmy.world",
          kind: "user",
          nativeId: "31",
        }),
        username: "amy",
        handle: "amy@lemmy.ml",
      };
      const search = jest.fn(async (_q: string) => ({ items: [amy] as any[] }));
      const adapters = makeAdapters({
        lemmy: { ...me, getConversations: async () => ({ items: [] }), search },
      });
      renderWithAdapters(<MessagesScreen {...props} />, { adapters });
      await settle();
      // The empty state leads there too.
      expect(screen.getByText("No messages")).toBeTruthy();
      fireEvent.press(screen.getByText("New message"));
      await act(async () =>
        fireEvent.changeText(screen.getByLabelText("Who to message"), "@amy"),
      );
      expect(search).not.toHaveBeenCalled(); // waits for a pause
      await act(async () => {
        await jest.advanceTimersByTimeAsync(400);
      });
      expect(search).toHaveBeenCalledWith("amy", "users", expect.anything());
      expect(screen.getByText("From me@lemmy.world")).toBeTruthy();
      await act(async () => {
        fireEvent.press(screen.getByText("amy@lemmy.ml"));
        await jest.advanceTimersByTimeAsync(500);
      });
      expect(mockNavigation.navigate).toHaveBeenCalledWith("MessageThread", {
        correspondentId: amy.id,
        source: "lemmy",
        instance: "lemmy.world",
        handle: "amy@lemmy.ml",
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it("offers the exact Reddit name when search leaves it out", () => {
    const reddit = makeMockAdapter("reddit", {
      account: {
        ...me.account,
        source: "reddit",
        instance: "www.reddit.com",
        id: redditUser("me"),
      },
    });
    const found = (n: string): any => ({ id: redditUser(n), handle: `u/${n}` });
    const handles = (name: string, items: any[]) =>
      recipientRows(reddit, name, items).map((r) => r.handle);
    expect(handles("Quiet_One", [found("quiet_ones")])).toEqual([
      "u/Quiet_One",
      "u/quiet_ones",
    ]);
    // Found: once, first, spelled Reddit's way.
    expect(handles("alice", [found("alice_b"), found("Alice")])).toEqual([
      "u/Alice",
      "u/alice_b",
    ]);
    // Not a name Reddit allows, and never yourself.
    expect(handles("a b", [])).toEqual([]);
    expect(handles("me", [found("me")])).toEqual([]);
    expect(cleanName(" /u/alice ")).toEqual({ name: "alice" });
  });

  it("finds a full Lemmy address by its name, on that instance", async () => {
    jest.useFakeTimers();
    try {
      const alice = (n: string, handle: string): any => ({
        id: buildId({
          source: "lemmy",
          instance: "lemmy.world",
          kind: "user",
          nativeId: n,
        }),
        username: "alice",
        handle,
      });
      const search = jest.fn(async (_q: string, _k: string, _o: object) => ({
        items: [
          alice("1", "alice"),
          alice("2", "alice@lemmy.ml"),
          alice("3", "alice@hexbear.net"),
        ],
      }));
      const reddit = jest.fn(async () => ({ items: [] }));
      const adapters = makeAdapters({
        lemmy: { ...me, getConversations: async () => ({ items: [] }), search },
        reddit: {
          account: {
            ...me.account,
            source: "reddit",
            instance: "www.reddit.com",
            id: redditUser("me"),
          },
          getConversations: async () => ({ items: [] }),
          search: reddit,
        },
      });
      renderWithAdapters(<MessagesScreen {...props} />, { adapters });
      await settle();
      fireEvent.press(screen.getByText("New message"));
      const type = async (text: string) => {
        await act(async () =>
          fireEvent.changeText(screen.getByLabelText("Who to message"), text),
        );
        await act(async () => {
          await jest.advanceTimersByTimeAsync(400);
        });
      };
      await type("@alice@lemmy.ml");
      expect(search).toHaveBeenCalledWith("alice", "users", expect.anything());
      expect(screen.getByText("alice@lemmy.ml")).toBeTruthy();
      expect(screen.queryByText("alice")).toBeNull();
      expect(screen.queryByText("alice@hexbear.net")).toBeNull();
      // Another host narrows the same answers. This one is your own instance.
      await type("alice@lemmy.world");
      expect(screen.getByText("alice")).toBeTruthy();
      expect(screen.queryByText("alice@lemmy.ml")).toBeNull();
      await type("alice@nowhere.example");
      expect(
        screen.getByText('Nobody called "alice@nowhere.example".'),
      ).toBeTruthy();
      expect(search).toHaveBeenCalledTimes(1);
      // No Reddit name looks like that.
      expect(reddit).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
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

  it("paints the last list at once, then what's new", async () => {
    let answer!: (page: { items: any[] }) => void;
    const show = (getConversations: () => Promise<any>) =>
      renderWithAdapters(<MessagesScreen {...props} />, {
        adapters: makeAdapters({ lemmy: { ...me, getConversations } }),
      });
    const first = show(async () => ({
      items: [conversation("bob", "yesterday", 1000)],
    }));
    await screen.findByText("yesterday");
    first.unmount();
    show(() => new Promise((r) => (answer = r)));
    expect(screen.getByText("yesterday")).toBeTruthy();
    await act(async () =>
      answer({ items: [conversation("bob", "just now", 2000)] }),
    );
    expect(screen.getByText("just now")).toBeTruthy();
    expect(screen.queryByText("yesterday")).toBeNull();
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

  it("signs back in on the instance that ended, then loads that account", async () => {
    const { NotAuthenticatedError } = jest.requireActual("../../core/errors");
    const hexbearId = buildId({
      source: "lemmy",
      instance: "hexbear.net",
      kind: "user",
      nativeId: "me",
    });
    let over = true;
    const hexbear = jest.fn(async () => {
      if (over) throw new NotAuthenticatedError();
      return { items: [{ ...conversation("amy", "back again", 2000) }] };
    });
    const world = jest.fn(async () => ({
      items: [conversation("bob", "hello", 1000)],
    }));
    const manager = AccountManager.fromAdapters({
      reddit: makeMockAdapter("reddit"),
      lemmy: [
        makeMockAdapter("lemmy", { ...me, getConversations: world }),
        makeMockAdapter("lemmy", {
          instance: "hexbear.net",
          account: { ...me.account, id: hexbearId, instance: "hexbear.net" },
          getConversations: hexbear,
        }),
      ],
    });
    let ctx!: ReturnType<typeof useAdapters>;
    const Spy = () => {
      ctx = useAdapters();
      return null;
    };
    render(
      <AdapterProvider manager={manager}>
        <MessagesScreen {...props} />
        <Spy />
      </AdapterProvider>,
    );
    await screen.findByText("hello");
    expect(ctx.lemmyInstance).toBe("lemmy.world");
    fireEvent.press(
      screen.getByRole("button", {
        name: "Signed out of hexbear.net — tap to sign in",
      }),
    );
    await settle();
    expect(ctx.loginSource).toBe("lemmy");
    expect(ctx.loginInstance).toBe("hexbear.net");
    // Signing in there doesn't make it the server you're browsing.
    expect(ctx.lemmyInstance).toBe("lemmy.world");
    // Nothing to ask while the sign-in is up.
    expect(hexbear).toHaveBeenCalledTimes(1);

    over = false;
    await act(async () => {
      ctx.clearLogin();
      ctx.bumpAccountVersion();
    });
    expect(screen.getByText("back again")).toBeTruthy();
    expect(screen.queryByTestId("failed-accounts")).not.toBeOnTheScreen();
    expect(world).toHaveBeenCalledTimes(1);
  });
});
