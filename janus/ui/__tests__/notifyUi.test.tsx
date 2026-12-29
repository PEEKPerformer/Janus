import React from "react";
import { Alert } from "react-native";
import * as Notifications from "expo-notifications";
import * as Sharing from "expo-sharing";
import * as BackgroundFetch from "expo-background-fetch";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { StackActions } from "@react-navigation/native";

import { AdapterProvider } from "../AdapterContext";
import { ToastProvider } from "../components/Toast";
import { SettingsProvider } from "../SettingsContext";
import { AccountManager } from "../../app/AccountManager";
import { DEFAULT_SETTINGS } from "../../app/settingsStore";
import { DeepLinkHandler, __resetInitialUrlForTests } from "../DeepLinkHandler";
import { InboxDigestCard } from "../components/InboxDigestCard";
import {
  digestFrom,
  digestLine,
  toastFor,
  type InboxDigest,
} from "../InboxPollerService";
import {
  NotificationsPage,
  liveContainerMessage,
} from "../screens/settings/NotificationsPage";
import * as environment from "../../app/notify/environment";
import { getNotifyPrefs, setNotifyPrefs } from "../../app/notify/prefs";
import { buildId } from "../../core/ids";
import type { Notification } from "../../core/model";
import type { PollResult } from "../../app/notify/poller";
import { makeAdapters, makeMockAdapter, mockNavigation } from "./testUtils";

const mockInitialUrl: { current: string | null } = { current: null };
jest.mock("expo-linking", () => ({
  getInitialURL: jest.fn(async () => mockInitialUrl.current),
  addEventListener: jest.fn(() => ({ remove: jest.fn() })),
  openURL: jest.fn(async () => true),
  canOpenURL: jest.fn(async () => true),
}));

const NOW = Date.UTC(2026, 9, 13, 12);

function navRef() {
  return {
    isReady: () => true,
    navigate: jest.fn(),
    dispatch: jest.fn(),
    addListener: jest.fn(() => () => {}),
  };
}

const me = (source: "reddit" | "lemmy", instance: string) => ({
  id: buildId({ source, instance, kind: "user", nativeId: "me" }),
  source,
  instance,
  username: "me",
  isGuest: false,
});

function renderHandler(
  ref: ReturnType<typeof navRef>,
  over: Parameters<typeof makeAdapters>[0] = {},
) {
  const adapters = makeAdapters(over);
  const manager = AccountManager.fromAdapters(adapters);
  render(
    <AdapterProvider manager={manager}>
      <ToastProvider>
        <DeepLinkHandler navRef={ref as any} />
      </ToastProvider>
    </AdapterProvider>,
  );
  return adapters;
}

