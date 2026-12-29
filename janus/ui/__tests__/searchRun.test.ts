import { SearchRun, SEARCH_GRACE_MS, SEARCH_TIMEOUT_MS } from "../searchRun";
import type { SearchView } from "../searchRun";
import { AggregateFeedError } from "../feedFailures";
import { MAX_AUTO_CHAIN } from "../hooks";
import type { SourceAdapter } from "../../core/adapter";
import type { Page, PageRequest } from "../../core/pagination";
import { makeMockAdapter } from "./testUtils";

type Row = { id: string; dedupKey?: string };
const reddit = makeMockAdapter("reddit");
const world = makeMockAdapter("lemmy");
const hexbear = makeMockAdapter("lemmy", { instance: "hexbear.net" });

const rows = (...ids: string[]): Row[] => ids.map((id) => ({ id }));

/** A run whose every request waits for the test to answer it. */
function setup(sources: SourceAdapter[]) {
  const asked: {
    who: SourceAdapter;
    page: PageRequest;
    answer: (items: Row[], nextCursor?: string) => Promise<void>;
    fail: (e?: Error) => Promise<void>;
  }[] = [];
  const views: SearchView<Row>[] = [];
  const settled = jest.fn();
  const flush = async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  };
  const run = new SearchRun<Row>(
    sources,
    (who, page) =>
      new Promise<Page<Row>>((resolve, reject) =>
        asked.push({
          who,
          page,
          answer: (items, nextCursor) => {
            resolve({ items, nextCursor });
            return flush();
          },
          fail: (e = new Error("down")) => {
            reject(e);
            return flush();
          },
        }),
      ),
    { change: (v) => views.push(v), settled },
  );
  run.start();
  const last = () => views[views.length - 1];
  return { run, asked, views, last, settled, flush };
}
const ids = (v?: SearchView<Row>) => v?.items.map((r) => r.id);

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

