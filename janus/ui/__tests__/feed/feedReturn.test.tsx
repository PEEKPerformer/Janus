/**
 * Coming back to a feed after a while: it catches up behind the list, swaps
 * at the top or offers the "N new posts" pill, and only the feed on screen
 * asks.
 */
import React from "react";
import {
  act,
  fireEvent,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { FlashList } from "@shopify/flash-list";

import {
  CATCH_UP_RETRY_MS,
  useFeed,
  type FeedPageCacheOptions,
} from "../../hooks";
import { useFeedReturn } from "../../screens/feed/useFeedCache";
import { FeedScreen } from "../../screens/FeedScreen";
import { hideFromFeeds } from "../../postState";
import { ToastProvider } from "../../components/Toast";
import { SettingsProvider } from "../../SettingsContext";
import {
  DEFAULT_SETTINGS,
  type JanusSettings,
} from "../../../app/settingsStore";
import { FEED_CACHE, FEED_FRESH_MS } from "../../../app/feedCache";
import {
  __resetForegroundClock,
  noteAppState,
} from "../../../app/foregroundClock";
import { __resetFirstRunForTests, updateFirstRun } from "../../../app/firstRun";
import { GatedContentError, RateLimitError } from "../../../core/errors";
import { ambientPriority } from "../../../core/requestBudget";
import { buildId } from "../../../core/ids";
import type { Page, PageRequest } from "../../../core/pagination";
import type { Post } from "../../../core/model";
import type { SourceAdapter } from "../../../core/adapter";
import { mapLemmyPost } from "../../../sources/lemmy/mappers";
import { lemmyListFixture } from "../../../sources/lemmy/__fixtures__/lemmySamples";
import {
  makeAdapters,
  mockNavigation,
  mockRoute,
  renderWithAdapters,
  settle,
} from "../testUtils";

/** Move the clock `ms` ahead of now (it keeps ticking). */
function later(ms: number) {
  const base = Date.now();
  const real = jest.requireActual("perf_hooks").performance;
  const from = real.now();
  jest
    .spyOn(Date, "now")
    .mockImplementation(() => base + ms + Math.round(real.now() - from));
}

/** Leave the app and come back. */
const comeBack = () =>
  act(async () => {
    noteAppState("background");
    noteAppState("active");
  });

beforeEach(() => __resetForegroundClock());
afterEach(() => jest.restoreAllMocks());

type Item = { id: string };
const item = (id: string): Item => ({ id });
const ids = (xs: Item[]) => xs.map((x) => x.id);
const cacheOpts = (
  over: Partial<FeedPageCacheOptions<Item>> = {},
): FeedPageCacheOptions<Item> => ({
  cache: FEED_CACHE,
  key: "guest::feed|return",
  freshMs: FEED_FRESH_MS,
  keyOf: (i) => i.id,
  ...over,
});

describe("useFeed.catchUp", () => {
  it("refetches page 1 only once it's older than freshMs", async () => {
    let page = 0;
    const fetchPage = jest.fn(async (_: PageRequest) => ({
      items: [item(`p${++page}`)],
    }));
    const { result } = renderHook(() =>
      useFeed(fetchPage, ["k"], undefined, cacheOpts()),
    );
    await waitFor(() => expect(ids(result.current.items)).toEqual(["p1"]));
    await act(async () => result.current.catchUp!());
    expect(fetchPage).toHaveBeenCalledTimes(1);

    later(FEED_FRESH_MS + 1);
    await act(async () => result.current.catchUp!());
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(ids(result.current.items)).toEqual(["p2"]);
    // That page is fresh now: coming back again soon costs nothing.
    await act(async () => result.current.catchUp!());
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  it("holds what's new, without counting posts the filters hide", async () => {
    let items = [item("a")];
    const { result } = renderHook(() =>
      useFeed(
        async () => ({ items }),
        ["k"],
        undefined,
        cacheOpts({
          canSwap: () => false,
          wouldShow: (i) => !i.id.startsWith("muted"),
        }),
      ),
    );
    await waitFor(() => expect(ids(result.current.items)).toEqual(["a"]));
    items = [item("muted1"), item("b"), item("a")];
    later(FEED_FRESH_MS + 1);
    await act(async () => result.current.catchUp!());
    expect(ids(result.current.items)).toEqual(["a"]);
    expect(result.current.pendingCount).toBe(1);
    // A held page goes stale as well: the next return replaces it.
    items = [item("d"), item("c"), item("b"), item("a")];
    later(FEED_FRESH_MS + 1);
    await act(async () => result.current.catchUp!());
    expect(result.current.pendingCount).toBe(3);
  });

  it("a failure is said out loud: the posts are from hours ago", async () => {
    let failing = false;
    const { result } = renderHook(() =>
      useFeed<Item>(
        async () => {
          if (failing) throw new Error("down");
          return { items: [item("a")], nextCursor: "c1" };
        },
        ["k"],
        undefined,
        cacheOpts(),
      ),
    );
    await waitFor(() => expect(ids(result.current.items)).toEqual(["a"]));
    failing = true;
    later(FEED_FRESH_MS + 1);
    await act(async () => result.current.catchUp!());
    expect(result.current.refreshError?.message).toBe("down");
    expect(ids(result.current.items)).toEqual(["a"]);
    expect(result.current.atEnd).toBe(false);
    // Asking again, quietly.
    failing = false;
    await act(async () => result.current.refreshQuietly!());
    expect(result.current.refreshError).toBeUndefined();
  });

  it("over posts too: a failed catch-up waits before the next one, Retry doesn't", async () => {
    let error: Error | undefined;
    const asked: (string | undefined)[] = [];
    const fetchPage = jest.fn(async (): Promise<Page<Item>> => {
      asked.push(ambientPriority());
      if (error) throw error;
      return { items: [item("a")] };
    });
    const { result } = renderHook(() =>
      useFeed(fetchPage, ["k"], undefined, cacheOpts()),
    );
    await waitFor(() => expect(ids(result.current.items)).toEqual(["a"]));
    const catchUp = () => act(async () => result.current.catchUp!());

    error = new RateLimitError(600);
    later(FEED_FRESH_MS + 1);
    await catchUp();
    expect(fetchPage).toHaveBeenCalledTimes(2);
    const said = result.current.refreshError;
    expect(said).toBe(error);
    // Closing one post after another comes back to this feed each time.
    await catchUp();
    later(CATCH_UP_RETRY_MS + 1);
    await catchUp();
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(result.current.refreshError).toBe(said);
    // The reader's own Retry isn't held, nor queued behind their other
    // requests the way a catch-up is.
    error = new Error("down");
    await act(async () => result.current.refreshQuietly!());
    expect(fetchPage).toHaveBeenCalledTimes(3);
    expect(asked.slice(1)).toEqual(["visible", "interactive"]);

    // That one had no wait of its own: a minute. A failed pull-to-refresh
    // holds the next catch-up as well.
    await act(async () => result.current.refresh());
    expect(fetchPage).toHaveBeenCalledTimes(4);
    await catchUp();
    expect(fetchPage).toHaveBeenCalledTimes(4);
    later(CATCH_UP_RETRY_MS + 1);
    await catchUp();
    expect(fetchPage).toHaveBeenCalledTimes(5);
  });

  it("a quiet refresh says how it went, and a page loading further down doesn't stop it", async () => {
    let answer: () => Promise<Page<Item>> = async () => ({
      items: [item("a")],
      nextCursor: "c1",
    });
    let engaged = false;
    const { result } = renderHook(() =>
      useFeed<Item>(
        (req) => (req.cursor ? new Promise(() => {}) : answer()),
        ["k"],
        undefined,
        cacheOpts({ canSwap: () => !engaged }),
      ),
    );
    await waitFor(() => expect(ids(result.current.items)).toEqual(["a"]));
    const quietly = async (next: typeof answer) => {
      answer = next;
      let said: string | undefined;
      await act(async () => {
        said = await result.current.refreshQuietly!();
      });
      return said;
    };
    const page = (...xs: string[]) => ({
      items: xs.map(item),
      nextCursor: "c1",
    });
    act(() => void result.current.loadMore());
    expect(result.current.loadingMore).toBe(true);
    expect(await quietly(async () => page("a"))).toBe("same");
    expect(await quietly(async () => page("b", "a"))).toBe("new");
    expect(ids(result.current.items)).toEqual(["b", "a"]);
    engaged = true;
    expect(await quietly(async () => page("c", "b"))).toBe("new");
    expect(result.current.pendingCount).toBe(1);
    // A source missing from it: "nothing new" would be a guess.
    const partial = { ...page("a"), partialFailures: [{ key: "reddit" }] };
    expect(await quietly(async () => partial)).toBe("partial");
    expect(await quietly(() => Promise.reject(new Error("down")))).toBe(
      "failed",
    );
    // A pull-to-refresh has the spinner, and its own word if it fails.
    answer = () => new Promise(() => {});
    act(() => result.current.refresh());
    expect(await quietly(answer)).toBe("superseded");
  });

  it("one feed's rate limit doesn't hold up the next feed", async () => {
    const two = "guest::feed|two";
    let limited = false;
    const fetchPage = jest.fn(async (): Promise<Page<Item>> => {
      if (limited) throw new RateLimitError(7200);
      return { items: [item("fresh")] };
    });
    const { result, rerender } = renderHook(
      ({ key }: { key: string }) =>
        useFeed(
          fetchPage,
          [key],
          undefined,
          // Painted without a request of its own, so only catchUp can ask.
          cacheOpts({ key, revalidateAfterMs: 60_000 }),
        ),
      { initialProps: { key: "guest::feed|one" } },
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    limited = true;
    await act(async () => result.current.refresh());
    limited = false;
    FEED_CACHE.write(two, { items: [item("b")] }, Date.now());
    rerender({ key: two });
    expect(ids(result.current.items)).toEqual(["b"]);
    later(FEED_FRESH_MS + 1);
    await act(async () => result.current.catchUp!());
    expect(fetchPage).toHaveBeenCalledTimes(3);
    expect(ids(result.current.items)).toEqual(["fresh"]);
  });

  it("retries an error screen after a minute, but not a gate or inside a rate limit", async () => {
    let error: Error = new Error("down");
    const fetchPage = jest.fn(async (): Promise<Page<Item>> => {
      throw error;
    });
    const { result } = renderHook(() =>
      useFeed(fetchPage, ["k"], undefined, cacheOpts()),
    );
    await waitFor(() => expect(result.current.error).toBeTruthy());
    await act(async () => result.current.catchUp!());
    expect(fetchPage).toHaveBeenCalledTimes(1);
    error = new RateLimitError(600);
    later(CATCH_UP_RETRY_MS + 1);
    await act(async () => result.current.catchUp!());
    expect(fetchPage).toHaveBeenCalledTimes(2);

    later(CATCH_UP_RETRY_MS + 1);
    await act(async () => result.current.catchUp!());
    expect(fetchPage).toHaveBeenCalledTimes(2);

    error = new GatedContentError();
    later(600_001);
    await act(async () => result.current.catchUp!());
    expect(fetchPage).toHaveBeenCalledTimes(3);
    later(600_001);
    await act(async () => result.current.catchUp!());
    expect(fetchPage).toHaveBeenCalledTimes(3);
  });

  it("does nothing offline (no cache key)", async () => {
    const fetchPage = jest.fn(async () => ({ items: [item("a")] }));
    const { result } = renderHook(() =>
      useFeed(fetchPage, ["k"], undefined, cacheOpts({ key: null })),
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    later(FEED_FRESH_MS * 10);
    await act(async () => result.current.catchUp!());
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });
});

describe("useFeedReturn", () => {
  it("only the focused feed asks when the app returns; the rest on focus", () => {
    let focused = false;
    const focus: (() => void)[] = [];
    const navigation = {
      isFocused: () => focused,
      addListener: (_: "focus", fn: () => void) => {
        focus.push(fn);
        return () => {};
      },
    };
    const rearm = jest.fn();
    const catchUp = jest.fn();
    const { unmount } = renderHook(() =>
      useFeedReturn({ navigation, rearm, catchUp }),
    );
    noteAppState("background");
    noteAppState("active");
    expect(catchUp).not.toHaveBeenCalled();
    // Back to it from the post on top: it was being read, so no rearm.
    focused = true;
    focus[0]();
    expect(catchUp).toHaveBeenCalledTimes(1);
    expect(rearm).not.toHaveBeenCalled();
    noteAppState("background");
    noteAppState("active");
    expect(catchUp).toHaveBeenCalledTimes(2);
    expect(rearm).toHaveBeenCalledTimes(1);
    unmount();
    noteAppState("background");
    noteAppState("active");
    expect(catchUp).toHaveBeenCalledTimes(2);
  });
});

const posts: Post[] = lemmyListFixture.posts.map((pv: unknown) =>
  mapLemmyPost(pv, "lemmy.world"),
);
const fresh = (n: number): Post => ({
  ...posts[0],
  id: buildId({
    source: "lemmy",
    instance: "lemmy.world",
    kind: "post",
    nativeId: `${9000 + n}`,
  }),
  dedupKey: `https://lemmy.world/post/${9000 + n}` as Post["dedupKey"],
  title: `Fresh ${n}`,
  media: [],
  externalLink: undefined,
});

describe("FeedScreen after hours away", () => {
  beforeEach(() => {
    __resetFirstRunForTests();
    updateFirstRun({ status: "legacy" });
  });

  function renderFeed(
    getFeed: SourceAdapter["getFeed"],
    settings: Partial<JanusSettings> = {},
  ) {
    return renderWithAdapters(
      <SettingsProvider initial={{ ...DEFAULT_SETTINGS, ...settings }}>
        <ToastProvider>
          <FeedScreen
            navigation={{ ...mockNavigation, isFocused: () => true } as any}
            route={mockRoute(undefined) as any}
          />
        </ToastProvider>
      </SettingsProvider>,
      {
        adapters: makeAdapters({ lemmy: { getFeed } }),
        initialSource: "lemmy",
      },
    );
  }
  const list = () => screen.UNSAFE_getByType(FlashList).props as any;
  const scrollTo = (y: number) =>
    act(() => list().onScroll({ nativeEvent: { contentOffset: { x: 0, y } } }));

  it("at the top: the fresh posts are simply there", async () => {
    let items = posts;
    renderFeed(async () => ({ items, nextCursor: "c" }));
    await screen.findByText("A local image post");
    items = [fresh(1), ...posts];
    later(8 * 3600_000);
    await comeBack();
    expect(await screen.findByText("Fresh 1")).toBeTruthy();
    expect(screen.queryByTestId("feed-new-posts")).toBeNull();
  });

  it.each(["list", "gallery"] as const)(
    "%s, scrolled: the list stays and the pill offers what's new",
    async (view) => {
      let items = posts;
      renderFeed(async (_, page) => ({ items: page.cursor ? [] : items }), {
        defaultFeedView: view,
        collapseCrossNetwork: false,
      });
      await screen.findByLabelText(/A local image post/);
      // Both layouts listen for the status-bar tap (useStatusBarReturn).
      expect(list().onScrollToTop).toBeInstanceOf(Function);
      scrollTo(900);
      items = [
        { ...fresh(1), media: posts[0].media },
        { ...fresh(2), media: posts[0].media },
        ...posts,
      ];
      later(8 * 3600_000);
      await comeBack();
      expect(await screen.findByText("2 new posts")).toBeTruthy();
      expect(screen.queryByLabelText(/Fresh 1/)).toBeNull();
      const before = list();
      await act(async () =>
        fireEvent.press(screen.getByTestId("feed-new-posts")),
      );
      expect(screen.getByLabelText(/Fresh 1/)).toBeTruthy();
      expect(list()).not.toBe(before);
      expect(screen.queryByTestId("feed-new-posts")).toBeNull();
    },
  );

  it("the pill counts only posts this feed would show", async () => {
    let items = posts;
    renderFeed(async (_, page) => ({ items: page.cursor ? [] : items }), {
      filters: { ...DEFAULT_SETTINGS.filters, keywords: ["spoiler"] },
    });
    await screen.findByText("A local image post");
    scrollTo(900);
    items = [fresh(1), { ...fresh(2), title: "Finale spoiler" }, ...posts];
    later(8 * 3600_000);
    await comeBack();
    expect(await screen.findByText("1 new post")).toBeTruthy();
  });

  it("the pill counts cards: no other instance's copy, no hidden post, no repost of a card", async () => {
    let items = [...posts, fresh(3)];
    renderFeed(async (_, page) => ({ items: page.cursor ? [] : items }));
    await screen.findByText("A local image post");
    act(() => hideFromFeeds([fresh(2)]));
    scrollTo(900);
    const viaMl = (p: Post): Post => ({
      ...p,
      instance: "lemmy.ml",
      id: p.id.replace("lemmy.world", "lemmy.ml") as Post["id"],
    });
    const repost = { ...fresh(4), externalLink: posts[1].externalLink };
    expect(repost.externalLink).toBeTruthy();
    const twice = [fresh(1), fresh(2), fresh(3)].flatMap((p) => [p, viaMl(p)]);
    items = [...twice, repost, ...posts];
    later(8 * 3600_000);
    await comeBack();
    expect(await screen.findByText("1 new post")).toBeTruthy();
    // Nothing would be new: no pill, though the page is.
    items = [viaMl(posts[0]), ...posts, viaMl(fresh(3))];
    later(8 * 3600_000);
    await comeBack();
    expect(screen.queryByTestId("feed-new-posts")).toBeNull();
  });

  it("at the top but touched meanwhile: the card under the finger stays put", async () => {
    let answer: (p: Page<Post>) => void = () => {};
    let first = true;
    renderFeed(() => {
      if (first) {
        first = false;
        return Promise.resolve({ items: posts });
      }
      return new Promise((r) => (answer = r));
    });
    const card = await screen.findByText("A local image post");
    later(8 * 3600_000);
    await comeBack();
    fireEvent(card, "touchStart");
    await act(async () => answer({ items: [fresh(1), ...posts] }));
    expect(screen.queryByText("Fresh 1")).toBeNull();
    expect(screen.getByText("1 new post")).toBeTruthy();
  });

  it("a quick trip out of the app asks for nothing", async () => {
    const getFeed = jest.fn(async () => ({ items: posts }));
    renderFeed(getFeed);
    await screen.findByText("A local image post");
    later(5 * 60_000);
    await comeBack();
    expect(getFeed).toHaveBeenCalledTimes(1);
    await settle();
  });
});
