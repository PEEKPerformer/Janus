import { cachedVerdict, type AiLensResult } from "./aiLens";
import {
  aiLensFastPath,
  readConditions,
  subscribeConditions,
  throttleFor,
  type AiPriority,
  type PauseReason,
  type Throttle,
} from "./aiLensConditions";
import { checkTextWithAiLens } from "./aiLensService";
import { getPangramState } from "./pangramModel";

export type { AiPriority } from "./aiLensConditions";

/**
 * The single lane every AI Lens inference drives through. A 355M forward
 * pass owns the CPU/ANE while it runs, so concurrent checks (a tap during
 * an auto scan during a feed prefetch) would just fight each other. One
 * serialized queue with priorities instead:
 *
 *   0 tap          the user is literally waiting — jumps everything, never held
 *   1 auto         the open thread: post body + every comment
 *   2 prefetch     feed post bodies as pages load
 *   3 speculative  comments of threads you haven't opened yet
 *
 * Politeness lives in a `throttle(priority)` hook consulted before EVERY job
 * (see aiLensConditions.throttleFor): it can hold a tier (backgrounded, Low
 * Power Mode, hot phone) or ask for a breather (CPU engines). A held queue
 * sleeps until `wake()` — fired by condition changes, by a new job (a tap
 * must never wait behind a pause) or by a slow poll in case a change event
 * was missed.
 *
 * Never blocks the UI: the native forward pass runs off the JS thread, and a
 * job that finished without leaving the JS thread (cache hits, too-short
 * refusals) is followed by a macrotask yield, so a run of instant jobs can't
 * chain into one long microtask burst.
 *
 * Dedupe: identical text (after trim) shares one job — a feed prefetch and
 * the thread scan asking about the same comment cost one inference, and the
 * job takes the most urgent of its waiters' priorities. Anything already in
 * the verdict cache resolves at enqueue without touching the queue (`peek`).
 *
 * Cancellation: `cancel(owner)` drops everything one screen asked for;
 * `shedPrefetch(owner?)` drops only speculative tiers (≥ 2). Dropped waiters
 * reject with an {@link AiJobCancelledError}.
 */

/** Rejection for waiters dropped by {@link AiQueue.cancel}. */
export class AiJobCancelledError extends Error {
  constructor(message = "AI Lens check cancelled") {
    super(message);
    this.name = "AiJobCancelledError";
  }
}

/** Rejection for prefetch waiters dropped by {@link AiQueue.shedPrefetch}. */
export class PrefetchShedError extends AiJobCancelledError {
  constructor() {
    super("prefetch shed");
    this.name = "PrefetchShedError";
  }
}

/** True for any dropped (shed or cancelled) job — it was never judged. */
export function isPrefetchShed(e: unknown): boolean {
  return e instanceof AiJobCancelledError;
}
export const isAiJobCancelled = isPrefetchShed;

interface Waiter {
  priority: AiPriority;
  /** Who enqueued it — lets one screen drop its own work only. */
  owner?: object;
  resolve: (r: AiLensResult) => void;
  reject: (e: unknown) => void;
}

interface Job {
  text: string;
  key: string;
  seq: number;
  waiters: Waiter[];
  /** Most urgent waiter's priority (kept current on join / sweep). */
  priority: AiPriority;
}

export interface AiQueueStatus {
  /** Jobs waiting (excluding the one running). */
  pending: number;
  /** A check is in flight right now. */
  running: boolean;
  /** Why the queue is holding work, if it is. */
  paused: PauseReason | null;
  /** Jobs completed this session (including failures). */
  completed: number;
}

