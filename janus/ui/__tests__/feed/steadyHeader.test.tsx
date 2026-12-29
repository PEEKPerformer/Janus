/**
 * The list header while you read: cards that come or go wait until the list
 * is back at the top, and what they had to say is told in a toast.
 */
import React from "react";
import { Text } from "react-native";
import {
  act,
  fireEvent,
  renderHook,
  screen,
} from "@testing-library/react-native";
import { FlashList } from "@shopify/flash-list";

import { useSteadyHeader } from "../../screens/feed/useSteadyHeader";
import { useHeldNews } from "../../screens/feed/useHeldNews";
import { useFeedSwapGate } from "../../screens/feed/useFeedCache";
import { FeedScreen } from "../../screens/FeedScreen";
import * as Toast from "../../components/Toast";
import { SettingsProvider } from "../../SettingsContext";
import type { InboxDigest } from "../../InboxPollerService";
import { DEFAULT_SETTINGS } from "../../../app/settingsStore";
import { noteAppState } from "../../../app/foregroundClock";
import { __resetFirstRunForTests, updateFirstRun } from "../../../app/firstRun";
import { ForbiddenError } from "../../../core/errors";
import { buildId, type JanusId } from "../../../core/ids";
import type { Page, PageRequest } from "../../../core/pagination";
import type { Post } from "../../../core/model";
import { mapLemmyPost } from "../../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../../sources/lemmy/__fixtures__/lemmySamples";
import {
  makeAdapters,
  mockNavigation,
  mockRoute,
  renderWithAdapters,
} from "../testUtils";

const at = (y: number) =>
  ({ nativeEvent: { contentOffset: { x: 0, y } } }) as any;

describe("useSteadyHeader", () => {
  function setup(initial: string[]) {
    let gate!: ReturnType<typeof useFeedSwapGate>;
    const hook = renderHook(
      ({ keys }: { keys: string[] }) => {
        gate = useFeedSwapGate({}, "list");
        return useSteadyHeader(
          gate,
          keys.map((key) => ({ key, node: <Text>{key}</Text> })),
        );
      },
      { initialProps: { keys: initial } },
    );
    act(() =>
      hook.result.current.onLayout({
        nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 200 } },
      } as any),
    );
    return {
      show: (keys: string[]) => hook.rerender({ keys }),
      scroll: (y: number) => act(() => gate.onScroll(at(y))),
      parts: () => hook.result.current.parts.map((p) => p.key),
      held: () => [...hook.result.current.held],
    };
  }

  it("at the top, parts come and go as they please", () => {
    const h = setup(["tip"]);
    h.show(["digest", "tip"]);
    expect(h.parts()).toEqual(["digest", "tip"]);
    h.show([]);
    expect(h.parts()).toEqual([]);
  });

  it("a part that turns up while scrolled waits for the top", () => {
    const h = setup(["flair"]);
    h.scroll(900);
    h.show(["failures", "flair"]);
    expect(h.parts()).toEqual(["flair"]);
    expect(h.held()).toEqual(["failures"]);
    h.scroll(300);
    expect(h.parts()).toEqual(["flair"]);
    h.scroll(0);
    expect(h.parts()).toEqual(["failures", "flair"]);
    expect(h.held()).toEqual([]);
  });

  it("a part that retires out of sight keeps its place until the top", () => {
    const h = setup(["tip", "flair"]);
    h.scroll(900);
    h.show(["flair"]);
    expect(h.parts()).toEqual(["tip", "flair"]);
    h.scroll(0);
    expect(h.parts()).toEqual(["flair"]);
  });

  it("dismissing a card you can still see takes it away at once", () => {
    const h = setup(["digest"]);
    h.scroll(90); // the 200pt header is partly on screen
    h.show([]);
    expect(h.parts()).toEqual([]);
  });
});

describe("useHeldNews", () => {
  const digest = {
    counts: { replies: 2, mentions: 1, messages: 0 },
    total: 3,
    accounts: ["u/me"],
    awayMs: 3600_000,
  } as InboxDigest;

  it("says each thing once, and the digest's action opens the inbox", () => {
    const toast = jest.spyOn(Toast, "showToast").mockImplementation(() => {});
    const openDigest = jest.fn();
    type P = { held: string[]; listKey?: number };
    const { rerender } = renderHook(
      ({ held, listKey = 1 }: P) =>
        useHeldNews({
          held: new Set(held),
          failureMessage: "Reddit isn't loading.",
          digest,
          openDigest,
          listKey,
          offset: () => 900,
        }),
      { initialProps: { held: [] } as P },
    );
    expect(toast).not.toHaveBeenCalled();
    rerender({ held: ["digest"] });
    expect(toast.mock.lastCall![0].message).toBe(
      "While you were away: 2 replies · 1 mention",
    );
    toast.mock.lastCall![0].action!.onPress();
    expect(openDigest).toHaveBeenCalledWith("inbox");

    rerender({ held: ["failures"] });
    expect(toast).toHaveBeenCalledTimes(2);
    // Recovered, then failing again further down the same list.
    rerender({ held: [] });
    rerender({ held: ["failures"] });
    expect(toast).toHaveBeenCalledTimes(2);
    rerender({ held: [], listKey: 2 });
    rerender({ held: ["failures"], listKey: 2 });
    expect(toast).toHaveBeenCalledTimes(3);
    toast.mockRestore();
  });
});

