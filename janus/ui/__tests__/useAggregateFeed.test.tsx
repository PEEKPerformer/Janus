import { act, renderHook, waitFor } from "@testing-library/react-native";

import {
  AUTO_CHAIN_GAP_MS,
  MAX_AUTO_CHAIN,
  useAggregateFeed,
  type AggregateSource,
} from "../hooks";
import type { Page, PageRequest } from "../../core/pagination";
import { NetworkError, NotAuthenticatedError } from "../../core/errors";

interface Item {
  id: string;
  at: number;
  n?: number;
}
const item = (id: string, at: number, n?: number): Item => ({ id, at, n });
const lemmy = (instance: string) => ({ source: "lemmy" as const, instance });
const ids = (items: Item[]) => items.map((i) => i.id);

function feedOf(
  sources: AggregateSource<Item>[],
  merge?: (a: Item, b: Item) => Item,
) {
  return renderHook(() =>
    useAggregateFeed<Item>(
      sources,
      (i) => i.id,
      (i) => i.at,
      ["k"],
      undefined,
      merge,
    ),
  );
}

afterEach(() => jest.restoreAllMocks());

describe("useAggregateFeed paging", () => {
  it("an item that comes back on an older page goes through merge", async () => {
    const fetch = async (req: PageRequest): Promise<Page<Item>> =>
      req.cursor
        ? { items: [item("bob", 1, 1)] }
        : { items: [item("bob", 9, 2)], nextCursor: 2 };
    const { result } = feedOf([{ key: "a", fetch }], (held, next) => ({
      ...(next.at > held.at ? next : held),
      n: (held.n ?? 0) + (next.n ?? 0),
    }));
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    await act(async () => result.current.loadMore());
    expect(result.current.items).toEqual([item("bob", 9, 3)]);
  });

  it("stops a runaway onEndReached chain, and pages on when asked", async () => {
    let calls = 0;
    // Pages that add nothing, as an inbox filtered to unread ones does.
    const fetch = async (): Promise<Page<Item>> => ({
      items: [],
      nextCursor: ++calls + 1,
    });
    const { result } = feedOf([{ key: "a", fetch }]);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.morePaused).toBe(false);
    for (let i = 0; i < 10; i++)
      await act(async () => result.current.loadMore());
    expect(calls).toBe(1 + MAX_AUTO_CHAIN);
    expect(result.current.morePaused).toBe(true);
    // The button isn't held back by the pause a scroll needs.
    await act(async () => result.current.loadMoreNow());
    expect(calls).toBe(2 + MAX_AUTO_CHAIN);
    expect(result.current.morePaused).toBe(false);
    // And scrolling a moment later pages on too.
    const later = Date.now() + AUTO_CHAIN_GAP_MS + 1;
    jest.spyOn(Date, "now").mockImplementation(() => later);
    await act(async () => result.current.loadMore());
    expect(calls).toBe(3 + MAX_AUTO_CHAIN);
  });
});