export interface AiQueue {
  /**
   * Enqueue and await one judgement. `owner` tags the waiter so
   * {@link cancel} / {@link shedPrefetch} can drop just that screen's work.
   */
  run(
    text: string,
    priority: AiPriority,
    owner?: object,
  ): Promise<AiLensResult>;
  /** Pending jobs (excluding the one running). */
  size(): number;
  /**
   * Drop queued speculative work (priority ≥ 2), rejecting with
   * {@link PrefetchShedError}. With an `owner`, only that owner's — a pushed
   * Community screen unmounting must not shed the root feed's backlog.
   */
  shedPrefetch(owner?: object): void;
  /** Drop every waiter `owner` enqueued, at any priority (leaving a screen). */
  cancel(owner: object): void;
  status(): AiQueueStatus;
  /** Fires after completed judgements (coalesced when `notifyMs` is set) and
   * on pause/resume — feeds re-read the verdict cache, settings re-render. */
  subscribe(fn: () => void): () => void;
  /** Re-evaluate a held queue now (conditions changed). */
  wake(): void;
}

export interface AiQueueOptions {
  /** Legacy pacing: breather before speculative (≥ 2) jobs when no
   * `throttle` is given. */
  prefetchPaceMs?: number | (() => number);
  /** Guardrails + pacing, consulted before every job. */
  throttle?: (priority: AiPriority) => Throttle;
  sleep?: (ms: number) => Promise<void>;
  /** Macrotask yield after an instant job (default: setTimeout 0). */
  yieldNow?: () => Promise<void>;
  /** Cache lookup at enqueue — a hit resolves without queueing. */
  peek?: (text: string) => AiLensResult | null;
  /** Subscribe to "conditions changed" while the queue is held. */
  wakeSignal?: (wake: () => void) => () => void;
  /** Re-check a held queue this often even without a wake (default 30 s). */
  pausePollMs?: number;
  /** Coalesce subscriber notifications to at most one per this many ms
   * (default 0: notify synchronously after every job). */
  notifyMs?: number;
  /**
   * Most jobs waiting at once (default {@link MAX_PENDING}). Past it, the
   * OLDEST speculative work (priority ≥ 2, least urgent tier first) is shed
   * — a long scroll session queued thousands of feed bodies nobody will
   * see again. Taps and the open thread are never shed for room.
   */
  maxPending?: number;
  now?: () => number;
}

/** A job that returns faster than this never left the JS thread. */
const INSTANT_MS = 16;
/** Default cap on waiting jobs (see AiQueueOptions.maxPending). */
export const MAX_PENDING = 400;