describe("FeedScreen", () => {
  const posts: Post[] = lemmyListFixture.posts.map((pv: unknown) =>
    mapLemmyPost(pv, "lemmy.world"),
  );

  const reddit = {
    source: "reddit",
    instance: "www.reddit.com",
  } as const;
  /** "All" over a signed-in Reddit and a guest Lemmy, each paged as given. */
  async function renderAll(pages: {
    reddit: (page: PageRequest) => Page<Post>;
    lemmy: (page: PageRequest) => Page<Post>;
  }) {
    __resetFirstRunForTests();
    updateFirstRun({ status: "legacy" });
    renderWithAdapters(
      // "All": with Reddit signed in, Subscribed would read Reddit alone.
      <SettingsProvider initial={{ ...DEFAULT_SETTINGS, defaultFeed: "all" }}>
        <Toast.ToastProvider>
          <FeedScreen
            navigation={mockNavigation as any}
            route={mockRoute(undefined) as any}
          />
        </Toast.ToastProvider>
      </SettingsProvider>,
      {
        adapters: makeAdapters({
          reddit: {
            account: {
              id: buildId({ ...reddit, kind: "user", nativeId: "me" }),
              ...reddit,
              username: "me",
              isGuest: false,
            },
            getFeed: async (_: unknown, page: PageRequest) =>
              pages.reddit(page),
          },
          lemmy: {
            getFeed: async (_: unknown, page: PageRequest) => pages.lemmy(page),
          },
        }),
        initialScope: "all",
      },
    );
    await screen.findByText("A local image post");
  }
  const list = () => screen.UNSAFE_getByType(FlashList).props as any;
  const strip = () => screen.queryByTestId("feed-partial-failure");
  const blocked = (): Page<Post> => {
    throw new ForbiddenError();
  };

  it("a source failing on page 2 doesn't push the list down: a toast now, the strip at the top", async () => {
    await renderAll({
      reddit: (page) =>
        page.cursor ? blocked() : { items: [], nextCursor: "r2" },
      lemmy: (page) => ({ items: page.cursor ? [] : posts, nextCursor: "l2" }),
    });
    act(() => list().onScroll(at(900)));
    await act(async () => list().onEndReached());
    expect(strip()).toBeNull();
    expect(screen.getByText(/^Reddit isn't loading/)).toBeTruthy();
    act(() => list().onScroll(at(0)));
    expect(strip()).toBeTruthy();
  });

  // The pill swaps in a page 1 held while the reader was scrolled down; its
  // list starts at the top, and so must its header.
  it.each([
    ["recovered: the strip goes with the old list", true],
    ["failed: the strip comes with the new list, and no toast", false],
  ])("the new-posts pill, a source having %s", async (_, recovers) => {
    let hoursLater = false;
    const newest: Post = {
      ...posts[0],
      id: `${posts[0].id}9` as JanusId,
      dedupKey: "https://lemmy.world/post/just-posted" as Post["dedupKey"],
      title: "Just posted",
      media: [],
    };
    await renderAll({
      reddit: () => (hoursLater === recovers ? { items: [] } : blocked()),
      lemmy: (page) => ({
        items: page.cursor ? [] : hoursLater ? [newest, ...posts] : posts,
      }),
    });
    expect(!!strip()).toBe(recovers);
    act(() => list().onScroll(at(900)));

    hoursLater = true;
    const now = Date.now();
    const clock = jest.spyOn(Date, "now").mockReturnValue(now + 8 * 3600_000);
    await act(async () => {
      noteAppState("background");
      noteAppState("active");
    });
    const toast = jest.spyOn(Toast, "showToast");
    await act(async () =>
      fireEvent.press(screen.getByTestId("feed-new-posts")),
    );
    expect(screen.getByText("Just posted")).toBeTruthy();
    expect(!!strip()).toBe(!recovers);
    expect(toast).not.toHaveBeenCalled();
    toast.mockRestore();
    clock.mockRestore();
  });
});
