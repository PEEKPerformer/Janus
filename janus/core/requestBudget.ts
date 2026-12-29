/**
 * The per-origin request budget: ONE scheduler in front of every request to an
 * origin (all of Reddit; each Lemmy instance), so the app spends the server's
 * rate limit on what the user is looking at instead of letting background work
 * burn it.
 *
 * Why it exists: on 2026-10-14 a sparse-media community in gallery/Reel mode
 * paged ~35 listing pages in ~35 s (each loaded page also queued AI Lens
 * comment prefetches), and Reddit 429'd the session. Every feature that talks
 * to a server (feeds, threads, AI prefetch, icons, history, the inbox poller,
 * Plane Mode packs, SWR revalidations) used to fire independently.
 *
 * What it does, per origin:
 *  - **Priorities.** `interactive` (the feed page the user is on, opening a
 *    thread, posting, voting — the default) > `visible` (revalidating what's
 *    on screen, badges) > `background` (AI prefetch, icons, history, the
 *    poller, packs). Highest priority goes first; FIFO within a priority.
 *  - **Header-driven pacing.** `x-ratelimit-remaining` / `-used` / `-reset`
 *    (Reddit sends them on its web JSON) set the window; without headers a
 *    local estimate (`assumedLimit` per `assumedWindowMs`) stands in. Each
 *    tier stops at its own floor — background at ~40% left, visible at the
 *    10% reserve, interactive only at 0 — and below half (a quarter for
 *    interactive) the remaining budget is spread evenly over the time left.
 *  - **Drops under pressure.** A background request that can't go out within
 *    its max wait (budget low, server pause, long queue) is rejected with
 *    {@link RequestDeferredError} instead of waiting to burn the budget.
 *  - **429s.** The server's Retry-After (else its reset, else a default) pauses
 *    the low-priority tiers for the whole window (background work is shed,
 *    visible work holds through a short pause); interactive requests fail
 *    fast briefly, then go out one *probe* at a time — a probe that succeeds
 *    lifts the pause.
 *  - **Coalescing.** Identical GETs in flight (or queued) share one request;
 *    a higher-priority joiner promotes the queued request.
 *  - **Spacing + concurrency.** A minimum gap between request starts (wider for
 *    lower tiers) and a concurrency cap.
 *  - **Status.** {@link RequestBudget.status} feeds Settings → About
 *    ("Reddit requests: 42/100 this window").
 *
 * Pure: clock and timers are injectable; no React Native.
 */

import { RateLimitError, SessionSwitchError } from "./errors";

export type RequestPriority = "interactive" | "visible" | "background";

const RANKS: Record<RequestPriority, number> = {
  interactive: 0,
  visible: 1,
  background: 2,
};
const PRIORITIES: RequestPriority[] = ["interactive", "visible", "background"];

/**
 * A deferrable request the budget declined to send (budget low, server pause,
 * or it waited too long). A RateLimitError, so existing "rate limited" paths
 * (poller, history retry) treat it the same — but nothing hit the network.
 */
export class RequestDeferredError extends RateLimitError {
  readonly deferred = true;
  constructor(retryAfterSeconds?: number) {
    super(retryAfterSeconds);
    this.message = "Deferred: the request budget is low.";
  }
}

export function isDeferredError(e: unknown): e is RequestDeferredError {
  return e instanceof RequestDeferredError;
}

// --- Headers -------------------------------------------------------------------

export interface RateLimitHeaders {
  remaining?: number;
  used?: number;
  /** Seconds until the window resets. */
  resetSeconds?: number;
}

/**
 * Reddit's `x-ratelimit-*` headers (remaining is a float like "95.0"; reset is
 * whole seconds until the window rolls). Null when none are present.
 */
export function parseRateLimitHeaders(
  get: (name: string) => string | null | undefined,
): RateLimitHeaders | null {
  const num = (name: string): number | undefined => {
    let raw: string | null | undefined;
    try {
      raw = get(name);
    } catch {
      return undefined;
    }
    if (raw == null || String(raw).trim() === "") return undefined;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  };
  const remaining = num("x-ratelimit-remaining");
  const used = num("x-ratelimit-used");
  const resetSeconds = num("x-ratelimit-reset");
  if (remaining === undefined && resetSeconds === undefined) return null;
  return { remaining, used, resetSeconds };
}

