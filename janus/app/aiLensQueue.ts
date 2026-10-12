import type { AiLensResult } from "./aiLens";
import { checkTextWithAiLens } from "./aiLensService";
import { engineBackend } from "./pangramEngine";

/**
 * The single lane every AI Lens inference drives through. A 355M forward
 * pass owns the CPU/ANE while it runs, so concurrent checks (a tap during
 * an auto scan during a feed prefetch) would just fight each other. One
 * serialized queue with priorities instead:
 *
 *   0 tap       the user is literally waiting — jumps everything
 *   1 auto      thread-open checks and scans
 *   2 prefetch  speculative work; paced with breathers, first to be shed
 *
 * Anything already in the verdict cache resolves without queueing time
 * (the underlying check is cache-first), so re-enqueues are harmless.
 */

export type AiPriority = 0 | 1 | 2;

/** Rejection reason for prefetch jobs dropped by {@link AiQueue.shedPrefetch}. */
export class PrefetchShedError extends Error {
  constructor() {
    super("prefetch shed");
    this.name = "PrefetchShedError";
  }
}

export function isPrefetchShed(e: unknown): boolean {
  return e instanceof PrefetchShedError;
}

interface Job {
  text: string;
  priority: AiPriority;
  seq: number;
  /** Who enqueued it — lets one screen shed its own speculative work only. */
  owner?: object;
  resolve: (r: AiLensResult) => void;
  reject: (e: unknown) => void;
}

export interface AiQueue {
  /**
   * Enqueue and await one judgement. `owner` tags the job so
   * {@link shedPrefetch} can drop just that owner's work.
   */
  run(
    text: string,
    priority: AiPriority,
    owner?: object,
  ): Promise<AiLensResult>;
  /** Pending jobs (excluding the one running). */
  size(): number;
  /**
   * Drop queued prefetch work (e.g. leaving a feed); rejects those jobs with
   * {@link PrefetchShedError}. With an `owner`, only that owner's prefetch
   * jobs go — a pushed Community screen unmounting must not shed the root
   * feed's backlog. Without one, all prefetch work is shed.
   */
  shedPrefetch(owner?: object): void;
  /** Fires after each completed judgement — feeds re-read the verdict cache. */
  subscribe(fn: () => void): () => void;
}

export function createAiQueue(
  check: (text: string) => Promise<AiLensResult>,
  opts: {
    prefetchPaceMs?: number | (() => number);
    sleep?: (ms: number) => Promise<void>;
  } = {},
): AiQueue {
  const paceOpt = opts.prefetchPaceMs;
  const pace = () =>
    typeof paceOpt === "function" ? paceOpt() : (paceOpt ?? 800);
  const sleep =
    opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const jobs: Job[] = [];
  const listeners = new Set<() => void>();
  let seq = 0;
  let running = false;

  const next = (): Job | undefined => {
    if (!jobs.length) return undefined;
    let best = 0;
    for (let i = 1; i < jobs.length; i++) {
      const a = jobs[i];
      const b = jobs[best];
      if (
        a.priority < b.priority ||
        (a.priority === b.priority && a.seq < b.seq)
      )
        best = i;
    }
    return jobs.splice(best, 1)[0];
  };

  const drain = async () => {
    if (running) return;
    running = true;
    try {
      for (let job = next(); job; job = next()) {
        try {
          job.resolve(await check(job.text));
        } catch (e) {
          job.reject(e);
        }
        listeners.forEach((fn) => fn());
        if (job.priority === 2 && jobs.length) await sleep(pace());
      }
    } finally {
      running = false;
      // A job enqueued during the final await would otherwise strand.
      if (jobs.length) void drain();
    }
  };

  return {
    run(text, priority, owner) {
      return new Promise<AiLensResult>((resolve, reject) => {
        jobs.push({ text, priority, seq: seq++, owner, resolve, reject });
        void drain();
      });
    },
    size: () => jobs.length,
    shedPrefetch(owner) {
      for (let i = jobs.length - 1; i >= 0; i--) {
        const job = jobs[i];
        if (
          job.priority === 2 &&
          (owner === undefined || job.owner === owner)
        ) {
          jobs.splice(i, 1);
          job.reject(new PrefetchShedError());
        }
      }
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

/** The app-wide lane, bound to the real on-device check. The prefetch
 * breather is engine-aware: the Neural Engine (63ms/check, efficient
 * silicon) barely needs one; CPU engines keep the thermal courtesy. */
export const aiQueue: AiQueue = createAiQueue(checkTextWithAiLens, {
  prefetchPaceMs: () => (engineBackend() === "Neural Engine" ? 120 : 800),
});
