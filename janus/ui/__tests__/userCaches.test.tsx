import React from "react";
import { AppState } from "react-native";
import { fireEvent, screen, waitFor } from "@testing-library/react-native";

import { ProfileScreen } from "../screens/ProfileScreen";
import { InboxScreen } from "../screens/InboxScreen";
import { InboxButton } from "../components/InboxButton";
import {
  makeAdapters,
  mockNavigation,
  mockRoute,
  renderWithAdapters,
  settle,
} from "./testUtils";
import { mapLemmyPerson, mapLemmyPost } from "../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../sources/lemmy/__fixtures__/lemmySamples";
import { buildId } from "../../core/ids";
import { invalidateAccountCaches } from "../../app/contentCaches";
import {
  INBOX_CACHE,
  PROFILE_CACHE,
  inboxKey,
  unreadKey,
} from "../../app/userCaches";

/**
 * Profile + inbox disk caches: instant back-and-forth on a profile (header
 * and each tab), the bell's count on launch, and mark-read write-through.
 */

const never = () => new Promise<never>(() => {});

const me = {
  id: buildId({
    source: "lemmy",
    instance: "lemmy.world",
    kind: "user",
    nativeId: "42",
  }),
  source: "lemmy" as const,
  instance: "lemmy.world",
  username: "alice",
  isGuest: false,
};
const user = mapLemmyPerson(
  {
    person: {
      id: 42,
      name: "alice",
      actor_id: "https://lemmy.world/u/alice",
      local: true,
      published: "2022-01-01T00:00:00Z",
    },
    counts: { post_score: 1234, comment_score: 5678 },
  },
  "lemmy.world",
);
const posts = lemmyListFixture.posts.map((pv: unknown) =>
  mapLemmyPost(pv, "lemmy.world"),
);
const profileProps = {
  navigation: mockNavigation as any,
  route: mockRoute({ userId: me.id, source: "lemmy", handle: "alice" }) as any,
};

describe("ProfileScreen cache", () => {
  it("paints the header and the tab's first page instantly on return", async () => {
    const first = renderWithAdapters(<ProfileScreen {...profileProps} />, {
      adapters: makeAdapters({
        lemmy: {
          getUser: async () => user,
          getUserContent: async () => ({ items: posts }),
        },
      }),
    });
    expect(await screen.findByText("1.2k posts")).toBeTruthy();
    expect(await screen.findByText("A local image post")).toBeTruthy();
    first.unmount();

    renderWithAdapters(<ProfileScreen {...profileProps} />, {
      adapters: makeAdapters({
        lemmy: { getUser: never, getUserContent: never },
      }),
    });
    // Synchronously — the network never answered.
    expect(screen.getByText("1.2k posts")).toBeTruthy();
    expect(screen.getByText("A local image post")).toBeTruthy();
    await settle();
  });

  it("your Saved tab is cached under your account and cleared on logout", async () => {
    const getUserContent = jest.fn(async (_id: unknown, kind: string) => ({
      items: kind === "saved" ? [posts[1]] : [posts[0]],
    }));
    const first = renderWithAdapters(<ProfileScreen {...profileProps} />, {
      adapters: makeAdapters({
        lemmy: { account: me, getUser: async () => user, getUserContent },
      }),
    });
    await screen.findByText("A local image post");
    fireEvent.press(screen.getByLabelText("Saved"));
    expect(await screen.findByText("A federated link post")).toBeTruthy();
    first.unmount();

    const again = renderWithAdapters(<ProfileScreen {...profileProps} />, {
      adapters: makeAdapters({
        lemmy: { account: me, getUser: never, getUserContent: never },
      }),
    });
    fireEvent.press(screen.getByLabelText("Saved"));
    expect(screen.getByText("A federated link post")).toBeTruthy();
    again.unmount();

    invalidateAccountCaches(me.id);
    expect(PROFILE_CACHE.keys()).toEqual([]);
    renderWithAdapters(<ProfileScreen {...profileProps} />, {
      adapters: makeAdapters({
        lemmy: { account: me, getUser: never, getUserContent: never },
      }),
    });
    fireEvent.press(screen.getByLabelText("Saved"));
    expect(screen.queryByText("A federated link post")).toBeNull();
    await settle();
  });
});