export function createAiQueue(
  check: (text: string) => Promise<AiLensResult>,
  opts: AiQueueOptions = {},
): AiQueue {
  const paceOpt = opts.prefetchPaceMs;
  const legacyPace = () =>
    typeof paceOpt === "function" ? paceOpt() : (paceOpt ?? 800);
  const throttle =
    opts.throttle ??
    ((p: AiPriority): Throttle => ({
      pause: null,
      paceMs: p >= 2 ? legacyPace() : 0,
    }));
  const sleep =
    opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const yieldNow =
    opts.yieldNow ?? (() => new Promise<void>((r) => setTimeout(r, 0)));
  const now = opts.now ?? Date.now;
  const pollMs = opts.pausePollMs ?? 30_000;
  const notifyMs = opts.notifyMs ?? 0;
  const maxPending = opts.maxPending ?? MAX_PENDING;

  const jobs: Job[] = [];
  const byKey = new Map<string, Job>();
  const listeners = new Set<() => void>();
  let current: Job | null = null;
  let seq = 0;
  let running = false;
  let paused: PauseReason | null = null;
  let completed = 0;

  // --- notifications -------------------------------------------------------
  let notifyTimer: ReturnType<typeof setTimeout> | null = null;
  const fire = () => {
    notifyTimer = null;
    listeners.forEach((fn) => {
      try {
        fn();
      } catch {
        /* a listener must never stall the queue */
      }
    });
  };
  const notify = () => {
    if (!listeners.size) return;
    if (notifyMs <= 0) return fire();
    if (!notifyTimer) notifyTimer = setTimeout(fire, notifyMs);
  };

  // --- holding / waking ----------------------------------------------------
  let wakeResolve: (() => void) | null = null;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let unsubscribeWake: (() => void) | null = null;
  const wake = () => {
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = null;
    const r = wakeResolve;
    wakeResolve = null;
    r?.();
  };
  const waitForWake = () =>
    new Promise<void>((resolve) => {
      wakeResolve = resolve;
      pollTimer = setTimeout(wake, pollMs);
      // A held lane's re-check must not hold a process open (Node/Jest only).
      (pollTimer as { unref?: () => void }).unref?.();
    });
  const setPaused = (reason: PauseReason | null) => {
    if (reason === paused) return;
    paused = reason;
    if (reason && !unsubscribeWake && opts.wakeSignal)
      unsubscribeWake = opts.wakeSignal(wake);
    if (!reason && unsubscribeWake) {
      unsubscribeWake();
      unsubscribeWake = null;
    }
    notify();
  };

  // A tap arriving during a breather cuts it short.
  let preempt: (() => void) | null = null;
  const breather = (ms: number) =>
    new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        preempt = null;
        resolve();
      };
      preempt = finish;
      void sleep(ms).then(finish);
    });

  // --- job bookkeeping -----------------------------------------------------
  const minPriority = (waiters: Waiter[]): AiPriority =>
    waiters.reduce<AiPriority>(
      (min, w) => (w.priority < min ? w.priority : min),
      3,
    );
  const priorityOf = (job: Job): AiPriority => job.priority;

  const best = (): Job | undefined => {
    let pick: Job | undefined;
    let pickP: AiPriority = 3;
    for (const job of jobs) {
      const p = priorityOf(job);
      if (!pick || p < pickP || (p === pickP && job.seq < pick.seq)) {
        pick = job;
        pickP = p;
      }
    }
    return pick;
  };

  const removeJob = (job: Job) => {
    const i = jobs.indexOf(job);
    if (i >= 0) jobs.splice(i, 1);
    if (byKey.get(job.key) === job) byKey.delete(job.key);
  };

  /** Reject + remove the waiters matching `drop`; empty queued jobs go too. */
  const dropWaiters = (
    drop: (w: Waiter) => boolean,
    error: () => AiJobCancelledError,
  ) => {
    const sweep = (job: Job) => {
      const keep: Waiter[] = [];
      for (const w of job.waiters) {
        if (drop(w)) w.reject(error());
        else keep.push(w);
      }
      job.waiters = keep;
      job.priority = minPriority(keep);
    };
    for (const job of [...jobs]) {
      sweep(job);
      if (!job.waiters.length) removeJob(job);
    }
    // The running job finishes regardless; its dropped waiters just stop
    // listening (the verdict still lands in the cache — work isn't wasted).
    if (current) sweep(current);
    wake(); // a held queue whose work vanished should notice and exit
    notify();
  };

  /** Over the cap: shed the oldest job of the least urgent speculative tier. */
  const shedForRoom = () => {
    while (jobs.length > maxPending) {
      let victim: Job | undefined;
      for (const job of jobs) {
        if (job.priority < 2) continue;
        if (
          !victim ||
          job.priority > victim.priority ||
          (job.priority === victim.priority && job.seq < victim.seq)
        )
          victim = job;
      }
      if (!victim) return; // only taps / open-thread work — never shed
      removeJob(victim);
      for (const w of victim.waiters) w.reject(new PrefetchShedError());
    }
  };

  // --- the drain loop ------------------------------------------------------
  const drain = async () => {
    if (running) return;
    running = true;
    let first = true;
    try {
      for (let job = best(); job; job = best()) {
        const p = priorityOf(job);
        const th = throttle(p);
        if (th.pause) {
          setPaused(th.pause);
          // A listener reacting to the hold (createLaneJudge cancels its
          // queued work) may have just dropped this job: re-pick rather than
          // sleep — with a poll timer pending — on work that's gone.
          if (best() !== job) continue;
          await waitForWake();
          continue;
        }
        setPaused(null);
        if (!first && th.paceMs > 0) {
          await breather(th.paceMs);
          // The world may have changed during the breather (a tap arrived,
          // the job was cancelled) — pick again.
          if (best() !== job) continue;
        }
        first = false;
        removeJob(job);
        current = job;
        const t0 = now();
        let outcome: { ok: true; r: AiLensResult } | { ok: false; e: unknown };
        try {
          outcome = { ok: true, r: await check(job.text) };
        } catch (e) {
          outcome = { ok: false, e };
        }
        current = null;
        completed++;
        for (const w of job.waiters)
          if (outcome.ok) w.resolve(outcome.r);
          else w.reject(outcome.e);
        notify();
        // An instant job never left the JS thread: yield a macrotask so a run
        // of them can't starve touches and renders.
        if (now() - t0 < INSTANT_MS && jobs.length) await yieldNow();
      }
    } finally {
      running = false;
      setPaused(null);
      // A job enqueued during the final await would otherwise strand.
      if (jobs.length) void drain();
    }
  };

  return {
    run(text, priority, owner) {
      try {
        const hit = opts.peek?.(text);
        if (hit) return Promise.resolve(hit);
      } catch {
        /* a failing cache read just means "not cached" */
      }
      return new Promise<AiLensResult>((resolve, reject) => {
        const waiter: Waiter = { priority, owner, resolve, reject };
        const key = text.trim();
        // Join a queued twin — or the one running right now.
        const existing =
          byKey.get(key) ?? (current?.key === key ? current : undefined);
        if (existing) {
          existing.waiters.push(waiter);
          if (priority < existing.priority) existing.priority = priority;
        } else {
          const job: Job = {
            text,
            key,
            seq: seq++,
            waiters: [waiter],
            priority,
          };
          jobs.push(job);
          byKey.set(key, job);
          if (jobs.length > maxPending) shedForRoom();
        }
        if (priority === 0) preempt?.();
        wake();
        void drain();
      });
    },
    size: () => jobs.length,
    shedPrefetch(owner) {
      dropWaiters(
        (w) => w.priority >= 2 && (owner === undefined || w.owner === owner),
        () => new PrefetchShedError(),
      );
    },
    cancel(owner) {
      dropWaiters(
        (w) => w.owner === owner,
        () => new AiJobCancelledError(),
      );
    },
    status: () => ({
      pending: jobs.length,
      running: current !== null,
      paused,
      completed,
    }),
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    wake,
  };
}