describe("DeepLinkHandler: janus:// links", () => {
  beforeEach(() => {
    mockInitialUrl.current = null;
    __resetInitialUrlForTests();
  });

  it.each([
    ["janus://compose", "Compose", undefined],
    ["janus://inbox", "Inbox", undefined],
    ["janus://search", "Search", undefined],
    ["janus://plane?pack=1", "PlaneMode", { startPack: true }],
  ])("quick action %s → %s", async (url, route, params) => {
    const ref = navRef();
    mockInitialUrl.current = url;
    renderHandler(ref);
    await waitFor(() => expect(ref.navigate).toHaveBeenCalled());
    expect(ref.navigate.mock.calls[0][0]).toBe(route);
    expect(ref.navigate.mock.calls[0][1]).toEqual(params);
  });

  it("opens Settings → Notifications (the test notification's link)", async () => {
    const ref = navRef();
    mockInitialUrl.current = "janus://settings/notifications";
    renderHandler(ref);
    await waitFor(() =>
      expect(ref.dispatch).toHaveBeenCalledWith(
        StackActions.push("SettingsPage", { page: "notifications" }),
      ),
    );
  });

  it("a shared web link opens Compose as a Link post", async () => {
    (Sharing.getSharedPayloads as jest.Mock).mockReturnValueOnce([
      { value: "https://example.com/story", shareType: "url" },
      { value: "A story", shareType: "text" },
    ]);
    const ref = navRef();
    mockInitialUrl.current = "janus://expo-sharing";
    renderHandler(ref);
    await waitFor(() =>
      expect(ref.navigate).toHaveBeenCalledWith("Compose", {
        shared: { url: "https://example.com/story", title: "A story" },
      }),
    );
    expect(Sharing.clearSharedPayloads).toHaveBeenCalled();
  });

  it("a shared Reddit link opens in Janus", async () => {
    (Sharing.getSharedPayloads as jest.Mock).mockReturnValueOnce([
      { value: "https://www.reddit.com/r/pics", shareType: "url" },
    ]);
    const pics = { id: "reddit:www.reddit.com:community:pics", name: "pics" };
    const getCommunity = jest.fn(async () => pics);
    const ref = navRef();
    mockInitialUrl.current = "janus://expo-sharing";
    renderHandler(ref, { reddit: { getCommunity } as any });
    await waitFor(() =>
      expect(ref.dispatch).toHaveBeenCalledWith(
        // It opens on what the link says; the rest fills in behind it.
        StackActions.push("Community", {
          community: expect.objectContaining(pics) as any,
        }),
      ),
    );
  });

  it("shared text prefills a text post", async () => {
    (Sharing.getSharedPayloads as jest.Mock).mockReturnValueOnce([
      { value: "a thought", shareType: "text" },
    ]);
    const ref = navRef();
    mockInitialUrl.current = "janus://expo-sharing";
    renderHandler(ref);
    await waitFor(() =>
      expect(ref.navigate).toHaveBeenCalledWith("Compose", {
        shared: { text: "a thought" },
      }),
    );
  });

  it("a tapped reply notification marks it read and opens the thread at the comment", async () => {
    const account = me("lemmy", "lemmy.world");
    const markRead = jest.fn(async () => {});
    const post = { id: "lemmy:lemmy.world:post:101" };
    const getPost = jest.fn(async () => post);
    (
      Notifications.getLastNotificationResponse as jest.Mock
    ).mockReturnValueOnce({
      notification: {
        request: {
          content: {
            data: {
              url: `janus://inbox/open?account=${encodeURIComponent(account.id)}&id=lemmy%3Alemmy.world%3Amessage%3Areply%3A7&post=lemmy%3Alemmy.world%3Apost%3A101&comment=lemmy%3Alemmy.world%3Acomment%3A201`,
            },
          },
        },
      },
    });
    const ref = navRef();
    renderHandler(ref, { lemmy: { account, markRead, getPost } as any });
    await waitFor(() =>
      expect(ref.navigate).toHaveBeenCalledWith("Post", {
        post,
        focusCommentId: "lemmy:lemmy.world:comment:201",
      }),
    );
    expect(markRead).toHaveBeenCalledWith(
      "lemmy:lemmy.world:message:reply:7",
      true,
    );
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalled();
  });

  it("a tapped message notification opens the conversation", async () => {
    const account = me("reddit", "www.reddit.com");
    let tap: ((r: unknown) => void) | undefined;
    (
      Notifications.addNotificationResponseReceivedListener as jest.Mock
    ).mockImplementationOnce((cb) => {
      tap = cb;
      return { remove: jest.fn() };
    });
    const ref = navRef();
    renderHandler(ref, {
      reddit: { account, markRead: jest.fn(async () => {}) } as any,
    });
    await act(async () => {});
    await act(async () => {
      tap!({
        notification: {
          request: {
            content: {
              data: {
                url: `janus://inbox/open?account=${encodeURIComponent(account.id)}&id=x&dm=reddit%3Awww.reddit.com%3Auser%3Aalice&handle=u%2Falice`,
              },
            },
          },
        },
      });
    });
    await waitFor(() =>
      expect(ref.navigate).toHaveBeenCalledWith("MessageThread", {
        correspondentId: "reddit:www.reddit.com:user:alice",
        source: "reddit",
        instance: "www.reddit.com",
        handle: "u/alice",
      }),
    );
  });
});

