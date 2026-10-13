import { createAiQueue, createLaneJudge, isPrefetchShed } from "../aiLensQueue";
import type { AiLensResult } from "../aiLens";

const verdict = (label: string): AiLensResult => ({
  kind: "verdict",
  verdict: {
    index: 0,
    label,
    probs: [],
    confidence: 0.9,
    peakIndex: 0,
    windows: 1,
    tokens: 60,
    truncated: false,
  },
});

/** A check whose first call blocks until released — lets tests stack a queue. */
function gatedCheck() {
  const order: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let first = true;
  const check = async (text: string): Promise<AiLensResult> => {
    if (first) {
      first = false;
      await gate;
    }
    order.push(text);
    return verdict(text);
  };
  return { check, order, release: () => release() };
}

describe("createAiQueue", () => {
  it("runs taps before auto before prefetch, FIFO within a tier", async () => {
    const { check, order, release } = gatedCheck();
    const q = createAiQueue(check, { sleep: async () => {} });
    const all = [
      q.run("first", 1), // starts immediately (blocks on the gate)
      q.run("prefetch-a", 2),
      q.run("auto-a", 1),
      q.run("tap", 0),
      q.run("prefetch-b", 2),
      q.run("auto-b", 1),
    ];
    release();
    await Promise.all(all);
    expect(order).toEqual([
      "first",
      "tap",
      "auto-a",
      "auto-b",
      "prefetch-a",
      "prefetch-b",
    ]);
  });

  it("paces only after prefetch jobs, and notifies subscribers per job", async () => {
    const sleeps: number[] = [];
    const events: number[] = [];
    const q = createAiQueue(async (t) => verdict(t), {
      prefetchPaceMs: 500,
      sleep: async (ms) => void sleeps.push(ms),
    });
    q.subscribe(() => events.push(1));
    await Promise.all([q.run("a", 2), q.run("b", 2), q.run("c", 1)]);
    expect(events).toHaveLength(3);
    // c (auto) ran first with no pacing; pacing follows each prefetch
    // that still has work queued behind it.
    expect(sleeps).toEqual([500]);
  });

  it("sheds queued prefetch work without touching higher tiers", async () => {
    const { check, order, release } = gatedCheck();
    const q = createAiQueue(check, { sleep: async () => {} });
    const kept = [q.run("first", 1), q.run("auto", 1)];
    const shed = q.run("speculative", 2);
    const shedOutcome = shed.catch((e: Error) => e.message);
    q.shedPrefetch();
    release();
    await Promise.all(kept);
    expect(await shedOutcome).toBe("prefetch shed");
    expect(order).toEqual(["first", "auto"]);
    expect(q.size()).toBe(0);
  });

  it("shedPrefetch(owner) drops only that owner's prefetch jobs", async () => {
    const { check, order, release } = gatedCheck();
    const q = createAiQueue(check, { sleep: async () => {} });
    const root = {};
    const community = {};
    const first = q.run("first", 1);
    const rootJob = q.run("root-prefetch", 2, root);
    const communityJob = q.run("community-prefetch", 2, community);
    const communityOutcome = communityJob.catch((e: unknown) => e);
    // The pushed Community screen pops: only its own backlog goes.
    q.shedPrefetch(community);
    release();
    await Promise.all([first, rootJob]);
    expect(isPrefetchShed(await communityOutcome)).toBe(true);
    expect(order).toEqual(["first", "root-prefetch"]);
  });

  it("a failing check rejects its caller but the queue keeps draining", async () => {
    const q = createAiQueue(
      async (t) => {
        if (t === "boom") throw new Error("engine sneezed");
        return verdict(t);
      },
      { sleep: async () => {} },
    );
    const results = await Promise.allSettled([
      q.run("boom", 1),
      q.run("ok", 1),
    ]);
    expect(results[0].status).toBe("rejected");
    expect(results[1].status).toBe("fulfilled");
  });
});