/**
 * A judge for bulk work that AWAITS each judgement (the Plane Mode packer):
 * it rides the shared lane at `priority` — guardrails, dedupe, cache-first,
 * no parallel inference next to the feed's prefetch — but never waits on a
 * held lane. Waiting would stall the whole pack for as long as Low Power
 * Mode (or a hot phone) lasts, so a held tier skips the text (null) instead,
 * and a hold that lands while this caller's job is queued drops it.
 * Only "cancelled" is swallowed; engine errors still reject.
 */
export function createLaneJudge(
  queue: AiQueue,
  opts: { priority: AiPriority; isHeld: () => boolean },
): (text: string) => Promise<AiLensResult | null> {
  const owner = {};
  return async (text) => {
    if (opts.isHeld()) return null;
    // `paused` is only set when the lane's MOST urgent job is held — and
    // every tier that holds a more urgent job holds ours too.
    const off = queue.subscribe(() => {
      if (queue.status().paused) queue.cancel(owner);
    });
    try {
      return await queue.run(text, opts.priority, owner);
    } catch (e) {
      if (isAiJobCancelled(e)) return null;
      throw e;
    } finally {
      off();
    }
  };
}

/** The app-wide lane, bound to the real on-device check: guardrails from
 * the live device conditions, engine-aware pacing, cache-first enqueue, and
 * coalesced change events (one re-render per ~150 ms of verdicts, not one
 * per 60 ms check). */
export const aiQueue: AiQueue = createAiQueue(checkTextWithAiLens, {
  throttle: (p) => throttleFor(p, readConditions(), aiLensFastPath()),
  peek: (text) => {
    const hit = cachedVerdict(text, getPangramState().sha);
    return hit ? { kind: "verdict", verdict: hit } : null;
  },
  wakeSignal: subscribeConditions,
  notifyMs: 150,
});
