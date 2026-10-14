import {
  RequestBudget,
  RequestDeferredError,
  __resetBudgets,
  ambientPriority,
  atPriority,
  budgetFor,
  budgetHealthy,
  cloneJson,
  parseRateLimitHeaders,
  priorityView,
  runAtPriority,
  type DispatchContext,
  type RequestBudgetOptions,
  type RequestPriority,
} from "../requestBudget";
import { RateLimitError } from "../errors";

const flush = () => new Promise<void>((r) => setImmediate(r));

/** A budget on a manual clock with manual timers. */
function harness(opts: Partial<RequestBudgetOptions> = {}) {
  let clock = 0;
  let nextId = 1;
  const timers: { id: number; at: number; fn: () => void }[] = [];
  const b = new RequestBudget({
    label: "Test",
    minSpacingMs: 0,
    visibleSpacingMs: 0,
    backgroundSpacingMs: 0,
    now: () => clock,
    setTimer: (fn, ms) => {
      const id = nextId++;
      timers.push({ id, at: clock + ms, fn });
      return id;
    },
    clearTimer: (id) => {
      const i = timers.findIndex((t) => t.id === id);
      if (i >= 0) timers.splice(i, 1);
    },
    ...opts,
  });
  /** Advance the clock, firing due timers in order. */
  const advance = async (ms: number) => {
    const target = clock + ms;
    for (;;) {
      timers.sort((a, z) => a.at - z.at);
      const t = timers[0];
      if (!t || t.at > target) break;
      timers.shift();
      clock = t.at;
      t.fn();
      await flush();
    }
    clock = target;
    await flush();
  };
  const started: string[] = [];
  const gates = new Map<string, () => void>();
  /** A request named `name` that holds until `release(name)`. */
  const req = (
    name: string,
    priority?: RequestPriority,
    extra: {
      key?: string;
      signal?: AbortSignal;
      hold?: boolean;
      onCtx?: (c: DispatchContext) => void;
    } = {},
  ) =>
    b.schedule(
      async (ctx) => {
        started.push(name);
        extra.onCtx?.(ctx);
        if (extra.hold) await new Promise<void>((r) => gates.set(name, r));
        return name;
      },
      { priority, key: extra.key, signal: extra.signal },
    );
  const release = async (name: string) => {
    gates.get(name)?.();
    await flush();
  };
  return {
    b,
    advance,
    req,
    release,
    started,
    setClock: (t: number) => (clock = t),
  };
}

const outcome = (p: Promise<unknown>) =>
  p.then(
    (v) => ({ ok: v }),
    (e: unknown) => ({ err: e }),
  );

describe("parseRateLimitHeaders", () => {
  const h = (m: Record<string, string>) => (n: string) => m[n] ?? null;
  it("reads Reddit's x-ratelimit-* trio (remaining is a float)", () => {
    expect(
      parseRateLimitHeaders(
        h({
          "x-ratelimit-used": "12",
          "x-ratelimit-remaining": "88.0",
          "x-ratelimit-reset": "317",
        }),
      ),
    ).toEqual({ used: 12, remaining: 88, resetSeconds: 317 });
  });
  it("is null without them and ignores garbage", () => {
    expect(parseRateLimitHeaders(h({}))).toBeNull();
    expect(
      parseRateLimitHeaders(h({ "x-ratelimit-remaining": "lots" })),
    ).toBeNull();
  });
});

describe("RequestBudget — priorities", () => {
  it("runs interactive > visible > background, FIFO within a tier", async () => {
    const { req, release, started } = harness({ maxConcurrency: 1 });
    const blocker = req("blocker", "interactive", { hold: true });
    await flush();
    const all = [
      req("bg1", "background"),
      req("vis1", "visible"),
      req("int1", "interactive"),
      req("bg2", "background"),
      req("int2", "interactive"),
    ];
    await release("blocker");
    await blocker;
    await Promise.all(all);
    expect(started).toEqual(["blocker", "int1", "int2", "vis1", "bg1", "bg2"]);
  });

  it("enforces the per-tier minimum spacing", async () => {
    const { req, started, advance } = harness({
      minSpacingMs: 100,
      backgroundSpacingMs: 1000,
    });
    void req("a", "background"); // nothing in the way: goes at once
    void req("b", "background");
    void req("c", "interactive");
    await flush();
    expect(started).toEqual(["a"]);
    await advance(100); // the global gap: the interactive one jumps b
    expect(started).toEqual(["a", "c"]);
    await advance(800);
    expect(started).toEqual(["a", "c"]); // background gap is 1 s
    await advance(100);
    expect(started).toEqual(["a", "c", "b"]);
  });
});