describe("createAiQueue — everywhere mode", () => {
  /** A check that parks every call until released one by one. */
  function parkedCheck() {
    const calls: string[] = [];
    const releases: (() => void)[] = [];
    const check = (text: string) =>
      new Promise<AiLensResult>((resolve) => {
        calls.push(text);
        releases.push(() => resolve(verdict(text)));
      });
    const releaseNext = async () => {
      releases.shift()?.();
      // Let the drain loop pick up the next job.
      for (let i = 0; i < 5; i++) await Promise.resolve();
    };
    return { check, calls, releaseNext };
  }
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it("orders the four tiers: tap, open thread, feed bodies, speculative", async () => {
    const { check, order, release } = gatedCheck();
    const q = createAiQueue(check, { sleep: async () => {} });
    const all = [
      q.run("first", 1),
      q.run("speculative", 3),
      q.run("feed-body", 2),
      q.run("thread", 1),
      q.run("tap", 0),
    ];
    release();
    await Promise.all(all);
    expect(order).toEqual([
      "first",
      "tap",
      "thread",
      "feed-body",
      "speculative",
    ]);
  });

  it("dedupes identical text into one job at the most urgent priority", async () => {
    const { check, order, release } = gatedCheck();
    const q = createAiQueue(check, { sleep: async () => {} });
    const first = q.run("first", 1);
    const spec = q.run("same comment", 3);
    const other = q.run("other", 2);
    const thread = q.run("  same comment ", 1); // trims to the same key
    expect(q.size()).toBe(2);
    release();
    const [a, b] = await Promise.all([spec, thread, other, first]);
    expect(a).toEqual(b);
    // One inference, and it jumped ahead of the prefetch tier.
    expect(order).toEqual(["first", "same comment", "other"]);
  });

  it("resolves cache hits at enqueue without queueing (peek)", async () => {
    const check = jest.fn(async (t: string) => verdict(t));
    const q = createAiQueue(check, {
      peek: (t) => (t === "cached" ? verdict("from cache") : null),
    });
    await expect(q.run("cached", 2)).resolves.toEqual(verdict("from cache"));
    expect(check).not.toHaveBeenCalled();
    expect(q.status().completed).toBe(0);
  });

  it("holds background tiers while paused, still runs taps, resumes on wake", async () => {
    const { check, calls, releaseNext } = parkedCheck();
    let lowPower = true;
    const q = createAiQueue(check, {
      throttle: (p) =>
        p === 0 || !lowPower
          ? { pause: null, paceMs: 0 }
          : { pause: "lowPower", paceMs: 0 },
      yieldNow: async () => {},
      pausePollMs: 60_000,
    });
    const statuses: (string | null)[] = [];
    q.subscribe(() => statuses.push(q.status().paused));
    const prefetch = q.run("prefetch", 2);
    const thread = q.run("thread", 1);
    await flush();
    expect(calls).toEqual([]); // both held
    expect(q.status().paused).toBe("lowPower");

    // A tap during the hold runs immediately.
    const tap = q.run("tap", 0);
    await flush();
    expect(calls).toEqual(["tap"]);
    await releaseNext();
    await expect(tap).resolves.toEqual(verdict("tap"));
    await flush();
    expect(calls).toEqual(["tap"]); // background work still held

    // Low Power Mode turns off → a condition change wakes the queue.
    lowPower = false;
    q.wake();
    await flush();
    expect(calls).toEqual(["tap", "thread"]);
    expect(q.status().paused).toBeNull();
    await releaseNext();
    await flush();
    await releaseNext();
    await Promise.all([prefetch, thread]);
    expect(calls).toEqual(["tap", "thread", "prefetch"]);
    expect(statuses).toContain("lowPower");
    expect(statuses[statuses.length - 1]).toBeNull();
  });

  it("subscribes to condition changes only while held", async () => {
    let held = true;
    let wakeFn: (() => void) | null = null;
    const unsub = jest.fn();
    const q = createAiQueue(async (t) => verdict(t), {
      throttle: () =>
        held ? { pause: "thermal", paceMs: 0 } : { pause: null, paceMs: 0 },
      wakeSignal: (wake) => {
        wakeFn = wake;
        return unsub;
      },
      yieldNow: async () => {},
      pausePollMs: 60_000,
    });
    const job = q.run("hot", 1);
    await flush();
    expect(wakeFn).not.toBeNull();
    expect(unsub).not.toHaveBeenCalled();
    held = false;
    wakeFn!(); // e.g. the thermal-state notification
    await expect(job).resolves.toEqual(verdict("hot"));
    expect(unsub).toHaveBeenCalledTimes(1);
  });

  it("re-checks a held queue on the poll even without an event", async () => {
    jest.useFakeTimers();
    try {
      let held = true;
      const q = createAiQueue(async (t) => verdict(t), {
        throttle: () =>
          held
            ? { pause: "background", paceMs: 0 }
            : { pause: null, paceMs: 0 },
        yieldNow: async () => {},
        pausePollMs: 5_000,
      });
      const job = q.run("later", 2);
      await Promise.resolve();
      held = false; // foregrounded, but the event was missed
      await jest.advanceTimersByTimeAsync(5_000);
      await expect(job).resolves.toEqual(verdict("later"));
    } finally {
      jest.useRealTimers();
    }
  });

  it("cancel(owner) drops that screen's work at every tier — even while held", async () => {
    const q = createAiQueue(async (t) => verdict(t), {
      throttle: (p) =>
        p === 0
          ? { pause: null, paceMs: 0 }
          : { pause: "background", paceMs: 0 },
      yieldNow: async () => {},
      pausePollMs: 60_000,
    });
    const thread = {};
    const feed = {};
    const a = q.run("thread-comment", 1, thread).catch((e: unknown) => e);
    const b = q.run("thread-body", 2, thread).catch((e: unknown) => e);
    const c = q.run("feed-body", 2, feed);
    const cOutcome = c.catch((e: unknown) => e);
    await flush();
    q.cancel(thread);
    expect(isPrefetchShed(await a)).toBe(true);
    expect(isPrefetchShed(await b)).toBe(true);
    expect(q.size()).toBe(1); // the feed's job survives
    q.cancel(feed);
    expect(isPrefetchShed(await cOutcome)).toBe(true);
    expect(q.size()).toBe(0);
    await flush();
    expect(q.status()).toMatchObject({
      pending: 0,
      running: false,
      paused: null,
    });
  });

  it("a shared job survives one owner's cancel while another still waits", async () => {
    const { check, order, release } = gatedCheck();
    const q = createAiQueue(check, { sleep: async () => {} });
    const first = q.run("first", 1);
    const thread = {};
    const feed = {};
    const fromThread = q.run("shared", 1, thread).catch((e: unknown) => e);
    const fromFeed = q.run("shared", 3, feed);
    q.cancel(thread);
    release();
    await first;
    await expect(fromFeed).resolves.toEqual(verdict("shared"));
    expect(isPrefetchShed(await fromThread)).toBe(true);
    expect(order).toEqual(["first", "shared"]);
  });

  it("paces per the throttle and a tap cuts the breather short", async () => {
    let wakeSleep: (() => void) | null = null;
    const sleeps: number[] = [];
    const ran: string[] = [];
    const q = createAiQueue(
      async (t) => {
        ran.push(t);
        return verdict(t);
      },
      {
        throttle: (p) => ({ pause: null, paceMs: p === 0 ? 0 : 800 }),
        // A breather that only ends when the test says so.
        sleep: (ms) =>
          new Promise<void>((r) => {
            sleeps.push(ms);
            wakeSleep = r;
          }),
        yieldNow: async () => {},
      },
    );
    const a = q.run("a", 2);
    const b = q.run("b", 2);
    await a;
    await flush();
    expect(sleeps).toEqual([800]); // breathing before b
    const tap = q.run("tap", 0); // cuts the breather
    await tap;
    expect(ran).toEqual(["a", "tap"]);
    await flush();
    // b is still speculative work: it takes its breather again after the tap.
    expect(sleeps).toEqual([800, 800]);
    wakeSleep!();
    await b;
    expect(ran).toEqual(["a", "tap", "b"]);
  });

  it("yields a macrotask after instant jobs so a run of cache hits can't starve the UI", async () => {
    const yields: number[] = [];
    const q = createAiQueue(async (t) => verdict(t), {
      yieldNow: async () => void yields.push(1),
      // A frozen clock: every job measures 0 ms, i.e. "instant". On the wall
      // clock a starved worker (full parallel run) can stretch a job past the
      // 16 ms instant threshold, and then it rightly doesn't yield.
      now: () => 0,
    });
    await Promise.all([q.run("a", 1), q.run("b", 1), q.run("c", 1)]);
    expect(yields.length).toBe(2); // between jobs, not after the last
  });

  it("coalesces subscriber notifications when notifyMs is set", async () => {
    jest.useFakeTimers();
    try {
      const events: number[] = [];
      const q = createAiQueue(async (t) => verdict(t), {
        notifyMs: 150,
        yieldNow: async () => {},
      });
      q.subscribe(() => events.push(1));
      await Promise.all([q.run("a", 1), q.run("b", 1), q.run("c", 1)]);
      expect(events).toHaveLength(0);
      await jest.advanceTimersByTimeAsync(150);
      expect(events).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it("reports status: pending, running, completed", async () => {
    const { check, calls, releaseNext } = parkedCheck();
    const q = createAiQueue(check, { yieldNow: async () => {} });
    const jobs = [q.run("a", 1), q.run("b", 1)];
    await flush();
    expect(calls).toEqual(["a"]);
    expect(q.status()).toMatchObject({ pending: 1, running: true });
    await releaseNext();
    await flush();
    await releaseNext();
    await Promise.all(jobs);
    expect(q.status()).toMatchObject({
      pending: 0,
      running: false,
      completed: 2,
    });
  });
});

describe("long sessions: the queue is bounded", () => {
  it("past maxPending, the oldest speculative job is shed (never taps / open thread)", async () => {
    const { check, release } = gatedCheck();
    const q = createAiQueue(check, { sleep: async () => {}, maxPending: 3 });
    const running = q.run("running", 1); // occupies the lane
    await Promise.resolve();
    const thread = q.run("thread", 1);
    const oldFeed = q.run("old-feed", 2);
    const oldSpec = q.run("old-spec", 3);
    const newFeed = q.run("new-feed", 2); // 4 waiting → shed one
    await expect(oldSpec).rejects.toThrow("prefetch shed");
    expect(q.size()).toBe(3);
    const newer = q.run("newer-feed", 2); // shed the oldest feed body next
    await expect(oldFeed).rejects.toThrow("prefetch shed");
    release();
    await expect(
      Promise.all([running, thread, newFeed, newer]),
    ).resolves.toHaveLength(4);
  });
});

describe("createLaneJudge (the Plane Mode packer's AI scan)", () => {
  it("rides the lane at its priority, and skips instead of waiting on a held lane", async () => {
    const check = jest.fn(async (t: string) => verdict(t));
    let paused = false;
    const q = createAiQueue(check, {
      throttle: (p) =>
        paused && p > 0
          ? { pause: "lowPower", paceMs: 0 }
          : { pause: null, paceMs: 0 },
      yieldNow: async () => {},
      pausePollMs: 60_000,
    });
    const judge = createLaneJudge(q, { priority: 3, isHeld: () => paused });
    await expect(judge("hello")).resolves.toEqual(verdict("hello"));
    paused = true;
    await expect(judge("held")).resolves.toBeNull();
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("a hold that lands while the job is queued drops it (the pack never stalls)", async () => {
    const { check, release } = gatedCheck();
    let paused = false;
    const q = createAiQueue(check, {
      throttle: (p) =>
        paused && p > 0
          ? { pause: "lowPower", paceMs: 0 }
          : { pause: null, paceMs: 0 },
      yieldNow: async () => {},
      sleep: async () => {},
      pausePollMs: 60_000,
    });
    const blocker = q.run("blocker", 1);
    await Promise.resolve();
    const judge = createLaneJudge(q, { priority: 3, isHeld: () => false });
    const pending = judge("queued");
    paused = true; // Low Power switched on while it waited
    release();
    await blocker;
    await expect(pending).resolves.toBeNull();
    expect(q.size()).toBe(0);
    // …and the lane doesn't sit "held" on an empty queue (with a poll timer
    // pending) until the next poll.
    await new Promise((r) => setTimeout(r, 0));
    expect(q.status()).toMatchObject({ paused: null, running: false });
  });

  it("engine failures still reject (only 'cancelled' is swallowed)", async () => {
    const q = createAiQueue(
      async () => {
        throw new Error("engine");
      },
      { yieldNow: async () => {} },
    );
    const judge = createLaneJudge(q, { priority: 3, isHeld: () => false });
    await expect(judge("x")).rejects.toThrow("engine");
  });
});