describe("InboxButton cache", () => {
  beforeEach(() => {
    jest
      .spyOn(AppState, "addEventListener")
      .mockImplementation(() => ({ remove: jest.fn() }) as any);
  });
  afterEach(() => jest.restoreAllMocks());

  it("shows the last known count on the first render (no 0 flash)", async () => {
    INBOX_CACHE.write(unreadKey([me.id]), 4, Date.now());
    renderWithAdapters(<InboxButton onPress={() => {}} />, {
      adapters: makeAdapters({
        lemmy: { account: me, getUnreadCount: never },
      }),
    });
    expect(screen.getByText("4")).toBeTruthy();
    await settle();
  });

  it("writes the fetched count through", async () => {
    renderWithAdapters(<InboxButton onPress={() => {}} />, {
      adapters: makeAdapters({
        lemmy: { account: me, getUnreadCount: async () => 2 },
      }),
    });
    expect(await screen.findByText("2")).toBeTruthy();
    expect(INBOX_CACHE.read(unreadKey([me.id]), Date.now(), 1e9)?.value).toBe(
      2,
    );
  });
});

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
  createdAt: 1700000000000 + Number(n),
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
const inboxProps = {
  navigation: mockNavigation as any,
  route: mockRoute(undefined) as any,
};
type Cached = { items: { id: string; read: boolean }[] };
const cachedInbox = () =>
  INBOX_CACHE.read<Cached>(inboxKey([me.id], "all"), Date.now(), 1e9)?.value
    .items;

describe("InboxScreen cache", () => {
  it("paints the cached first page instantly on return", async () => {
    const first = renderWithAdapters(<InboxScreen {...inboxProps} />, {
      adapters: makeAdapters({
        lemmy: {
          account: me,
          getInbox: async () => ({ items: [notif("1", false)] }),
        },
      }),
      initialScope: "lemmy",
    });
    await screen.findByText("notification 1");
    first.unmount();
    renderWithAdapters(<InboxScreen {...inboxProps} />, {
      adapters: makeAdapters({ lemmy: { account: me, getInbox: never } }),
      initialScope: "lemmy",
    });
    expect(screen.getByText("notification 1")).toBeTruthy();
    await settle();
  });

  it("mark read patches the cache and the bell count (never resurrects unread)", async () => {
    INBOX_CACHE.write(unreadKey([me.id]), 2, Date.now());
    const markRead = jest.fn(async () => {});
    renderWithAdapters(<InboxScreen {...inboxProps} />, {
      adapters: makeAdapters({
        lemmy: {
          account: me,
          getInbox: async () => ({
            items: [notif("1", false), notif("2", false)],
          }),
          markRead,
        },
      }),
      initialScope: "lemmy",
    });
    fireEvent.press(await screen.findByText("notification 1"));
    await waitFor(() => expect(markRead).toHaveBeenCalled());
    await waitFor(() =>
      expect(
        cachedInbox()?.find((n) => n.id === notif("1", false).id)?.read,
      ).toBe(true),
    );
    expect(
      cachedInbox()?.find((n) => n.id === notif("2", false).id)?.read,
    ).toBe(false);
    expect(INBOX_CACHE.read(unreadKey([me.id]), Date.now(), 1e9)?.value).toBe(
      1,
    );
  });

  it("mark all read clears the cached page and zeroes the count", async () => {
    INBOX_CACHE.write(unreadKey([me.id]), 5, Date.now());
    const markAllRead = jest.fn(async () => {});
    renderWithAdapters(<InboxScreen {...inboxProps} />, {
      adapters: makeAdapters({
        lemmy: {
          account: me,
          getInbox: async () => ({
            items: [notif("1", false), notif("2", false)],
          }),
          markAllRead,
        },
      }),
      initialScope: "lemmy",
    });
    await screen.findByText("notification 1");
    fireEvent.press(screen.getByLabelText("Mark all as read"));
    await screen.findByText("Mark all read across 1 account?");
    fireEvent.press(screen.getAllByText("Mark all read").at(-1)!);
    await waitFor(() => expect(markAllRead).toHaveBeenCalled());
    await waitFor(() => expect(cachedInbox()?.every((n) => n.read)).toBe(true));
    expect(INBOX_CACHE.read(unreadKey([me.id]), Date.now(), 1e9)?.value).toBe(
      0,
    );
  });
});