function note(
  n: number,
  kind: Notification["kind"],
  at: number,
  read = false,
): Notification {
  return {
    id: `lemmy:lemmy.world:message:${n}`,
    dedupKey: String(n),
    source: "lemmy",
    instance: "lemmy.world",
    kind,
    read,
    createdAt: at,
    author: {
      id: "lemmy:lemmy.world:user:alice",
      username: "alice",
      handle: "alice",
    },
    body: { text: `text ${n}` },
    ext: { source: "lemmy" },
  } as Notification;
}

describe("foreground surfacing", () => {
  const since = NOW - 60 * 60_000;
  const result: PollResult = {
    at: NOW,
    fresh: [],
    unread: { inbox: 3, messages: 1 },
    accounts: [
      {
        accountId: "a",
        accountLabel: "me@lemmy.world",
        counts: { inbox: 3, messages: 1 },
        fresh: [],
        items: [
          note(1, "commentReply", NOW - 10_000),
          note(2, "mention", NOW - 20_000),
          note(3, "privateMessage", NOW - 30_000),
          note(4, "commentReply", since - 1), // before you left
          note(5, "commentReply", NOW - 1, true), // already read
        ],
      },
      {
        accountId: "b",
        accountLabel: "u/me",
        counts: { inbox: 0, messages: 0 },
        fresh: [],
        items: null,
      },
    ],
  };

  it("builds the digest from what arrived while you were away", () => {
    const d = digestFrom(result, since, 60 * 60_000)!;
    expect(d.counts).toEqual({ replies: 1, mentions: 1, messages: 1 });
    expect(d.accounts).toEqual(["me@lemmy.world"]);
    expect(digestLine(d)).toBe("1 reply · 1 mention · 1 message");
    expect(digestFrom({ ...result, accounts: [] }, since, 1)).toBeNull();
  });

  it("toasts one item by name, a few as a count", () => {
    const f = (n: Notification) => ({
      accountId: "a",
      accountLabel: "me",
      kind:
        n.kind === "privateMessage"
          ? ("messages" as const)
          : ("replies" as const),
      item: n,
    });
    expect(toastFor([])).toBeNull();
    const one = toastFor([f(note(1, "commentReply", NOW))])!;
    expect(one.message).toBe("alice replied to your comment: “text 1”");
    expect(one.url).toMatch(/^janus:\/\/inbox\/open\?/);
    const two = toastFor([
      f(note(1, "commentReply", NOW)),
      f(note(2, "commentReply", NOW)),
    ])!;
    expect(two.label).toBe("Inbox");
    const dms = toastFor(
      [1, 2, 3].map((n) => f(note(n, "privateMessage", NOW))),
    )!;
    expect(dms).toMatchObject({
      message: "3 new messages",
      url: "janus://messages",
    });
  });

  it("renders the digest card and routes its actions", () => {
    const digest: InboxDigest = {
      counts: { replies: 2, mentions: 0, messages: 1 },
      total: 3,
      accounts: ["u/me", "me@lemmy.world"],
      awayMs: 3 * 60 * 60_000,
    };
    const onOpen = jest.fn();
    const onDismiss = jest.fn();
    render(
      <InboxDigestCard digest={digest} onOpen={onOpen} onDismiss={onDismiss} />,
    );
    expect(
      screen.getByText(
        "2 replies · 1 message across u/me, me@lemmy.world in the last 3 hours.",
      ),
    ).toBeTruthy();
    fireEvent.press(screen.getByText("Open inbox"));
    expect(onOpen).toHaveBeenCalledWith("inbox");
    fireEvent.press(screen.getByLabelText("Dismiss inbox summary"));
    expect(onDismiss).toHaveBeenCalled();
  });
});