describe("RequestBudget — header-driven pacing", () => {
  it("each tier stops at its own floor; interactive spends the reserve", async () => {
    const { b, req, started } = harness();
    // 100/window, 8 left, 300 s to reset: below the 10% reserve.
    b.observe({ used: 92, remaining: 8, resetSeconds: 300 });
    const bg = outcome(req("bg", "background"));
    const vis = outcome(req("vis", "visible"));
    const int = outcome(req("int", "interactive"));
    expect(await int).toEqual({ ok: "int" });
    expect(await bg).toMatchObject({ err: expect.any(RequestDeferredError) });
    // Visible would wait 300 s (> its 15 s max): refused as rate-limited.
    expect(await vis).toMatchObject({ err: expect.any(RateLimitError) });
    expect(started).toEqual(["int"]);
    expect(b.isHealthy()).toBe(false);
    expect(b.status()).toMatchObject({ deferred: 2, remaining: 7 });
  });

  it("a low-priority request waits for a reset that's close", async () => {
    const { b, req, started, advance } = harness();
    b.observe({ used: 95, remaining: 5, resetSeconds: 10 });
    const vis = req("vis", "visible");
    await flush();
    expect(started).toEqual([]);
    await advance(10_000); // window rolls: back to the full 100
    expect(await vis).toBe("vis");
    expect(b.status()).toMatchObject({ remaining: 99, fromHeaders: false });
  });

  it("paces proactively below a quarter of the window", async () => {
    const { b, req, started, advance } = harness();
    // 20 left, 30 s to go: spread ≈ 1.5 s apart.
    b.observe({ used: 80, remaining: 20, resetSeconds: 30 });
    void req("a", "interactive");
    void req("b", "interactive");
    await flush();
    expect(started).toEqual(["a"]);
    await advance(1000);
    expect(started).toEqual(["a"]);
    await advance(600);
    expect(started).toEqual(["a", "b"]);
  });

  it("subtracts other in-flight requests from the server's count", () => {
    const { b } = harness();
    b.observe({ used: 10, remaining: 90, resetSeconds: 60 }, 3);
    expect(b.status()).toMatchObject({ limit: 100, remaining: 87 });
  });

  it("without headers, a local window estimate stands in", async () => {
    const { b, req } = harness({ assumedLimit: 10, assumedWindowMs: 60_000 });
    for (let i = 0; i < 6; i++) await req(`i${i}`, "interactive");
    expect(b.status()).toMatchObject({
      limit: 10,
      remaining: 4,
      used: 6,
      fromHeaders: false,
    });
    // 4 left ≤ the 40% background floor: background work is shed.
    await expect(req("bg", "background")).rejects.toBeInstanceOf(
      RequestDeferredError,
    );
  });
});

describe("RequestBudget — 429 handling", () => {
  it("pauses low tiers for the server's window; interactive fails fast then probes", async () => {
    const { b, req, release, started, advance } = harness({
      probeAfterMs: 15_000,
    });
    expect(b.noteRateLimited(120_000)).toEqual({
      pausedNow: true,
      pauseSeconds: 120,
    });
    await expect(req("bg", "background")).rejects.toBeInstanceOf(
      RequestDeferredError,
    );
    await expect(req("int", "interactive")).rejects.toMatchObject({
      code: "RATE_LIMITED",
      retryAfterSeconds: 120,
    });
    expect(started).toEqual([]);

    await advance(15_000);
    // One probe at a time: the second interactive waits for its outcome.
    let ctx!: DispatchContext;
    const probe = req("probe", "interactive", {
      hold: true,
      onCtx: (c) => (ctx = c),
    });
    const second = req("second", "interactive");
    await flush();
    expect(started).toEqual(["probe"]);
    expect(ctx.probe).toBe(true);
    // The server answers the probe: the pause lifts for everyone.
    ctx.report(200, () => null);
    expect(b.pausedForSeconds()).toBe(0);
    await release("probe");
    expect(await probe).toBe("probe");
    expect(await second).toBe("second");
    expect(started).toEqual(["probe", "second"]);
  });

  it("a short pause holds (not drops) visible work until it passes", async () => {
    const { b, req, started, advance } = harness();
    b.noteRateLimited(5_000);
    const vis = req("vis", "visible");
    await flush();
    expect(started).toEqual([]);
    await advance(5_000);
    expect(await vis).toBe("vis");
  });

  it("a 429 reported through the context pauses with Retry-After, else reset", async () => {
    const { b, req } = harness();
    let ctx!: DispatchContext;
    await req("a", "interactive", { onCtx: (c) => (ctx = c) });
    const r = ctx.report(429, (n) =>
      n.toLowerCase() === "retry-after" ? "30" : null,
    );
    expect(r).toEqual({ pausedNow: true, pauseSeconds: 30 });
    expect(b.pausedForSeconds()).toBe(30);
    const r2 = ctx.report(429, (n) =>
      n === "x-ratelimit-reset" ? "10" : null,
    );
    expect(r2.pausedNow).toBe(false); // shorter than the pause in force
    expect(b.status().rateLimited).toBe(2);
  });

  it("pauseOn429: false (a Lemmy write's bucket) leaves reads alone", async () => {
    const { b, req } = harness();
    let ctx!: DispatchContext;
    await req("w", "interactive", { onCtx: (c) => (ctx = c) });
    expect(ctx.report(429, () => null, { pauseOn429: false })).toEqual({
      pausedNow: false,
      pauseSeconds: 0,
    });
    expect(b.pausedForSeconds()).toBe(0);
  });
});

