import { renderHook, act, waitFor } from "@testing-library/react-native";
import {
  useAsync,
  useFeed,
  useCachedAsync,
  useOffline,
  MAX_AUTO_CHAIN,
  AUTO_CHAIN_GAP_MS,
} from "../hooks";
import {
  __setOffline,
  __resetOffline,
  isOffline,
  reportConnectivityFailure,
} from "../../app/offline";
import type { Page, PageRequest } from "../../core/pagination";
import type { SwrCache, CacheRead } from "../../app/swrCache";
import { configureAnalytics } from "../../app/analytics";
import { NetworkError, RateLimitError } from "../../core/errors";
import { settle } from "./testUtils";
import { ambientPriority } from "../../core/requestBudget";

/** In-memory SwrCache double. */
function memCache(): SwrCache {
  const store = new Map<string, { ts: number; value: unknown }>();
  return {
    read<T>(key: string, atNow: number, ttlMs: number): CacheRead<T> | null {
      const e = store.get(key);
      if (!e) return null;
      const ageMs = atNow - e.ts;
      return { value: e.value as T, ageMs, fresh: ageMs <= ttlMs };
    },
    write<T>(key: string, value: T, atNow: number) {
      store.set(key, { ts: atNow, value });
    },
    remove(key: string) {
      store.delete(key);
    },
  };
}

describe("useCachedAsync key changes", () => {
  it("never shows the previous key's value for a new key (the bell's old account-set count)", async () => {
    const cache = memCache();
    cache.write("set-A", 7, Date.now());
    let release!: (n: number) => void;
    const fetcher = jest.fn((key: string) =>
      key === "set-A"
        ? Promise.resolve(7)
        : new Promise<number>((r) => (release = r)),
    );
    const { result, rerender } = renderHook(
      ({ k }: { k: string }) =>
        useCachedAsync(cache, k, 60_000, () => fetcher(k), [k]),
      { initialProps: { k: "set-A" } },
    );
    expect(result.current.data).toBe(7);
    rerender({ k: "set-B" });
    // Same render as the key change: not A's 7.
    expect(result.current.data).toBeUndefined();
    expect(result.current.loading).toBe(true);
    await act(async () => release(2));
    expect(result.current.data).toBe(2);
    // Back to A: its cached value paints at once.
    rerender({ k: "set-A" });
    expect(result.current.data).toBe(7);
    await settle();
  });
});