describe("Settings → Notifications", () => {
  let alertSpy: jest.SpyInstance;
  beforeEach(() => {
    alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  });
  afterEach(() => alertSpy.mockRestore());

  async function renderPage() {
    const adapters = makeAdapters({
      lemmy: makeMockAdapter("lemmy", {
        account: me("lemmy", "lemmy.world") as any,
      }),
    });
    render(
      <AdapterProvider manager={AccountManager.fromAdapters(adapters)}>
        <SettingsProvider initial={DEFAULT_SETTINGS}>
          <ToastProvider>
            <NotificationsPage navigation={mockNavigation as any} />
          </ToastProvider>
        </SettingsProvider>
      </AdapterProvider>,
    );
    await act(async () => {});
  }

  it("turning it on asks for permission and registers the background check", async () => {
    await renderPage();
    expect(screen.getByText("me@lemmy.world")).toBeTruthy();
    await act(async () => {
      fireEvent.press(screen.getByRole("switch", { name: /^Notifications/ }));
    });
    expect(Notifications.requestPermissionsAsync).toHaveBeenCalled();
    expect(getNotifyPrefs().enabled).toBe(true);
    expect(BackgroundFetch.registerTaskAsync).toHaveBeenCalled();
  });

  it("greys what only a notification uses while they're off", async () => {
    await renderPage();
    const off = () => [
      screen.getByRole("switch", { name: "Quiet hours" }).props
        .accessibilityState.disabled,
      screen.getByTestId("notify-content").props.accessibilityState.disabled,
    ];
    expect(off()).toEqual([true, true]);
    // The per-account choices go on: banners and the summary use them too.
    expect(
      screen.getByRole("switch", { name: "Replies" }).props.accessibilityState
        .disabled,
    ).toBeFalsy();
    expect(
      screen.getByText(/With notifications off, these still/),
    ).toBeTruthy();
    act(() => void setNotifyPrefs({ enabled: true }));
    expect(off()).toEqual([false, false]);
  });

  it("says when quiet hours start and end at the same time", async () => {
    setNotifyPrefs({
      enabled: true,
      quietHours: { enabled: true, start: 22 * 60, end: 22 * 60 },
    });
    await renderPage();
    expect(screen.getByText(/there are no quiet hours/)).toBeTruthy();
    act(
      () =>
        void setNotifyPrefs({
          quietHours: { enabled: true, start: 22 * 60, end: 7 * 60 },
        }),
    );
    expect(screen.queryByText(/there are no quiet hours/)).toBeNull();
  });

  it("explains a denied permission instead of turning on", async () => {
    (Notifications.requestPermissionsAsync as jest.Mock).mockResolvedValueOnce({
      granted: false,
      status: "denied",
    });
    await renderPage();
    await act(async () => {
      fireEvent.press(screen.getByRole("switch", { name: /^Notifications/ }));
    });
    expect(getNotifyPrefs().enabled).toBe(false);
    expect(alertSpy).toHaveBeenCalledWith(
      "Notifications are off for Janus",
      expect.any(String),
      expect.any(Array),
    );
  });

  it("shows the LiveContainer guidance when running inside it", async () => {
    const spy = jest.spyOn(environment, "readEnvironment").mockResolvedValue({
      inLiveContainer: true,
      fixLocalNotifications: "off",
      backgroundRefresh: "available",
      native: true,
    });
    await renderPage();
    expect(screen.getByText("Running in LiveContainer")).toBeTruthy();
    expect(screen.getByText(/Fix Local Notifications” is OFF/)).toBeTruthy();
    spy.mockRestore();
  });

  it("sends a test notification", async () => {
    (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({
      granted: true,
      status: "granted",
    });
    await renderPage();
    await act(async () => {
      fireEvent.press(screen.getByText("Send test notification"));
    });
    expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        identifier: "janus-test-notification",
        content: expect.objectContaining({
          data: expect.objectContaining({
            url: "janus://settings/notifications",
          }),
        }),
      }),
    );
    (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({
      granted: false,
      status: "undetermined",
      canAskAgain: true,
    });
  });

  it("names LiveContainer's per-app option in its guidance", () => {
    const msg = liveContainerMessage({
      inLiveContainer: true,
      fixLocalNotifications: "unknown",
      backgroundRefresh: "unknown",
      native: false,
    });
    expect(msg).toMatch(/Fix Local Notifications/);
    expect(msg).toMatch(/under LiveContainer's name/);
  });
});