describe("RequestBudget — coalescing", () => {
  it("one request for identical keys; joiners get copies", async () => {
    const { b } = harness();
    let runs = 0;
    const run = async () => {
      runs++;
      await flush();
      return { items: [1] };
    };
    const a = b.schedule(run, { key: "GET /x", clone: cloneJson });
    const c = b.schedule(run, { key: "GET /x", clone: cloneJson });
    const [ra, rc] = await Promise.all([a, c]);
    expect(runs).toBe(1);
    expect(ra).toEqual(rc);
    expect(ra).not.toBe(rc);
    expect(b.status().coalesced).toBe(1);
    // Settled: the next identical request goes out afresh.
    await b.schedule(run, { key: "GET /x" });
    expect(runs).toBe(2);
  });

  it("a higher-priority joiner promotes the queued request", async () => {
    const { req, release, started } = harness({ maxConcurrency: 1 });
    const blocker = req("blocker", "interactive", { hold: true });
    await flush();
    const bg = req("shared", "background", { key: "k" });
    const vis = req("vis", "visible");
    const joined = req("shared-joiner", "interactive", { key: "k" });
    await release("blocker");
    await Promise.all([blocker, bg, vis, joined]);
    // The shared request ran first (promoted to interactive), once.
    expect(started).toEqual(["blocker", "shared", "vis"]);
    expect(await joined).toBe("shared");
  });

  it("failures reach every joiner", async () => {
    const { b } = harness();
    const boom = async () => {
      await flush();
      throw new Error("boom");
    };
    const a = outcome(b.schedule(boom, { key: "k" }));
    const c = outcome(b.schedule(boom, { key: "k" }));
    expect(await a).toMatchObject({ err: { message: "boom" } });
    expect(await c).toMatchObject({ err: { message: "boom" } });
  });
});

describe("RequestBudget — dropping under pressure", () => {
  it("background work that waits past its max is dropped", async () => {
    const { b, req, release, advance } = harness({
      maxConcurrency: 1,
      maxWaitMs: { background: 30_000 },
    });
    const blocker = req("blocker", "interactive", { hold: true });
    await flush();
    const bg = outcome(req("bg", "background"));
    await advance(31_000);
    // The next pump (the blocker finishing) finds it stale.
    await release("blocker");
    await blocker;
    expect(await bg).toMatchObject({ err: expect.any(RequestDeferredError) });
    expect(b.status().deferred).toBe(1);
  });

  it("an aborted queued request is removed and rejects with AbortError", async () => {
    const { req, release, started } = harness({ maxConcurrency: 1 });
    const blocker = req("blocker", "interactive", { hold: true });
    await flush();
    const ctl = new AbortController();
    const queued = outcome(req("queued", "visible", { signal: ctl.signal }));
    ctl.abort();
    expect(await queued).toMatchObject({ err: { name: "AbortError" } });
    await release("blocker");
    await blocker;
    expect(started).toEqual(["blocker"]);
  });
});

describe("Budget registry — per-origin isolation", () => {
  afterEach(() => __resetBudgets());

  it("one budget per origin; a pause at one doesn't touch another", () => {
    const reddit = budgetFor("reddit", { label: "Reddit" });
    expect(budgetFor("reddit", { label: "ignored" })).toBe(reddit);
    const lemmy = budgetFor("lemmy:lemmy.world", { label: "lemmy.world" });
    expect(lemmy).not.toBe(reddit);
    reddit.noteRateLimited(60_000);
    expect(budgetHealthy("reddit")).toBe(false);
    expect(budgetHealthy("lemmy:lemmy.world")).toBe(true);
    expect(budgetHealthy("lemmy:unknown.example")).toBe(true);
    expect(lemmy.status().pausedForSeconds).toBe(0);
  });
});

describe("priority tagging", () => {
  it("runAtPriority tags only the synchronous extent", async () => {
    let seenSync: RequestPriority | undefined;
    let seenAfterAwait: RequestPriority | undefined;
    await runAtPriority("background", async () => {
      seenSync = ambientPriority();
      await flush();
      seenAfterAwait = ambientPriority();
    });
    expect(seenSync).toBe("background");
    expect(seenAfterAwait).toBeUndefined();
  });

  it("priorityView swaps one field and writes through to the target", () => {
    class A {
      transport = "base";
      n = 0;
      bump() {
        this.n++;
        return this.transport;
      }
    }
    const a = new A();
    const v = priorityView(a, "transport", "bound");
    expect(v.bump()).toBe("bound");
    expect(a.n).toBe(1); // state lives on the target
    expect(a.transport).toBe("base");
  });

  it("atPriority uses withPriority when present, else returns the adapter", () => {
    const plain = { x: 1 };
    expect(atPriority(plain, "background")).toBe(plain);
    const tagged = {
      p: "interactive" as RequestPriority,
      withPriority(p: RequestPriority) {
        return { ...this, p };
      },
    };
    expect(atPriority(tagged, "background").p).toBe("background");
  });
});