/** Delta-seconds Retry-After (dates are ignored). */
export function parseRetryAfterSeconds(
  header: string | null | undefined,
): number | undefined {
  if (header == null || String(header).trim() === "") return undefined;
  const n = Number(header);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

// --- Ambient priority ------------------------------------------------------------

let ambient: RequestPriority | undefined;

/**
 * Run `fn` with requests it issues SYNCHRONOUSLY tagged `priority` (a hint for
 * code that only has a fetch closure, e.g. useFeed's revalidation). Requests
 * issued after an `await` inside `fn` fall back to the default (interactive) —
 * the safe direction. For guaranteed tagging use {@link atPriority}.
 */
export function runAtPriority<T>(priority: RequestPriority, fn: () => T): T {
  const prev = ambient;
  ambient = priority;
  try {
    return fn();
  } finally {
    ambient = prev;
  }
}

export function ambientPriority(): RequestPriority | undefined {
  return ambient;
}

/**
 * A view of `target` whose `field` reads as `value` — every other read (and
 * every write) goes to `target` itself, so the view shares all state. The
 * adapters use it to swap in a priority-bound transport / fetch.
 */
export function priorityView<T extends object>(
  target: T,
  field: string,
  value: unknown,
): T {
  return new Proxy(target, {
    get(t, prop, receiver) {
      if (prop === field) return value;
      return Reflect.get(t, prop, receiver);
    },
    set(t, prop, v) {
      return Reflect.set(t, prop, v);
    },
  });
}

/**
 * `adapter` with every request it makes tagged `priority` (adapters implement
 * `withPriority`; anything else — demo/test fakes — is returned as is).
 */
export function atPriority<A extends object>(
  adapter: A,
  priority: RequestPriority,
): A {
  const w = (adapter as { withPriority?: (p: RequestPriority) => A })
    .withPriority;
  return typeof w === "function" ? w.call(adapter, priority) : adapter;
}

// --- Exclusive hold (Reddit account switch) -------------------------------------

/**
 * An exclusive hold on one budget — what a Reddit account switch takes while
 * it swaps the shared cookie jar, so no request goes out with a half-swapped
 * jar. See {@link RequestBudget.acquireExclusive}.
 */
export interface RequestLease {
  /**
   * Run `fn`; requests it issues SYNCHRONOUSLY (before its first `await`)
   * pass the hold — the switch's own `/user/me` validation. Anything else is
   * refused until {@link release}. Work that must ask again after an await
   * takes the hold along with {@link heldLease}.
   */
  run<T>(fn: () => T): T;
  /** Reopen the budget. Idempotent. */
  release(): void;
}

/** In-flight requests didn't settle in time; the hold was not taken. */
export class ExclusiveTimeoutError extends Error {
  constructor() {
    super("Requests are still in flight.");
    this.name = "ExclusiveTimeoutError";
  }
}

/** The lease whose `run` is on the stack (requests issued now pass it). */
let ambientLease: object | null = null;

/** Runs `fn` inside a hold taken earlier: see {@link heldLease}. */
export type HeldLease = <T>(fn: () => T) => T;

/**
 * The hold whose `run` is on the stack now, for the holder's own work to
 * take past its awaits; undefined outside one. The switch's validation
 * awaits cookies, a token or a refused host before its next request, and
 * `run` only covers what it issues synchronously. Requests issued inside
 * the returned function pass that hold, and only that one: once it is
 * released the budget is open anyway, and under a later hold they are
 * refused like anyone else's. Take it synchronously, at the start of the
 * holder's work, and never hand it to anything that outlives that work.
 */
export function heldLease(): HeldLease | undefined {
  const token = ambientLease;
  if (!token) return undefined;
  return <T>(fn: () => T): T => {
    const prev = ambientLease;
    ambientLease = token;
    try {
      return fn();
    } finally {
      ambientLease = prev;
    }
  };
}

// --- The budget --------------------------------------------------------------------

export interface RequestBudgetOptions {
  /** Shown in Settings ("Reddit", "lemmy.world"). */
  label: string;
  maxConcurrency?: number;
  /** Minimum gap between ANY two request starts. */
  minSpacingMs?: number;
  /** Minimum gap between two `visible` starts. */
  visibleSpacingMs?: number;
  /** Minimum gap between two `background` starts. */
  backgroundSpacingMs?: number;
  /** Requests per window assumed until the server's headers say otherwise. */
  assumedLimit?: number;
  assumedWindowMs?: number;
  /** Share of the window kept for interactive requests (visible stops here). */
  reserveFraction?: number;
  /** Share of the window below which background requests stop. */
  backgroundFloorFraction?: number;
  /** Longest a request may wait for budget before it's rejected. */
  maxWaitMs?: Partial<Record<RequestPriority, number>>;
  /** Pause after a 429 that names no Retry-After / reset. */
  defaultPauseMs?: number;
  /** While paused, one interactive probe at most this often. */
  probeAfterMs?: number;
  /** Longest proactive pacing gap applied to interactive requests. */
  maxInteractivePaceMs?: number;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/** What a dispatched request reports back (one call per HTTP attempt). */
export interface DispatchContext {
  readonly priority: RequestPriority;
  /** This request is the one-at-a-time probe during a 429 pause. */
  readonly probe: boolean;
  /**
   * Feed a response in: its rate-limit headers, and its status. A 429 pauses
   * the budget (when `pauseOn429`), returning whether that pause is new
   * (telemetry) and how long it lasts.
   */
  report(
    status: number,
    header: (name: string) => string | null | undefined,
    opts?: { pauseOn429?: boolean },
  ): { pausedNow: boolean; pauseSeconds: number };
  /** A retry of the same request: one more unit of budget spent. */
  noteRetry(): void;
}

export interface ScheduleOptions<T> {
  priority?: RequestPriority;
  /** Coalescing key (identical GETs). Omit to never share. */
  key?: string;
  signal?: AbortSignal;
  /** Copy a shared result for each joiner (JSON bodies are mutable). */
  clone?: (value: T) => T;
}

export interface BudgetStatus {
  label: string;
  /** Requests per window (server-reported once headers arrive). */
  limit: number;
  /** Left in this window (estimate between responses). */
  remaining: number;
  /** limit − remaining. */
  used: number;
  resetInSeconds: number;
  /** The window comes from the server's headers (else a local estimate). */
  fromHeaders: boolean;
  inFlight: number;
  queued: Record<RequestPriority, number>;
  /** Seconds the low-priority tiers stay paused after a 429. */
  pausedForSeconds: number;
  /** Background work is allowed right now. */
  healthy: boolean;
  /** Lifetime counters (since launch). */
  sent: number;
  deferred: number;
  coalesced: number;
  rateLimited: number;
}

interface Waiter<T> {
  resolve: (v: T) => void;
  reject: (e: unknown) => void;
}

interface Job<T = unknown> {
  rank: number;
  seq: number;
  key?: string;
  enqueuedAt: number;
  run: (ctx: DispatchContext) => Promise<T>;
  owner: Waiter<T>;
  joiners: Waiter<T>[];
  clone?: (v: T) => T;
  signal?: AbortSignal;
  offAbort?: () => void;
  started: boolean;
}

type Verdict =
  | { kind: "go"; probe: boolean }
  | { kind: "wait"; ms: number }
  | { kind: "fail"; error: Error };

const DEFAULTS = {
  maxConcurrency: 6,
  minSpacingMs: 100,
  visibleSpacingMs: 250,
  backgroundSpacingMs: 1500,
  assumedLimit: 100,
  assumedWindowMs: 60_000,
  reserveFraction: 0.1,
  backgroundFloorFraction: 0.4,
  defaultPauseMs: 60_000,
  probeAfterMs: 15_000,
  maxInteractivePaceMs: 2_000,
};

const DEFAULT_MAX_WAIT: Record<RequestPriority, number> = {
  interactive: 15_000,
  visible: 15_000,
  background: 30_000,
};

function abortError(): Error {
  const e = new Error("Request aborted");
  e.name = "AbortError";
  return e;
}

export class RequestBudget {
  readonly label: string;
  private readonly o: typeof DEFAULTS;
  private readonly maxWait: Record<RequestPriority, number>;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (h: unknown) => void;

  // Window state.
  private limit: number;
  private remaining: number;
  private resetAt: number;
  private windowMs: number;
  private fromHeaders = false;

  // 429 pause.
  private pausedUntil = 0;
  private pauseStartedAt = 0;
  private probeAt = 0;
  private probing = false;

  // Queue + dispatch.
  private queue: Job[] = [];
  private readonly byKey = new Map<string, Job>();
  private inFlight = 0;
  private seq = 0;
  private lastStartAt = -Infinity;
  private readonly lastStartByRank = [-Infinity, -Infinity, -Infinity];
  private timer: unknown = null;
  private timerAt = Infinity;
  private pumping = false;
  private repump = false;

  // Counters.
  private sent = 0;
  private deferred = 0;
  private coalesced = 0;
  private rateLimited = 0;

  private readonly listeners = new Set<() => void>();

  // Exclusive hold (see acquireExclusive).
  private lease: object | null = null;
  private readonly idleWaiters = new Set<() => void>();

  constructor(opts: RequestBudgetOptions) {
    this.label = opts.label;
    const defined = Object.fromEntries(
      Object.entries(opts).filter(([, v]) => v !== undefined),
    );
    this.o = { ...DEFAULTS, ...defined } as typeof DEFAULTS;
    this.maxWait = { ...DEFAULT_MAX_WAIT, ...(opts.maxWaitMs ?? {}) };
    this.now = opts.now ?? Date.now;
    this.setTimer =
      opts.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
    this.clearTimer =
      opts.clearTimer ??
      ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));
    this.limit = this.o.assumedLimit;
    this.remaining = this.o.assumedLimit;
    this.windowMs = this.o.assumedWindowMs;
    this.resetAt = this.now() + this.windowMs;
  }

  // --- Public API ----------------------------------------------------------------

  /** Run `run` when the budget allows; see the module doc. */
  schedule<T>(
    run: (ctx: DispatchContext) => Promise<T>,
    opts: ScheduleOptions<T> = {},
  ): Promise<T> {
    // Held for an account switch: anything not issued by the holder was
    // asked for under the identity being swapped out.
    if (this.lease && ambientLease !== this.lease)
      return Promise.reject(new SessionSwitchError());
    const rank = RANKS[opts.priority ?? "interactive"];
    if (opts.signal?.aborted) return Promise.reject(abortError());
    if (opts.key) {
      const shared = this.byKey.get(opts.key) as Job<T> | undefined;
      if (shared) {
        this.coalesced++;
        if (!shared.started && rank < shared.rank) {
          shared.rank = rank;
          this.sortQueue();
        }
        const p = new Promise<T>((resolve, reject) =>
          shared.joiners.push({ resolve, reject }),
        );
        this.pump();
        return p;
      }
    }
    return new Promise<T>((resolve, reject) => {
      const job: Job<T> = {
        rank,
        seq: this.seq++,
        key: opts.key,
        enqueuedAt: this.now(),
        run,
        owner: { resolve, reject },
        joiners: [],
        clone: opts.clone,
        signal: opts.signal,
        started: false,
      };
      if (opts.signal) {
        const onAbort = () => {
          if (job.started) return;
          this.remove(job as Job);
          this.settle(job as Job, false, abortError());
          this.pump();
        };
        opts.signal.addEventListener("abort", onAbort);
        job.offAbort = () => opts.signal?.removeEventListener("abort", onAbort);
      }
      if (job.key) this.byKey.set(job.key, job as Job);
      this.queue.push(job as Job);
      this.sortQueue();
      this.pump();
    });
  }

  /**
   * Take the budget exclusively — the Reddit account switch's lock:
   *  1. every QUEUED request is refused with {@link SessionSwitchError} (it
   *     was asked for as the old account and would land under its cache keys
   *     with the new account's data), and so is every new one until release —
   *     except those issued inside `lease.run`;
   *  2. resolves once nothing is in flight (an in-flight request already
   *     carries the old cookie, and its Set-Cookie must land BEFORE the swap).
   * If in-flight work doesn't settle within `timeoutMs` the hold is dropped
   * and this rejects with {@link ExclusiveTimeoutError} — nothing changed.
   * One holder at a time (a second call rejects).
   */
  async acquireExclusive(timeoutMs = 15_000): Promise<RequestLease> {
    if (this.lease) throw new Error("The request budget is already held.");
    const token = {};
    this.lease = token;
    for (const job of this.queue.splice(0))
      this.settle(job, false, new SessionSwitchError());
    if (this.timer !== null) {
      this.clearTimer(this.timer);
      this.timer = null;
      this.timerAt = Infinity;
    }
    this.emit();
    let released = false;
    const lease: RequestLease = {
      run: <T>(fn: () => T): T => {
        const prev = ambientLease;
        ambientLease = token;
        try {
          return fn();
        } finally {
          ambientLease = prev;
        }
      },
      release: () => {
        if (released) return;
        released = true;
        if (this.lease === token) this.lease = null;
        this.pump();
      },
    };
    if (this.inFlight > 0) {
      const drained = await new Promise<boolean>((resolve) => {
        const done = () => {
          this.clearTimer(handle);
          this.idleWaiters.delete(done);
          resolve(true);
        };
        const handle = this.setTimer(() => {
          this.idleWaiters.delete(done);
          resolve(false);
        }, timeoutMs);
        this.idleWaiters.add(done);
      });
      if (!drained) {
        lease.release();
        throw new ExclusiveTimeoutError();
      }
    }
    return lease;
  }

  /** Held exclusively right now (an account switch is swapping the jar). */
  isHeld(): boolean {
    return this.lease !== null;
  }

  /** Background work may run right now (not paused, above the floor). */
  isHealthy(priority: RequestPriority = "background"): boolean {
    const now = this.now();
    this.roll(now);
    if (now < this.pausedUntil) return false;
    return this.remaining > this.threshold(RANKS[priority]);
  }

  /** Seconds the low-priority tiers stay paused after a 429 (0 = not). */
  pausedForSeconds(): number {
    return Math.max(0, Math.ceil((this.pausedUntil - this.now()) / 1000));
  }

  status(): BudgetStatus {
    const now = this.now();
    this.roll(now);
    const queued = { interactive: 0, visible: 0, background: 0 };
    for (const j of this.queue) queued[PRIORITIES[j.rank]]++;
    return {
      label: this.label,
      limit: this.limit,
      remaining: this.remaining,
      used: Math.max(0, this.limit - this.remaining),
      resetInSeconds: Math.max(0, Math.ceil((this.resetAt - now) / 1000)),
      fromHeaders: this.fromHeaders,
      inFlight: this.inFlight,
      queued,
      pausedForSeconds: this.pausedForSeconds(),
      healthy: now >= this.pausedUntil && this.remaining > this.threshold(2),
      sent: this.sent,
      deferred: this.deferred,
      coalesced: this.coalesced,
      rateLimited: this.rateLimited,
    };
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  /** Feed rate-limit headers in directly (tests, or a response seen elsewhere). */
  observe(h: RateLimitHeaders, inFlightOthers = 0): void {
    const now = this.now();
    if (h.resetSeconds !== undefined) {
      const ms = h.resetSeconds * 1000;
      this.windowMs = Math.max(this.windowMs, ms);
      this.resetAt = now + ms;
    }
    if (h.used !== undefined && h.remaining !== undefined)
      this.limit = Math.max(1, Math.round(h.used + h.remaining));
    if (h.remaining !== undefined) {
      // The server counted up to THIS request; others already sent will land
      // on top of it.
      this.remaining = Math.max(
        0,
        Math.floor(h.remaining) - Math.max(0, inFlightOthers),
      );
      if (this.remaining > this.limit) this.limit = this.remaining;
    }
    this.fromHeaders = true;
    this.emit();
  }

  /**
   * A 429: pause the low-priority tiers for `pauseMs` (default
   * {@link RequestBudgetOptions.defaultPauseMs}). Returns whether the pause
   * is new or longer than before.
   */
  noteRateLimited(pauseMs?: number): {
    pausedNow: boolean;
    pauseSeconds: number;
  } {
    const now = this.now();
    const ms = pauseMs ?? this.o.defaultPauseMs;
    const until = now + ms;
    this.rateLimited++;
    const pausedNow = until > this.pausedUntil;
    if (pausedNow) this.pausedUntil = until;
    // Only a request sent after the LATEST 429 can prove the limit lifted.
    this.pauseStartedAt = now;
    this.probeAt = Math.min(now + this.o.probeAfterMs, this.pausedUntil);
    // The server named when to come back: that's the window's reset now.
    this.remaining = 0;
    this.resetAt = this.pausedUntil;
    this.emit();
    this.pump();
    return { pausedNow, pauseSeconds: Math.ceil(ms / 1000) };
  }

  // --- Internals -------------------------------------------------------------------

  private threshold(rank: number): number {
    if (rank === 0) return 0;
    const reserve = Math.max(1, Math.ceil(this.limit * this.o.reserveFraction));
    if (rank === 1) return reserve;
    return Math.max(
      reserve * 2,
      Math.ceil(this.limit * this.o.backgroundFloorFraction),
    );
  }

  /** Roll the window over once its reset passes. */
  private roll(now: number): void {
    if (now < this.resetAt) return;
    this.remaining = Math.max(0, this.limit - this.inFlight);
    this.resetAt = now + this.windowMs;
    // A rolled window is our estimate until the next response's headers.
    this.fromHeaders = false;
  }

  private sortQueue(): void {
    this.queue.sort((a, b) => a.rank - b.rank || a.seq - b.seq);
  }

  private remove(job: Job): void {
    const i = this.queue.indexOf(job);
    if (i >= 0) this.queue.splice(i, 1);
    if (job.key && this.byKey.get(job.key) === job) this.byKey.delete(job.key);
  }

  private settle(job: Job, ok: boolean, value: unknown): void {
    job.offAbort?.();
    if (job.key && this.byKey.get(job.key) === job) this.byKey.delete(job.key);
    if (ok) {
      // Clone for joiners FIRST: the owner's continuation may mutate `value`.
      const copies = job.joiners.map(() =>
        job.clone ? safeClone(job.clone, value) : value,
      );
      job.owner.resolve(value);
      job.joiners.forEach((w, i) => w.resolve(copies[i]));
    } else {
      job.owner.reject(value);
      for (const w of job.joiners) w.reject(value);
    }
  }

  private spacingFor(rank: number, now: number): number {
    let s =
      rank === 0
        ? 0
        : rank === 1
          ? this.o.visibleSpacingMs
          : this.o.backgroundSpacingMs;
    // Proactive pacing: spread what's left over the time left.
    const paceBelow = rank === 0 ? this.limit / 4 : this.limit / 2;
    const usable = this.remaining - this.threshold(rank);
    if (this.remaining < paceBelow && usable > 0) {
      let pace = Math.max(0, this.resetAt - now) / usable;
      if (rank === 0) pace = Math.min(pace, this.o.maxInteractivePaceMs);
      s = Math.max(s, pace);
    }
    return s;
  }

  private evaluate(job: Job, now: number): Verdict {
    const r = job.rank;
    const priority = PRIORITIES[r];
    // Background work that's been waiting too long isn't worth sending late.
    if (r === 2 && now - job.enqueuedAt > this.maxWait.background)
      return {
        kind: "fail",
        error: new RequestDeferredError(this.secondsUntilClear(now)),
      };
    if (this.inFlight >= this.o.maxConcurrency)
      return { kind: "wait", ms: Infinity };

    if (now < this.pausedUntil) {
      const left = this.pausedUntil - now;
      if (r === 0) {
        if (this.probing) return { kind: "wait", ms: Infinity };
        if (now < this.probeAt)
          return {
            kind: "fail",
            error: new RateLimitError(Math.ceil(left / 1000)),
          };
        return { kind: "go", probe: true };
      }
      // Background work is the first to go: shed for the whole pause (its
      // callers ask again later). Visible work holds through a short one.
      if (r === 2 || left > this.maxWait[priority])
        return {
          kind: "fail",
          error: new RequestDeferredError(Math.ceil(left / 1000)),
        };
      return { kind: "wait", ms: left };
    }

    this.roll(now);
    if (this.remaining <= this.threshold(r)) {
      const left = Math.max(1, this.resetAt - now);
      if (left >= this.maxWait[priority]) {
        const secs = Math.ceil(left / 1000);
        return {
          kind: "fail",
          error:
            r === 0 ? new RateLimitError(secs) : new RequestDeferredError(secs),
        };
      }
      return { kind: "wait", ms: left };
    }

    const next = Math.max(
      this.lastStartAt + this.o.minSpacingMs,
      this.lastStartByRank[r] + this.spacingFor(r, now),
    );
    if (now < next) return { kind: "wait", ms: next - now };
    return { kind: "go", probe: false };
  }

  private secondsUntilClear(now: number): number {
    return Math.max(
      1,
      Math.ceil((Math.max(this.pausedUntil, this.resetAt) - now) / 1000),
    );
  }

  private pump(): void {
    if (this.pumping) {
      this.repump = true;
      return;
    }
    this.pumping = true;
    try {
      do {
        this.repump = false;
        const now = this.now();
        let minWait = Infinity;
        for (let i = 0; i < this.queue.length; ) {
          const job = this.queue[i];
          const v = this.evaluate(job, now);
          if (v.kind === "wait") {
            minWait = Math.min(minWait, v.ms);
            i++;
            continue;
          }
          this.queue.splice(i, 1);
          if (v.kind === "fail") {
            if (v.error instanceof RequestDeferredError) this.deferred++;
            this.settle(job, false, v.error);
          } else {
            this.dispatch(job, now, v.probe);
          }
        }
        this.arm(now, minWait);
      } while (this.repump);
    } finally {
      this.pumping = false;
    }
    this.emit();
  }

  private arm(now: number, waitMs: number): void {
    if (!Number.isFinite(waitMs)) return;
    const at = now + Math.max(1, Math.ceil(waitMs));
    if (this.timer !== null && this.timerAt <= at) return;
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timerAt = at;
    this.timer = this.setTimer(
      () => {
        this.timer = null;
        this.timerAt = Infinity;
        this.pump();
      },
      Math.max(1, at - now),
    );
  }

  private dispatch(job: Job, now: number, probe: boolean): void {
    job.started = true;
    this.inFlight++;
    this.remaining = Math.max(0, this.remaining - 1);
    this.sent++;
    this.lastStartAt = now;
    this.lastStartByRank[job.rank] = now;
    if (probe) {
      this.probing = true;
      this.probeAt = now + this.o.probeAfterMs;
    }
    // When the CURRENT attempt went out (a retry is a fresh send).
    let attemptAt = now;
    const ctx: DispatchContext = {
      priority: PRIORITIES[job.rank],
      probe,
      report: (status, header, opts) =>
        this.report(status, header, attemptAt, opts?.pauseOn429 ?? true),
      noteRetry: () => {
        attemptAt = this.now();
        this.remaining = Math.max(0, this.remaining - 1);
        this.sent++;
      },
    };
    let p: Promise<unknown>;
    try {
      p = Promise.resolve(job.run(ctx));
    } catch (e) {
      p = Promise.reject(e);
    }
    const done = (ok: boolean, v: unknown) => {
      this.inFlight--;
      if (probe) this.probing = false;
      this.settle(job, ok, v);
      if (this.inFlight === 0) for (const w of [...this.idleWaiters]) w();
      this.pump();
    };
    p.then(
      (v) => done(true, v),
      (e) => done(false, e),
    );
  }

  private report(
    status: number,
    header: (name: string) => string | null | undefined,
    dispatchedAt: number,
    pauseOn429: boolean,
  ): { pausedNow: boolean; pauseSeconds: number } {
    const h = parseRateLimitHeaders(header);
    if (status === 429) {
      if (h?.used !== undefined && h.remaining !== undefined)
        this.limit = Math.max(1, Math.round(h.used + h.remaining));
      if (!pauseOn429) return { pausedNow: false, pauseSeconds: 0 };
      const retryAfter = parseRetryAfterSeconds(header("retry-after"));
      const secs = retryAfter ?? h?.resetSeconds;
      return this.noteRateLimited(secs !== undefined ? secs * 1000 : undefined);
    }
    if (h) this.observe(h, this.inFlight - 1);
    // The server served a request sent AFTER the pause began: lift it.
    const now = this.now();
    if (
      now < this.pausedUntil &&
      dispatchedAt >= this.pauseStartedAt &&
      status < 500
    ) {
      this.pausedUntil = now;
      this.probeAt = now;
      if (!h || h.remaining === undefined) {
        // No headers to go by: resume at half a window.
        this.remaining = Math.ceil(this.limit / 2);
        this.resetAt = now + this.windowMs;
      }
      this.emit();
    }
    return { pausedNow: false, pauseSeconds: 0 };
  }

  private emit(): void {
    for (const l of [...this.listeners]) {
      try {
        l();
      } catch {
        /* a listener's failure is its own */
      }
    }
    notifyRegistry();
  }
}

function safeClone<T>(clone: (v: T) => T, v: unknown): unknown {
  try {
    return clone(v as T);
  } catch {
    return v;
  }
}

/** JSON-safe deep copy for coalesced response bodies. */
export function cloneJson<T>(v: T): T {
  if (v === null || typeof v !== "object") return v;
  return JSON.parse(JSON.stringify(v)) as T;
}

// --- Registry (one budget per origin) -----------------------------------------------

const budgets = new Map<string, RequestBudget>();
const registryListeners = new Set<() => void>();
let registryVersion = 0;

function notifyRegistry(): void {
  registryVersion++;
  for (const l of [...registryListeners]) {
    try {
      l();
    } catch {
      /* best-effort */
    }
  }
}

/** The shared budget for `origin` ("reddit", "lemmy:lemmy.world", "hn"), created once. */
export function budgetFor(
  origin: string,
  opts: RequestBudgetOptions,
): RequestBudget {
  const key = origin.toLowerCase();
  let b = budgets.get(key);
  if (!b) {
    b = new RequestBudget(opts);
    budgets.set(key, b);
    notifyRegistry();
  }
  return b;
}

/** The budget for `origin`, if one exists. */
export function peekBudget(origin: string): RequestBudget | undefined {
  return budgets.get(origin.toLowerCase());
}

/** Is background work welcome at `origin`? True when nothing is known. */
export function budgetHealthy(origin: string): boolean {
  return peekBudget(origin)?.isHealthy("background") ?? true;
}

export function listBudgets(): { origin: string; budget: RequestBudget }[] {
  return [...budgets.entries()].map(([origin, budget]) => ({
    origin,
    budget,
  }));
}

export function subscribeBudgets(fn: () => void): () => void {
  registryListeners.add(fn);
  return () => {
    registryListeners.delete(fn);
  };
}

/** Changes whenever any budget's state does (useSyncExternalStore snapshot). */
export function budgetsVersion(): number {
  return registryVersion;
}

/** Origin key for a source + instance (matches the adapters' registrations). */
export function budgetOrigin(source: string, instance: string): string {
  // Only Lemmy has many hosts; Reddit and Hacker News are one origin each.
  return source === "lemmy" ? `lemmy:${instance.toLowerCase()}` : source;
}

/** Test hook. */
export function __resetBudgets(): void {
  budgets.clear();
  registryListeners.clear();
  registryVersion = 0;
}