describe("useCachedAsync (cache-first / Reddit-politeness)", () => {
  it("cacheFirst skips the network while the cache is fresh", async () => {
    const cache = memCache();
    let calls = 0;
    const fetcher = async () => ++calls;
    const first = renderHook(() =>
      useCachedAsync(cache, "k", 60_000, fetcher, [], { cacheFirst: true }),
    );
    await waitFor(() => expect(first.result.current.data).toBe(1));
    expect(calls).toBe(1);
    // Remount within TTL: served from cache, NO second fetch.
    const second = renderHook(() =>
      useCachedAsync(cache, "k", 60_000, fetcher, [], { cacheFirst: true }),
    );
    await waitFor(() => expect(second.result.current.data).toBe(1));
    expect(calls).toBe(1); // the win: no extra Reddit hit
  });

  it("a cached value is read once per mount, and keeps its identity", async () => {
    const cache = memCache();
    cache.write("k", { rows: [1, 2, 3] }, Date.now());
    const read = jest.spyOn(cache, "read");
    const { result, rerender } = renderHook(
      ({ k }: { k: string }) =>
        useCachedAsync(cache, k, 60_000, async () => ({ rows: [9] }), [k], {
          cacheFirst: true,
        }),
      { initialProps: { k: "k" } },
    );
    const painted = result.current.data;
    await settle();
    // Drawn, and left alone: no second parse, no new objects under the rows.
    expect(result.current.data).toBe(painted);
    expect(read).toHaveBeenCalledTimes(1);
    // Coming back to the key later reads what's there now.
    rerender({ k: "other" });
    await waitFor(() => expect(result.current.data).toEqual({ rows: [9] }));
    cache.write("k", { rows: [4] }, Date.now());
    rerender({ k: "k" });
    await waitFor(() => expect(result.current.data).toEqual({ rows: [4] }));
  });

  it("default (SWR) mode always revalidates on mount", async () => {
    const cache = memCache();
    let calls = 0;
    const fetcher = async () => ++calls;
    const first = renderHook(() =>
      useCachedAsync(cache, "k", 60_000, fetcher, []),
    );
    await waitFor(() => expect(first.result.current.data).toBe(1));
    const second = renderHook(() =>
      useCachedAsync(cache, "k", 60_000, fetcher, []),
    );
    await waitFor(() => expect(second.result.current.data).toBe(2));
    expect(calls).toBe(2);
  });

  it("revalidateAfterMs: a value fetched moments ago isn't refetched; an older one is (at the visible tier)", async () => {
    const cache = memCache();
    let calls = 0;
    const tiers: (string | undefined)[] = [];
    const fetcher = async () => {
      calls++;
      return calls;
    };
    const tagged = () => {
      tiers.push(ambientPriority());
      return fetcher();
    };
    const opts = { revalidateAfterMs: 120_000 };
    cache.write("k", 0, Date.now() - 30_000); // 30 s old
    const young = renderHook(() =>
      useCachedAsync(cache, "k", 300_000, tagged, [], opts),
    );
    await settle();
    expect(young.result.current.data).toBe(0);
    expect(calls).toBe(0);
    cache.write("k", 0, Date.now() - 150_000); // 2.5 min old, still in TTL
    const older = renderHook(() =>
      useCachedAsync(cache, "k", 300_000, tagged, [], opts),
    );
    await waitFor(() => expect(older.result.current.data).toBe(1));
    expect(tiers).toEqual(["visible"]);
    // An explicit reload always fetches (and isn't a background revalidation).
    act(() => young.result.current.reload());
    await waitFor(() => expect(young.result.current.data).toBe(2));
    expect(tiers).toEqual(["visible", undefined]);
  });

  it("with a fallback, a failure is cached and says nothing about the connection", async () => {
    const cache = memCache();
    const fetcher = jest.fn(async () => {
      throw new NetworkError("lemmy.world timed out.");
    });
    const load = () =>
      renderHook(() =>
        useCachedAsync<number>(cache, "k", 60_000, fetcher, [], {
          cacheFirst: true,
          fallback: () => 3,
        }),
      );
    const { result } = load();
    await waitFor(() => expect(result.current.data).toBe(3));
    expect(result.current.error).toBeUndefined();
    load();
    await settle();
    expect(fetcher).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 2; i++) await act(async () => result.current.reload());
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(isOffline()).toBe(false);
    // Nor does it pass for an answer when Janus has worked out it's offline.
    reportConnectivityFailure();
    reportConnectivityFailure();
    await act(async () => result.current.reload());
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(isOffline()).toBe(true);
  });

  it("reload() forces a refetch past the cache-first short-circuit", async () => {
    const cache = memCache();
    let calls = 0;
    const { result } = renderHook(() =>
      useCachedAsync(cache, "k", 60_000, async () => ++calls, [], {
        cacheFirst: true,
      }),
    );
    await waitFor(() => expect(result.current.data).toBe(1));
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.data).toBe(2));
    expect(calls).toBe(2);
  });
});