describe("useAggregateFeed failures", () => {
  it("names the source that failed while the others show, until it answers", async () => {
    let down = true;
    const { result } = feedOf([
      {
        key: "a",
        origin: lemmy("lemmy.world"),
        fetch: async () => ({ items: [item("a1", 2)] }),
      },
      {
        key: "b",
        origin: lemmy("hexbear.net"),
        fetch: async () => {
          if (down) throw new NetworkError("Couldn't reach hexbear.net.");
          return { items: [item("b1", 1)] };
        },
      },
    ]);
    await waitFor(() => expect(ids(result.current.items)).toEqual(["a1"]));
    expect(result.current.error).toBeUndefined();
    expect(result.current.partialFailures).toMatchObject([
      { key: "b", source: "lemmy", instance: "hexbear.net" },
    ]);
    down = false;
    await act(async () => result.current.refresh());
    expect(ids(result.current.items)).toEqual(["a1", "b1"]);
    expect(result.current.partialFailures).toEqual([]);
  });

  it("a next page nobody answers waits for the button, not for the list", async () => {
    let down = true;
    const fetch = jest.fn(async (req: PageRequest): Promise<Page<Item>> => {
      if (!req.cursor) return { items: [item("p1", 9)], nextCursor: 2 };
      if (down) throw new NetworkError("Network request failed");
      return { items: [item("p2", 8)], nextCursor: 3 };
    });
    const { result } = feedOf([{ key: "a", fetch }]);
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    const { items } = result.current;
    await act(async () => result.current.loadMore());
    expect(result.current.loadMoreError).toBeInstanceOf(NetworkError);
    expect(result.current.loadingMore).toBe(false);
    // The same array: a new one has the list ask for the next page.
    expect(result.current.items).toBe(items);
    await act(async () => result.current.loadMore());
    expect(fetch).toHaveBeenCalledTimes(2);
    down = false;
    await act(async () => result.current.loadMoreNow());
    expect(ids(result.current.items)).toEqual(["p1", "p2"]);
    expect(result.current.loadMoreError).toBeUndefined();
    await act(async () => result.current.loadMore());
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it("a pull-to-refresh nobody answers keeps the list and its place", async () => {
    let down = false;
    const fetch = async (req: PageRequest): Promise<Page<Item>> => {
      if (down) throw new NetworkError("Network request failed");
      const n = Number(req.cursor ?? 1);
      return { items: [item(`p${n}`, 10 - n)], nextCursor: n + 1 };
    };
    const { result } = feedOf([
      { key: "a", origin: lemmy("lemmy.world"), fetch },
    ]);
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    await act(async () => result.current.loadMore());
    down = true;
    await act(async () => result.current.refresh());
    expect(ids(result.current.items)).toEqual(["p1", "p2"]);
    expect(result.current.refreshing).toBe(false);
    expect(result.current.error).toBeInstanceOf(NetworkError);
    expect(result.current.partialFailures).toHaveLength(1);
    down = false;
    await act(async () => result.current.loadMoreNow());
    expect(ids(result.current.items)).toEqual(["p1", "p2", "p3"]);
  });
});

describe("useAggregateFeed.catchUp", () => {
  it("clears the error of a page 1 nobody answered, or says the new one", async () => {
    let error: Error | null = new NotAuthenticatedError();
    const { result } = feedOf([
      {
        key: "a",
        origin: lemmy("lemmy.world"),
        fetch: async () => {
          if (error) throw error;
          return { items: [] };
        },
      },
    ]);
    await waitFor(() =>
      expect(result.current.error).toBeInstanceOf(NotAuthenticatedError),
    );
    error = new NetworkError("Couldn't reach lemmy.world.");
    await act(async () => result.current.catchUp("a"));
    expect(result.current.partialFailures).toMatchObject([{ key: "a", error }]);
    error = null;
    await act(async () => result.current.catchUp("a"));
    expect(result.current.error).toBeUndefined();
    expect(result.current.partialFailures).toEqual([]);
  });

  it("lays one source's fresh page 1 over the list, losing nothing", async () => {
    let page1 = [item("a2", 2)];
    const a = jest.fn(
      async (req: PageRequest): Promise<Page<Item>> =>
        req.cursor
          ? { items: [item("a1", 1)] }
          : { items: page1, nextCursor: 2 },
    );
    const b = jest.fn(
      async (): Promise<Page<Item>> => ({
        items: [item("b1", 3)],
      }),
    );
    const { result } = feedOf([
      { key: "a", fetch: a },
      { key: "b", fetch: b },
    ]);
    await waitFor(() => expect(result.current.items).toHaveLength(2));
    await act(async () => result.current.loadMore());
    page1 = [item("a3", 9), item("a2", 2, 7)];
    await act(async () => result.current.catchUp("a"));
    expect(ids(result.current.items)).toEqual(["a3", "b1", "a2", "a1"]);
    expect(result.current.items[2].n).toBe(7);
    expect(b).toHaveBeenCalledTimes(1);
    // Paging still ends where it had ended.
    expect(result.current.atEnd).toBe(true);
  });

  it("a catch-up that fails leaves the list alone", async () => {
    let down = false;
    const { result } = feedOf([
      {
        key: "a",
        origin: lemmy("lemmy.world"),
        fetch: async () => {
          if (down) throw new NetworkError("Network request failed");
          return { items: [item("a1", 1)] };
        },
      },
    ]);
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    down = true;
    await act(async () => result.current.catchUp());
    expect(ids(result.current.items)).toEqual(["a1"]);
    expect(result.current.error).toBeUndefined();
    expect(result.current.partialFailures).toEqual([]);
  });
});
