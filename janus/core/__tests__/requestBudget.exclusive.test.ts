/**
 * RequestBudget.acquireExclusive — the Reddit account switch's lock: while a
 * switch swaps the shared cookie jar, nothing but the switch's own validation
 * may reach Reddit.
 */
import {
  ExclusiveTimeoutError,
  heldLease,
  RequestBudget,
  type RequestLease,
} from "../requestBudget";
import { SessionSwitchError } from "../errors";

const flush = () => new Promise<void>((r) => setImmediate(r));

function harness() {
  const timers: { id: number; fn: () => void }[] = [];
  let nextId = 1;
  const b = new RequestBudget({
    label: "Test",
    minSpacingMs: 0,
    visibleSpacingMs: 0,
    backgroundSpacingMs: 0,
    maxConcurrency: 1,
    setTimer: (fn) => {
      const id = nextId++;
      timers.push({ id, fn });
      return id;
    },
    clearTimer: (id) => {
      const i = timers.findIndex((t) => t.id === id);
      if (i >= 0) timers.splice(i, 1);
    },
  });
  const started: string[] = [];
  const gates = new Map<string, () => void>();
  const req = (name: string, hold = false) =>
    b.schedule(async () => {
      started.push(name);
      if (hold) await new Promise<void>((r) => gates.set(name, r));
      return name;
    });
  const release = async (name: string) => {
    gates.get(name)?.();
    await flush();
  };
  /** Fire every pending timer (the hold's drain timeout). */
  const fireTimers = async () => {
    for (const t of timers.splice(0)) t.fn();
    await flush();
  };
  return { b, req, release, started, fireTimers };
}

describe("RequestBudget exclusive hold (account switch)", () => {
  it("refuses queued requests, waits for in-flight ones, then lets only the holder through", async () => {
    const h = harness();
    const inFlight = h.req("old-feed", true); // dispatched (concurrency 1)
    // Waiting behind it (outcome captured now: it settles during acquire).
    const queued = h.req("old-queued").catch((e: unknown) => e);
    await flush();
    expect(h.started).toEqual(["old-feed"]);

    let lease: RequestLease | null = null;
    const taking = h.b.acquireExclusive().then((l) => (lease = l));
    // Queued work was asked for as the outgoing account: refused, never sent.
    expect(await queued).toBeInstanceOf(SessionSwitchError);
    // New work while held: refused too.
    await expect(h.req("during-swap")).rejects.toBeInstanceOf(
      SessionSwitchError,
    );
    await flush();
    // The in-flight request still owns the jar: the hold isn't taken yet.
    expect(lease).toBeNull();
    await h.release("old-feed");
    await expect(inFlight).resolves.toBe("old-feed");
    await taking;
    expect(lease).not.toBeNull();
    expect(h.b.isHeld()).toBe(true);

    // The switch's own validation passes (issued synchronously in run()).
    await expect(lease!.run(() => h.req("validate"))).resolves.toBe("validate");
    // Anything else still bounces.
    await expect(h.req("sneaky")).rejects.toBeInstanceOf(SessionSwitchError);

    lease!.release();
    expect(h.b.isHeld()).toBe(false);
    await expect(h.req("new-feed")).resolves.toBe("new-feed");
    expect(h.started).toEqual(["old-feed", "validate", "new-feed"]);
  });

  it("gives up (and holds nothing) when in-flight work doesn't settle in time", async () => {
    const h = harness();
    void h.req("stuck", true);
    await flush();
    const taking = h.b.acquireExclusive(1000).catch((e: unknown) => e);
    await flush();
    await h.fireTimers();
    expect(await taking).toBeInstanceOf(ExclusiveTimeoutError);
    expect(h.b.isHeld()).toBe(false);
    await h.release("stuck");
  });

  it("is one holder at a time; release is idempotent", async () => {
    const h = harness();
    const lease = await h.b.acquireExclusive();
    await expect(h.b.acquireExclusive()).rejects.toThrow(/already held/);
    lease.release();
    lease.release();
    const again = await h.b.acquireExclusive();
    again.release();
  });

  it("a request issued after an await inside run() is NOT the holder's", async () => {
    const h = harness();
    const lease = await h.b.acquireExclusive();
    const late = lease.run(async () => {
      await Promise.resolve();
      return h.req("after-await");
    });
    await expect(late).rejects.toBeInstanceOf(SessionSwitchError);
    lease.release();
  });

  it("the holder's own work can carry the hold past an await", async () => {
    const h = harness();
    const lease = await h.b.acquireExclusive();
    // Taken synchronously inside run(), re-entered after the await.
    const late = lease.run(() => {
      const hold = heldLease();
      return (async () => {
        await Promise.resolve();
        return hold!(() => h.req("after-await"));
      })();
    });
    await expect(late).resolves.toBe("after-await");
    // It carries nothing to anyone else, and nothing outside run().
    await expect(h.req("sneaky")).rejects.toBeInstanceOf(SessionSwitchError);
    expect(heldLease()).toBeUndefined();
    lease.release();
  });

  it("a carried hold lets nothing through under the next switch's", async () => {
    const h = harness();
    const first = await h.b.acquireExclusive();
    const hold = first.run(() => heldLease())!;
    first.release();
    // Released: the budget is open to everyone, the carrier included.
    await expect(hold(() => h.req("after-release"))).resolves.toBe(
      "after-release",
    );
    const second = await h.b.acquireExclusive();
    await expect(hold(() => h.req("stale"))).rejects.toBeInstanceOf(
      SessionSwitchError,
    );
    second.release();
  });
});
