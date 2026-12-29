import { createAiPrefetcher, type PrefetchDeps } from "../aiPrefetch";
import { COMMENTS_CACHE, commentsCacheKey } from "../../app/contentCaches";
import {
  createAiQueue,
  type AiQueue,
  type AiPriority,
} from "../../app/aiLensQueue";
import type { Post } from "../../core/model";
import { unjudgeableReason } from "../../app/aiLens";
import { budgetFor } from "../../core/requestBudget";

const LONG = "x".repeat(400);

const post = (nativeId: string, over: Partial<Post> = {}): Post =>
  ({
    id: `reddit:www.reddit.com:post:${nativeId}`,
    source: "reddit",
    instance: "www.reddit.com",
    title: `Post ${nativeId}`,
    community: {
      id: "reddit:www.reddit.com:community:churning",
      handle: "r/churning",
    },
    commentCount: 0,
    body: {},
    media: [],
    createdAt: 1,
    ...over,
  }) as unknown as Post;

function makeDeps(over: Partial<PrefetchDeps> = {}) {
  const ran: { text: string; priority: AiPriority }[] = [];
  const queue: AiQueue = {
    run: async (text, priority) => {
      ran.push({ text, priority });
      return { kind: "verdict", verdict: {} as never };
    },
    size: () => 0,
    shedPrefetch: () => {},
    cancel: () => {},
    status: () => ({ pending: 0, running: false, paused: null, completed: 0 }),
    subscribe: () => () => {},
    wake: () => {},
  };
  const getComments = jest.fn(async () => ({
    items: [
      { id: "c1", score: 5, body: { text: `root one ${LONG}` } },
      { id: "c2", score: 9, body: { text: `root two ${LONG}` } },
      { id: "c3", parentId: "c1", score: 99, body: { text: `reply ${LONG}` } },
    ],
    nextCursor: undefined,
  }));
  const deps: PrefetchDeps = {
    adapterForEntity: jest.fn(() => ({ getComments }) as never),
    resolveSort: jest.fn(async () => "top"),
    queue,
    now: () => 1_000,
    // Depth tests opt out of the per-source cap and the budget gate (both
    // tested on their own below).
    sourceThreadCap: {},
    budgetOk: () => true,
    ...over,
  };
  return { deps, ran, getComments };
}