describe("useCachedAsync (offline / plane mode)", () => {
  afterEach(() => __resetOffline());

  it("offline serves even a STALE cached value and skips the fetch", async () => {
    const cache = memCache();
    cache.write("k", 7, 0); // long past any TTL
    __setOffline(true);
    let calls = 0;
    const { result } = renderHook(() =>
      useCachedAsync(cache, "k", 1, async () => ++calls, []),
    );
    await waitFor(() => expect(result.current.data).toBe(7));
    expect(calls).toBe(0); // no doomed fetch, no error
    expect(result.current.error).toBeUndefined();
    expect(result.current.revalidating).toBe(false);
  });

  it("offline with NO cached value still attempts the fetch", async () => {
    __setOffline(true);
    let calls = 0;
    const { result } = renderHook(() =>
      useCachedAsync(memCache(), "k", 60_000, async () => ++calls, []),
    );
    await waitFor(() => expect(result.current.data).toBe(1));
    expect(calls).toBe(1);
  });

  it("a streak of connectivity-shaped fetch failures infers offline", async () => {
    const cache = memCache();
    const die = async () => {
      throw new TypeError("Network request failed");
    };
    const first = renderHook(() => useCachedAsync(cache, "a", 60_000, die, []));
    await waitFor(() => expect(first.result.current.error).toBeTruthy());
    expect(isOffline()).toBe(false); // one blip isn't a verdict
    const second = renderHook(() =>
      useCachedAsync(cache, "b", 60_000, die, []),
    );
    await waitFor(() => expect(second.result.current.error).toBeTruthy());
    expect(isOffline()).toBe(true); // garage mode engaged

    // The next success — any source answering — clears it.
    const third = renderHook(() =>
      useCachedAsync(cache, "c", 60_000, async () => 1, []),
    );
    await waitFor(() => expect(third.result.current.data).toBe(1));
    expect(isOffline()).toBe(false);
  });

  it("manual reload while offline forces a fetch (signals can lie)", async () => {
    const cache = memCache();
    cache.write("k", 7, 0);
    __setOffline(true);
    let calls = 0;
    const { result } = renderHook(() =>
      useCachedAsync(cache, "k", 1, async () => ++calls, []),
    );
    await waitFor(() => expect(result.current.data).toBe(7));
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.data).toBe(1));
    expect(calls).toBe(1);
  });
});

describe("useOffline", () => {
  afterEach(() => __resetOffline());

  it("tracks offline flips", async () => {
    const { result } = renderHook(() => useOffline());
    expect(result.current).toBe(false);
    act(() => __setOffline(true));
    await waitFor(() => expect(result.current).toBe(true));
    act(() => __setOffline(false));
    await waitFor(() => expect(result.current).toBe(false));
  });
});

describe("useAsync", () => {
  it("resolves data and clears loading", async () => {
    const { result } = renderHook(() => useAsync(async () => 42, []));
    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.data).toBe(42);
    expect(result.current.error).toBeUndefined();
  });

  it("captures errors", async () => {
    const { result } = renderHook(() =>
      useAsync(async () => {
        throw new Error("boom");
      }, []),
    );
    await waitFor(() => expect(result.current.error).toBeTruthy());
    expect(result.current.error?.message).toBe("boom");
  });

  it("refetches on reload", async () => {
    let calls = 0;
    const { result } = renderHook(() => useAsync(async () => ++calls, []));
    await waitFor(() => expect(result.current.data).toBe(1));
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.data).toBe(2));
  });
});

