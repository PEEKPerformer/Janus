import React from "react";
import { AppState } from "react-native";
import { act, fireEvent, screen } from "@testing-library/react-native";
import { NavigationContext } from "@react-navigation/native";
import { InboxButton } from "../components/InboxButton";
import { makeAdapters, renderWithAdapters, settle } from "./testUtils";
import { buildId } from "../../core/ids";
import { NetworkError } from "../../core/errors";
import { putAccountLedger } from "../../app/notify/ledger";
import { isOffline } from "../../app/offline";
import { patchInboxReadState } from "../../app/userCaches";

const lemmyAccount = {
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

const redditAccount = {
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
};

/** Fake navigation that records "focus" listeners so a test can fire them. */
function fakeNavigation() {
  const focus: (() => void)[] = [];
  const nav = {
    addListener: jest.fn((event: string, cb: () => void) => {
      if (event === "focus") focus.push(cb);
      return () => {
        const i = focus.indexOf(cb);
        if (i >= 0) focus.splice(i, 1);
      };
    }),
    fireFocus: () => focus.forEach((cb) => cb()),
  };
  return nav;
}

describe("InboxButton", () => {
  let appStateHandlers: ((s: string) => void)[];
  beforeEach(() => {
    appStateHandlers = [];
    jest
      .spyOn(AppState, "addEventListener")
      .mockImplementation((_type, handler) => {
        appStateHandlers.push(handler as (s: string) => void);
        return { remove: jest.fn() } as any;
      });
  });
  afterEach(() => jest.restoreAllMocks());

  it("renders an inert 44pt placeholder when signed out", async () => {
    renderWithAdapters(<InboxButton onPress={() => {}} />);
    const placeholder = screen.getByTestId("inbox-button-placeholder", {
      includeHiddenElements: true,
    });
    expect(placeholder.props.style).toMatchObject({ width: 44, height: 44 });
    expect(screen.queryByLabelText("Inbox")).toBeNull();
    await settle();
  });

  it("shows the unread count as a capped badge and opens the inbox", async () => {
    const onPress = jest.fn();
    const adapters = makeAdapters({
      lemmy: { ...lemmyAccount, getUnreadCount: async () => 250 },
    });
    renderWithAdapters(<InboxButton onPress={onPress} />, { adapters });
    expect(await screen.findByText("99+")).toBeTruthy();
    const button = screen.getByLabelText("Inbox");
    expect(button.props.accessibilityValue).toEqual({ text: "99+ new" });
    fireEvent.press(button);
    expect(onPress).toHaveBeenCalled();
  });

  it("refetches the count when the hosting screen regains focus", async () => {
    let unread = 3;
    const getUnreadCount = jest.fn(async () => unread);
    const adapters = makeAdapters({
      lemmy: { ...lemmyAccount, getUnreadCount },
    });
    const nav = fakeNavigation();
    renderWithAdapters(
      <NavigationContext.Provider value={nav as any}>
        <InboxButton onPress={() => {}} />
      </NavigationContext.Provider>,
      { adapters },
    );
    expect(await screen.findByText("3")).toBeTruthy();
    expect(nav.addListener).toHaveBeenCalledWith("focus", expect.any(Function));

    // Straight back (closing a thread): the count is fresh — no request.
    await act(async () => nav.fireFocus());
    expect(getUnreadCount).toHaveBeenCalledTimes(1);

    // A minute later, e.g. back from reading the inbox elsewhere.
    unread = 0;
    const later = Date.now() + 61_000;
    jest.spyOn(Date, "now").mockImplementation(() => later);
    await act(async () => nav.fireFocus());
    expect(getUnreadCount).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("3")).toBeNull();
  });

  it("a check that fails leaves the badge alone", async () => {
    let down = false;
    const getUnreadCount = jest.fn(async () => {
      if (down) throw new NetworkError("lemmy.world timed out.");
      return 3;
    });
    const adapters = makeAdapters({
      lemmy: { ...lemmyAccount, getUnreadCount },
    });
    const nav = fakeNavigation();
    renderWithAdapters(
      <NavigationContext.Provider value={nav as any}>
        <InboxButton onPress={() => {}} />
      </NavigationContext.Provider>,
      { adapters },
    );
    expect(await screen.findByText("3")).toBeTruthy();
    down = true;
    const later = Date.now() + 61_000;
    jest.spyOn(Date, "now").mockImplementation(() => later);
    await act(async () => nav.fireFocus());
    expect(getUnreadCount).toHaveBeenCalledTimes(2);
    expect(screen.getByText("3")).toBeTruthy();
  });

  it("a server that's down is asked once a minute, and takes nothing else offline", async () => {
    const getUnreadCount = jest.fn(async () => {
      throw new NetworkError("lemmy.world timed out.");
    });
    const adapters = makeAdapters({
      lemmy: { ...lemmyAccount, getUnreadCount },
    });
    const nav = fakeNavigation();
    const bell = () => (
      <NavigationContext.Provider value={nav as any}>
        <InboxButton onPress={() => {}} />
      </NavigationContext.Provider>
    );
    const first = renderWithAdapters(bell(), { adapters });
    await settle();
    expect(getUnreadCount).toHaveBeenCalledTimes(1);
    // A thread opened (its own bell) and closed again: nothing is asked.
    await act(async () => nav.fireFocus());
    first.unmount();
    renderWithAdapters(bell(), { adapters });
    await settle();
    expect(getUnreadCount).toHaveBeenCalledTimes(1);

    const start = Date.now();
    for (const [minutes, calls] of [
      [1, 2],
      [2, 3],
    ]) {
      const later = start + minutes * 61_000;
      jest.spyOn(Date, "now").mockImplementation(() => later);
      await act(async () => nav.fireFocus());
      await act(async () => nav.fireFocus());
      expect(getUnreadCount).toHaveBeenCalledTimes(calls);
    }
    expect(isOffline()).toBe(false);
  });

  it("an account that doesn't answer counts as the poller last saw it", async () => {
    putAccountLedger(lemmyAccount.account.id, {
      seen: [],
      seeded: true,
      counts: { inbox: 1, messages: 1 },
    });
    const adapters = makeAdapters({
      reddit: { account: redditAccount, getUnreadCount: async () => 5 },
      lemmy: {
        ...lemmyAccount,
        getUnreadCount: async () => {
          throw new NetworkError("lemmy.world timed out.");
        },
      },
    });
    renderWithAdapters(<InboxButton onPress={() => {}} />, { adapters });
    expect(await screen.findByText("7")).toBeTruthy();
  });

  it("what you cleared doesn't come back when an account stops answering", async () => {
    let down = false;
    const lemmy = {
      ...lemmyAccount,
      getUnreadCount: jest.fn(async () => {
        if (down) throw new NetworkError("lemmy.world timed out.");
        return 3;
      }),
    };
    putAccountLedger(lemmyAccount.account.id, {
      seen: [],
      seeded: true,
      counts: { inbox: 3, messages: 0 },
    });
    const adapters = makeAdapters({
      reddit: { account: redditAccount, getUnreadCount: async () => 0 },
      lemmy,
    });
    const nav = fakeNavigation();
    renderWithAdapters(
      <NavigationContext.Provider value={nav as any}>
        <InboxButton onPress={() => {}} />
      </NavigationContext.Provider>,
      { adapters },
    );
    expect(await screen.findByText("3")).toBeTruthy();
    patchInboxReadState("all", true, "zero", {
      accounts: [redditAccount.id, lemmyAccount.account.id],
    });
    down = true;
    const later = Date.now() + 61_000;
    jest.spyOn(Date, "now").mockImplementation(() => later);
    await act(async () => nav.fireFocus());
    expect(lemmy.getUnreadCount).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("3")).toBeNull();
  });

  it("a second bell mounting within the fresh window reuses the cached count", async () => {
    const getUnreadCount = jest.fn(async () => 4);
    const adapters = makeAdapters({
      lemmy: { ...lemmyAccount, getUnreadCount },
    });
    const first = renderWithAdapters(<InboxButton onPress={() => {}} />, {
      adapters,
    });
    expect(await screen.findByText("4")).toBeTruthy();
    first.unmount();
    renderWithAdapters(<InboxButton onPress={() => {}} />, { adapters });
    expect(await screen.findByText("4")).toBeTruthy();
    await settle();
    expect(getUnreadCount).toHaveBeenCalledTimes(1);
  });

  it("refetches the count when the app returns to the foreground", async () => {
    let unread = 1;
    const getUnreadCount = jest.fn(async () => unread);
    const adapters = makeAdapters({
      lemmy: { ...lemmyAccount, getUnreadCount },
    });
    renderWithAdapters(<InboxButton onPress={() => {}} />, { adapters });
    expect(await screen.findByText("1")).toBeTruthy();

    unread = 7;
    await act(async () => appStateHandlers.forEach((h) => h("background")));
    expect(getUnreadCount).toHaveBeenCalledTimes(1);
    // Back after a while (a quick app switch reuses the fresh count).
    const later = Date.now() + 61_000;
    jest.spyOn(Date, "now").mockImplementation(() => later);
    await act(async () => appStateHandlers.forEach((h) => h("active")));
    expect(getUnreadCount).toHaveBeenCalledTimes(2);
    expect(await screen.findByText("7")).toBeTruthy();
  });
});