describe("createAiPrefetcher", () => {
  it("queues long post bodies at prefetch priority, once per post", async () => {
    const { deps, ran } = makeDeps();
    const prefetch = createAiPrefetcher(deps);
    const page = [
      post("a", { body: { text: LONG } } as Partial<Post>),
      post("b", { body: { text: "short" } } as Partial<Post>), // skipped: short
      post("c"), // skipped: no body
    ];
    await prefetch(page);
    await prefetch(page); // second page render — no double work
    expect(ran).toEqual([{ text: LONG, priority: 2 }]);
  });

  it("fetches comments for the busiest threads, caches them, judges top roots", async () => {
    const { deps, ran, getComments } = makeDeps({ threadCap: 1, rootsCap: 1 });
    const prefetch = createAiPrefetcher(deps);
    const busy = post("busy", { commentCount: 50 } as Partial<Post>);
    await prefetch([busy, post("quiet", { commentCount: 2 } as Partial<Post>)]);
    expect(getComments).toHaveBeenCalledTimes(1);
    // The page a thread open would ask for, not a shorter one.
    expect(getComments).toHaveBeenCalledWith(busy.id, { sort: "top" });
    // Highest-scored ROOT (not the hot reply), capped at 1.
    expect(ran.map((r) => r.text)).toEqual([`root two ${LONG}`]);
    // And the comments page now warms the exact key PostScreen reads.
    expect(
      COMMENTS_CACHE.read(
        commentsCacheKey("reddit", busy.id, "top"),
        1_000,
        60_000,
      ),
    ).toBeTruthy();
  });

  it("speculative thread comments queue BELOW feed bodies", async () => {
    const { deps, ran } = makeDeps({ threadCap: 1 });
    await createAiPrefetcher(deps)([
      post("busy", {
        commentCount: 50,
        body: { text: LONG },
      } as Partial<Post>),
    ]);
    expect(ran[0]).toEqual({ text: LONG, priority: 2 });
    expect(ran.slice(1).every((r) => r.priority === 3)).toBe(true);
  });

  it("Neural Engine depth: more threads and EVERY fetched root", async () => {
    const { deps, ran, getComments } = makeDeps({ fast: () => true });
    const page = Array.from({ length: 8 }, (_, i) =>
      post(`t${i}`, { commentCount: 10 + i } as Partial<Post>),
    );
    await createAiPrefetcher(deps)(page);
    expect(getComments).toHaveBeenCalledTimes(6);
    // Both roots of every thread (the CPU budget would also take 2 here, so
    // check the per-thread count against the uncapped root set).
    expect(ran).toHaveLength(6 * 2);
  });

  it("CPU depth keeps the 4-thread budget", async () => {
    const { deps, getComments } = makeDeps({ fast: () => false });
    const page = Array.from({ length: 8 }, (_, i) =>
      post(`u${i}`, { commentCount: 10 + i } as Partial<Post>),
    );
    await createAiPrefetcher(deps)(page);
    expect(getComments).toHaveBeenCalledTimes(4);
  });

  it("reuses a fresh comments cache instead of refetching", async () => {
    const { deps, getComments } = makeDeps({ threadCap: 1 });
    const busy = post("warm", { commentCount: 50 } as Partial<Post>);
    COMMENTS_CACHE.write(
      commentsCacheKey("reddit", busy.id, "top"),
      { items: [{ id: "c9", score: 1, body: { text: LONG } }] },
      1_000,
    );
    await createAiPrefetcher(deps)([busy]);
    expect(getComments).not.toHaveBeenCalled();
  });

  it("skips the network tier entirely when offline", async () => {
    const { deps, getComments } = makeDeps({ isOffline: () => true });
    await createAiPrefetcher(deps)([
      post("busy", { commentCount: 50 } as Partial<Post>),
    ]);
    expect(getComments).not.toHaveBeenCalled();
  });

  it("pictures don't make a text long enough to judge", async () => {
    const { deps, ran } = makeDeps();
    const photo = `![](https://preview.redd.it/a.jpeg?s=${"0".repeat(200)})`;
    await createAiPrefetcher(deps)([
      post("p", { body: { text: `mine ${photo}` } } as Partial<Post>),
      post("q", { body: { text: `${LONG} ${photo}` } } as Partial<Post>),
    ]);
    expect(ran.map((r) => r.text.slice(0, 4))).toEqual(["xxxx"]);
  });

  it("remembers too-short and failed texts so rows stop 'judging…' (and they don't re-queue)", async () => {
    const SHORTISH = "y".repeat(200); // ≥ MIN_BODY_CHARS, < 48 tokens
    const BROKEN = "z".repeat(300);
    const ran: string[] = [];
    const { deps } = makeDeps({
      queue: {
        ...makeDeps().deps.queue,
        run: async (text: string) => {
          ran.push(text);
          if (text === BROKEN) throw new Error("engine failed");
          return { kind: "too-short", tokens: 40 };
        },
      },
    });
    const prefetch = createAiPrefetcher(deps);
    await prefetch([
      post("s", { body: { text: SHORTISH } } as Partial<Post>),
      post("f", { body: { text: BROKEN } } as Partial<Post>),
    ]);
    await new Promise((r) => setTimeout(r, 0));
    expect(unjudgeableReason(SHORTISH)).toBe("too-short");
    expect(unjudgeableReason(BROKEN)).toBe("failed");
    // A fresh prefetcher (new screen) doesn't queue them again this session.
    await createAiPrefetcher(deps)([
      post("s2", { body: { text: SHORTISH } } as Partial<Post>),
    ]);
    expect(ran).toEqual([SHORTISH, BROKEN]);
  });

  it("Low Power (a held lane) skips the comment-page fetches, and retries them later", async () => {
    let held = true;
    const { deps, getComments } = makeDeps({ isHeld: () => held });
    const prefetch = createAiPrefetcher(deps);
    const busy = post("busy", { commentCount: 50 } as Partial<Post>);
    await prefetch([busy]);
    expect(getComments).not.toHaveBeenCalled();
    held = false;
    await prefetch([busy]);
    expect(getComments).toHaveBeenCalledTimes(1);
  });

  it("tags jobs with its owner and re-enqueues anything that gets shed", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const judged: string[] = [];
    const queue = createAiQueue(
      async (t) => {
        if (t === "blocker") await gate;
        judged.push(t);
        return { kind: "too-short", tokens: 1 };
      },
      { sleep: async () => {} },
    );
    const owner = {};
    const other = {};
    const { deps } = makeDeps({ queue, owner, isOffline: () => true });
    const prefetch = createAiPrefetcher(deps);
    const blocker = queue.run("blocker", 1); // holds the lane
    const page = [post("a", { body: { text: LONG } } as Partial<Post>)];
    await prefetch(page);
    // Another screen shedding its own work leaves ours queued...
    queue.shedPrefetch(other);
    expect(queue.size()).toBe(1);
    // ...but shedding ours drops it, and the post is forgotten as "seen".
    queue.shedPrefetch(owner);
    expect(queue.size()).toBe(0);
    await Promise.resolve();
    await Promise.resolve();
    await prefetch(page); // next render of the same page
    expect(queue.size()).toBe(1);
    release();
    await blocker;
    await new Promise((r) => setTimeout(r, 0));
    expect(judged).toEqual(["blocker", LONG]);
  });

  describe("request budget", () => {
    const busyPage = (prefix: string, source = "reddit") =>
      Array.from({ length: 8 }, (_, i) =>
        post(`${prefix}${i}`, {
          commentCount: 10 + i,
          ...(source === "lemmy"
            ? {
                id: `lemmy:lemmy.world:post:${prefix}${i}`,
                source: "lemmy",
                instance: "lemmy.world",
              }
            : {}),
        } as Partial<Post>),
      );

    it("Reddit gets at most SOURCE_THREAD_CAP (2) threads per page by default", async () => {
      const { deps, getComments } = makeDeps({
        fast: () => true,
        sourceThreadCap: undefined,
      });
      await createAiPrefetcher(deps)(busyPage("r"));
      expect(getComments).toHaveBeenCalledTimes(2);
    });

    it("Lemmy keeps the engine depth", async () => {
      const { deps, getComments } = makeDeps({
        fast: () => true,
        sourceThreadCap: undefined,
      });
      await createAiPrefetcher(deps)(busyPage("l", "lemmy"));
      expect(getComments).toHaveBeenCalledTimes(6);
    });

    it("fetches through a BACKGROUND-priority view of the adapter", async () => {
      const seen: string[] = [];
      const getComments = jest.fn(async () => ({
        items: [],
        nextCursor: undefined,
      }));
      const adapter = {
        getComments,
        withPriority: (p: string) => {
          seen.push(p);
          return adapter;
        },
      };
      const { deps } = makeDeps({
        threadCap: 1,
        adapterForEntity: jest.fn(() => adapter as never),
      });
      await createAiPrefetcher(deps)(busyPage("p"));
      expect(seen).toEqual(["background"]);
      expect(getComments).toHaveBeenCalledTimes(1);
    });

    it("a strained budget skips the fetch, and a later page retries the thread", async () => {
      let healthy = false;
      const { deps, getComments } = makeDeps({
        threadCap: 1,
        budgetOk: () => healthy,
      });
      const prefetch = createAiPrefetcher(deps);
      const page = busyPage("s");
      await prefetch(page);
      expect(getComments).not.toHaveBeenCalled();
      healthy = true;
      await prefetch(page);
      expect(getComments).toHaveBeenCalledTimes(1);
    });

    it("the default gate reads the shared Reddit budget", async () => {
      budgetFor("reddit", { label: "Reddit" }).noteRateLimited(60_000);
      const { deps, getComments } = makeDeps({
        threadCap: 2,
        budgetOk: undefined,
      });
      await createAiPrefetcher(deps)(busyPage("g"));
      expect(getComments).not.toHaveBeenCalled();
    });
  });
});