describe("useFeed", () => {
  function scriptedPager() {
    let calls = 0;
    const fetchPage = async (req: PageRequest): Promise<Page<number>> => {
      calls++;
      if (!req.cursor) return { items: [1, 2], nextCursor: "c1" };
      if (req.cursor === "c1") return { items: [3, 4] }; // no nextCursor => atEnd
      return { items: [] };
    };
    return { fetchPage, getCalls: () => calls };
  }

  it("loads the first page and exposes the cursor", async () => {
    const { fetchPage } = scriptedPager();
    const { result } = renderHook(() => useFeed(fetchPage, ["k"]));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.items).toEqual([1, 2]);
    expect(result.current.atEnd).toBe(false);
  });

  it("appends on loadMore and stops at the end", async () => {
    const { fetchPage, getCalls } = scriptedPager();
    const { result } = renderHook(() => useFeed(fetchPage, ["k"]));
    await waitFor(() => expect(result.current.items).toEqual([1, 2]));

    await act(async () => {
      await result.current.loadMore();
    });
    expect(result.current.items).toEqual([1, 2, 3, 4]);
    expect(result.current.atEnd).toBe(true);

    // loadMore past the end is a no-op (guarded).
    await act(async () => {
      await result.current.loadMore();
    });
    expect(getCalls()).toBe(2); // initial + one loadMore only
  });

  it("a runaway onEndReached chain stops after MAX_AUTO_CHAIN back-to-back loads", async () => {
    let calls = 0;
    // An endless listing whose pages add little (a sparse-media Reel).
    const fetchPage = async (req: PageRequest): Promise<Page<number>> => {
      calls++;
      const n = req.cursor ? Number(req.cursor) : 0;
      return { items: [n], nextCursor: String(n + 1) };
    };
    const { result } = renderHook(() => useFeed(fetchPage, ["k"]));
    await waitFor(() => expect(result.current.items).toEqual([0]));
    for (let i = 0; i < 10; i++)
      await act(async () => {
        await result.current.loadMore();
      });
    // 1 initial + MAX_AUTO_CHAIN back-to-back pages, then it waits.
    expect(calls).toBe(1 + MAX_AUTO_CHAIN);
    // It says it stopped, so a list too short to scroll can offer more…
    expect(result.current.morePaused).toBe(true);
    // …and asking for more starts a new run at once.
    await act(async () => {
      await result.current.loadMoreNow!();
    });
    expect(calls).toBe(2 + MAX_AUTO_CHAIN);
    expect(result.current.morePaused).toBe(false);
    calls -= 1;
    // The reader scrolls again a moment later: paging resumes.
    const later = Date.now() + AUTO_CHAIN_GAP_MS + 1;
    jest.spyOn(Date, "now").mockImplementation(() => later);
    await act(async () => {
      await result.current.loadMore();
    });
    expect(calls).toBe(2 + MAX_AUTO_CHAIN);
    jest.restoreAllMocks();
  });

  it("surfaces errors from the first page", async () => {
    const fetchPage = async (): Promise<Page<number>> => {
      throw new Error("offline");
    };
    const { result } = renderHook(() => useFeed(fetchPage, ["k"]));
    await waitFor(() => expect(result.current.error).toBeTruthy());
    expect(result.current.items).toEqual([]);
  });

  it("a failed refresh keeps the list, its cursor and end mark, and says so", async () => {
    let failing = false;
    const calls: PageRequest["cursor"][] = [];
    const fetchPage = async (req: PageRequest): Promise<Page<number>> => {
      calls.push(req.cursor);
      if (failing && !req.cursor) throw new RateLimitError(60);
      if (!req.cursor) return { items: [1, 2], nextCursor: "c1" };
      if (req.cursor === "c1") return { items: [3], nextCursor: "c2" };
      return { items: [4] };
    };
    const { result } = renderHook(() => useFeed(fetchPage, ["k"]));
    await waitFor(() => expect(result.current.items).toEqual([1, 2]));
    const { firstPageGen } = result.current;
    await act(async () => result.current.loadMore());
    expect(result.current.items).toEqual([1, 2, 3]);

    failing = true;
    await act(async () => result.current.refresh());
    expect(result.current.refreshing).toBe(false);
    expect(result.current.refreshError).toBeInstanceOf(RateLimitError);
    // `error` is the full-screen one: it must not wait around for a later
    // empty state.
    expect(result.current.error).toBeUndefined();
    expect(result.current.items).toEqual([1, 2, 3]);

    // Paging carries on from page 3, not from page 1 again.
    await act(async () => result.current.loadMore());
    expect(calls).toEqual([undefined, "c1", undefined, "c2"]);
    expect(result.current.items).toEqual([1, 2, 3, 4]);
    expect(result.current.atEnd).toBe(true);
    await act(async () => result.current.refresh());
    expect(result.current.atEnd).toBe(true);

    // Still the same list, as far as anyone keeping count is concerned.
    expect(result.current.firstPageGen).toBe(firstPageGen);

    failing = false;
    await act(async () => result.current.refresh());
    expect(result.current.firstPageGen).toBe(firstPageGen! + 1);
    expect(result.current.refreshError).toBeUndefined();
    expect(result.current.items).toEqual([1, 2]);
    expect(result.current.atEnd).toBe(false);
  });

  it("a failed refresh of an empty list is the full-screen error", async () => {
    let failing = false;
    const { result } = renderHook(() =>
      useFeed<number>(async () => {
        if (failing) throw new Error("down");
        return { items: [] };
      }, ["k"]),
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    failing = true;
    await act(async () => result.current.refresh());
    expect(result.current.error).toBeTruthy();
    expect(result.current.refreshError).toBeUndefined();
  });

  it("a successful refresh clears the old list's load-more error", async () => {
    const { result } = renderHook(() =>
      useFeed<number>(
        async (req) => {
          if (req.cursor) throw new Error("page 2 down");
          return { items: [1], nextCursor: "c1" };
        },
        ["k"],
      ),
    );
    await waitFor(() => expect(result.current.items).toEqual([1]));
    await act(async () => result.current.loadMore());
    expect(result.current.loadMoreError).toBeTruthy();
    await act(async () => result.current.refresh());
    expect(result.current.loadMoreError).toBeUndefined();
  });

  it("emits feed_page analytics only when a surface label is given", async () => {
    const events: { event: string; props?: Record<string, unknown> }[] = [];
    configureAnalytics({
      capture: (event, props) => void events.push({ event, props }),
      screen: () => {},
    });
    try {
      const { fetchPage } = scriptedPager();
      const unlabeled = renderHook(() => useFeed(fetchPage, ["k"]));
      await waitFor(() => expect(unlabeled.result.current.loading).toBe(false));
      expect(events).toEqual([]); // unlabeled feeds stay silent

      const labeled = renderHook(() =>
        useFeed(scriptedPager().fetchPage, ["k"], "home"),
      );
      await waitFor(() => expect(labeled.result.current.loading).toBe(false));
      expect(events).toHaveLength(1);
      expect(events[0].event).toBe("feed_page");
      expect(events[0].props).toMatchObject({
        surface: "home",
        mode: "initial",
        ok: true,
        count: 2,
      });

      const failing = renderHook(() =>
        useFeed(
          async () => {
            throw new RateLimitError(120);
          },
          ["k"],
          "home",
        ),
      );
      await waitFor(() => expect(failing.result.current.error).toBeTruthy());
      const fail = events.find((e) => e.props?.ok === false);
      expect(fail?.props).toMatchObject({
        error_code: "RATE_LIMITED",
        count: 0,
      });
    } finally {
      configureAnalytics(null);
    }
  });
});