describe("SearchRun", () => {
  it("gives the others a moment, then shows what's in", async () => {
    const s = setup([reddit, world]);
    await s.flush();
    await s.asked[1].answer(rows("l1", "l2"));
    expect(s.views).toHaveLength(0);
    jest.advanceTimersByTime(SEARCH_GRACE_MS);
    expect(ids(s.last())).toEqual(["l1", "l2"]);
    expect(s.last().waiting).toEqual([reddit]);
    expect(s.settled).not.toHaveBeenCalled();

    // Nobody has scrolled: the late network takes its turns from the top.
    await s.asked[0].answer(rows("r1", "r2"));
    expect(ids(s.last())).toEqual(["r1", "l1", "r2", "l2"]);
    expect(s.last().waiting).toEqual([]);
    expect(s.settled).toHaveBeenCalledTimes(1);
  });

  it("shows at once when everyone has answered", async () => {
    const s = setup([reddit, world]);
    await s.flush();
    await s.asked[0].answer(rows("r1"));
    await s.asked[1].answer([]);
    expect(ids(s.last())).toEqual(["r1"]);
    expect(s.last().atEnd).toBe(true);
  });

  it("adds a late answer below once the list is being read", async () => {
    const s = setup([reddit, world]);
    await s.flush();
    await s.asked[1].answer(rows("l1", "l2"));
    jest.advanceTimersByTime(SEARCH_GRACE_MS);
    s.run.hold();
    await s.asked[0].answer(rows("r1"));
    expect(ids(s.last())).toEqual(["l1", "l2", "r1"]);
  });

  it("a drag on the last search's results doesn't hold this one's", async () => {
    const s = setup([reddit, world]);
    await s.flush();
    s.run.hold();
    await s.asked[1].answer(rows("l1", "l2"));
    jest.advanceTimersByTime(SEARCH_GRACE_MS);
    await s.asked[0].answer(rows("r1"));
    expect(ids(s.last())).toEqual(["r1", "l1", "l2"]);
  });

  it("alternates the networks however many Lemmy instances there are, each post once", async () => {
    const s = setup([reddit, world, hexbear]);
    await s.flush();
    await s.asked[0].answer(rows("r1", "r2", "r3"));
    await s.asked[1].answer([{ id: "w1", dedupKey: "same" }, { id: "w2" }]);
    await s.asked[2].answer([{ id: "h1", dedupKey: "same" }, { id: "h2" }]);
    expect(ids(s.last())).toEqual(["r1", "w1", "r2", "w2", "r3", "h2"]);
  });

  it("pages each source from its own cursor until none has more", async () => {
    const s = setup([reddit, world]);
    await s.flush();
    await s.asked[0].answer(rows("r1"), "after-r1");
    await s.asked[1].answer(rows("l1"));
    expect(s.last().atEnd).toBe(false);
    void s.run.loadMore();
    void s.run.loadMore(); // a second onEndReached while it loads
    await s.flush();
    expect(s.last().loadingMore).toBe(true);
    expect(s.asked).toHaveLength(3);
    expect(s.asked[2].who).toBe(reddit);
    expect(s.asked[2].page.cursor).toBe("after-r1");
    await s.asked[2].answer(rows("r1", "r2"));
    expect(ids(s.last())).toEqual(["r1", "l1", "r2"]);
    expect(s.last()).toMatchObject({ loadingMore: false, atEnd: true });
  });

  it("a list that never fills doesn't page forever by itself", async () => {
    const s = setup([reddit]);
    await s.flush();
    await s.asked[0].answer(rows("r0"), "c0");
    for (let i = 1; i < 10; i++) {
      void s.run.loadMore(); // onEndReached again, right after the last page
      await s.flush();
      await s.asked[i]?.answer([], `c${i}`);
    }
    const byItself = s.asked.length;
    expect(byItself).toBeLessThanOrEqual(1 + MAX_AUTO_CHAIN);
    void s.run.loadMore(true); // "Keep looking"
    await s.flush();
    expect(s.asked).toHaveLength(byItself + 1);
  });

  it("a page that fails is asked for again by the reader, not by the list", async () => {
    const s = setup([reddit]);
    await s.flush();
    await s.asked[0].answer(rows("r1"), "c");
    const { items } = s.last();
    void s.run.loadMore();
    await s.flush();
    await s.asked[1].fail();
    expect(s.last().loadMoreError?.message).toBe("down");
    // The same array: a new one has the list ask for the next page.
    expect(s.last().items).toBe(items);
    void s.run.loadMore();
    await s.flush();
    expect(s.asked).toHaveLength(2);
    void s.run.loadMore(true); // Retry
    await s.flush();
    expect(s.last().loadMoreError).toBeUndefined();
    expect(s.asked[2].page.cursor).toBe("c");
  });

  it("names a source that failed, and asks only that one again", async () => {
    const s = setup([reddit, world]);
    await s.flush();
    await s.asked[0].fail();
    await s.asked[1].answer(rows("l1"));
    expect(s.last().error).toBeUndefined();
    expect(s.last().failures.map((f) => f.source)).toEqual(["reddit"]);
    s.run.retryFailed();
    await s.flush();
    expect(s.asked).toHaveLength(3);
    expect(s.last().failures).toEqual([]);
    await s.asked[2].answer(rows("r1"));
    expect(ids(s.last())).toEqual(["r1", "l1"]);
  });

  it("is an error only when nobody answered", async () => {
    const s = setup([reddit, world]);
    await s.flush();
    await s.asked[0].fail();
    await s.asked[1].fail();
    expect(s.last().error).toBeInstanceOf(AggregateFeedError);

    const lone = setup([reddit]);
    await lone.flush();
    await lone.asked[0].fail(new Error("refused"));
    expect(lone.last().error?.message).toBe("refused");
  });

  it("gives up on a silent source, but never on the only one", async () => {
    const s = setup([reddit, world]);
    await s.flush();
    await s.asked[1].answer(rows("l1"));
    jest.advanceTimersByTime(SEARCH_TIMEOUT_MS);
    await s.flush();
    expect(s.last().waiting).toEqual([]);
    expect(s.last().failures.map((f) => f.source)).toEqual(["reddit"]);
    expect(s.asked[0].page.signal?.aborted).toBe(true);

    const lone = setup([reddit]);
    await lone.flush();
    jest.advanceTimersByTime(SEARCH_TIMEOUT_MS * 2);
    await lone.asked[0].answer(rows("r1"));
    expect(ids(lone.last())).toEqual(["r1"]);
  });

  it("says nothing after it's stopped", async () => {
    const s = setup([reddit, world]);
    await s.flush();
    s.run.stop();
    expect(s.asked[0].page.signal?.aborted).toBe(true);
    await s.asked[0].answer(rows("r1"));
    await s.asked[1].answer(rows("l1"));
    jest.advanceTimersByTime(SEARCH_GRACE_MS);
    expect(s.views).toHaveLength(0);
    expect(s.settled).not.toHaveBeenCalled();
  });
});