describe("useFeed partial failures", () => {
  const fail = (key: string) => ({
    key,
    source: "lemmy" as const,
    instance: key,
    guest: true,
    error: new Error(`${key} down`),
  });

  it("surfaces a page's partialFailures, accumulates on load-more, resets on refresh", async () => {
    let call = 0;
    const fetchPage = async (_p: PageRequest) => {
      call += 1;
      if (call === 1)
        return { items: [1], nextCursor: "c2", partialFailures: [fail("a")] };
      if (call === 2)
        return { items: [2], nextCursor: "c3", partialFailures: [fail("b")] };
      return { items: [3], nextCursor: undefined };
    };
    const { result } = renderHook(() => useFeed<number>(fetchPage, []));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.items).toEqual([1]);
    expect(result.current.partialFailures.map((f) => f.key)).toEqual(["a"]);

    await act(async () => {
      await result.current.loadMore();
    });
    await waitFor(() => expect(result.current.items).toEqual([1, 2]));
    expect(call).toBe(2);
    expect(result.current.partialFailures.map((f) => f.key)).toEqual([
      "a",
      "b",
    ]);

    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.items).toEqual([3]));
    expect(result.current.partialFailures).toEqual([]);
  });

  it("clears a source's warning once it succeeds on a later page (okKeys)", async () => {
    let call = 0;
    const fetchPage = async (_p: PageRequest) => {
      call += 1;
      if (call === 1)
        return {
          items: [1],
          nextCursor: "c2",
          partialFailures: [fail("a"), fail("b")],
          okKeys: ["c"],
        };
      // Page 2: "a" retried and recovered; "b" still failing.
      if (call === 2)
        return {
          items: [2],
          nextCursor: "c3",
          partialFailures: [fail("b")],
          okKeys: ["a", "c"],
        };
      // Page 3: "b" recovers too.
      return { items: [3], nextCursor: "c4", okKeys: ["a", "b", "c"] };
    };
    const { result } = renderHook(() => useFeed<number>(fetchPage, []));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.partialFailures.map((f) => f.key)).toEqual([
      "a",
      "b",
    ]);

    await act(async () => {
      await result.current.loadMore();
    });
    await waitFor(() => expect(result.current.items).toEqual([1, 2]));
    expect(result.current.partialFailures.map((f) => f.key)).toEqual(["b"]);

    await act(async () => {
      await result.current.loadMore();
    });
    await waitFor(() => expect(result.current.items).toEqual([1, 2, 3]));
    expect(result.current.partialFailures).toEqual([]);
  });
});
