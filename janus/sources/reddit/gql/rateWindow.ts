import type {
  RateLimitHeaders,
  RequestPriority,
} from "../../../core/requestBudget";
import type { GqlHost } from "./operations";

/**
 * Reddit's app API keeps its own rate window, apart from www's: about 600
 * requests per ~10 minutes per loid (500 per IP without the X-Reddit-Loid
 * header), counted separately on each host. Its `x-ratelimit-*` headers come
 * here (the transport's rateLimitSink) rather than into the shared Reddit
 * budget, which would otherwise flip between two servers' numbers.
 *
 * The shared budget still schedules every request, but a 429 from the app
 * API doesn't pause it: it empties this window instead, until its reset (a
 * minute without one), so the app API waits and www goes on. This keeps
 * the app API's own floors, the same as the budget's: a background request
 * needs more than 40 % of the window left, a visible one more than 10 %, an
 * interactive one anything at all. A window it hasn't seen yet, or one that
 * has rolled over, lets everything through.
 */

const FLOORS: Record<RequestPriority, number> = {
  interactive: 0,
  visible: 0.1,
  background: 0.4,
};
/** How long a 429 with no reset holds the window at zero. */
const DEFAULT_RESET_S = 60;

interface HostWindow {
  limit?: number;
  remaining?: number;
  resetAt?: number;
}

export class GqlRateWindow {
  private readonly now: () => number;
  private readonly hosts = new Map<GqlHost, HostWindow>();

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** One response's headers and status (any status, 429 included). */
  observe(host: GqlHost, h: RateLimitHeaders | null, status: number): void {
    const now = this.now();
    const w = this.hosts.get(host) ?? {};
    if (h?.used !== undefined && h.remaining !== undefined)
      w.limit = Math.max(1, Math.round(h.used + h.remaining));
    if (h?.remaining !== undefined) {
      w.remaining = Math.max(0, Math.floor(h.remaining));
      if (w.limit === undefined || w.remaining > w.limit) w.limit = w.remaining;
    }
    if (h?.resetSeconds !== undefined) w.resetAt = now + h.resetSeconds * 1000;
    if (status === 429) {
      w.remaining = 0;
      // A 429 must hold the window. With no reset ahead (none sent, or an
      // earlier window's that has passed), it holds for a minute.
      if (w.resetAt === undefined || w.resetAt <= now)
        w.resetAt = now + DEFAULT_RESET_S * 1000;
    }
    this.hosts.set(host, w);
  }

  /** Whether a request at `priority` may go to `host` now. */
  allow(
    host: GqlHost,
    priority: RequestPriority,
  ): { ok: true } | { ok: false; retryAfterSeconds: number } {
    const w = this.current(host);
    if (w?.remaining === undefined) return { ok: true };
    const floor = FLOORS[priority] * (w.limit ?? w.remaining);
    if (w.remaining > floor) return { ok: true };
    const waitMs = w.resetAt !== undefined ? w.resetAt - this.now() : 0;
    return {
      ok: false,
      retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1000)),
    };
  }

  /** At or under the background floor: optional work should wait. */
  low(host: GqlHost): boolean {
    const w = this.current(host);
    if (w?.remaining === undefined || w.limit === undefined) return false;
    return w.remaining <= FLOORS.background * w.limit;
  }

  /** For Settings → About: each host seen so far. */
  status(): {
    host: GqlHost;
    limit?: number;
    remaining?: number;
    resetInSec?: number;
  }[] {
    const now = this.now();
    return [...this.hosts.keys()].map((host) => {
      const w = this.current(host);
      if (!w) return { host, limit: this.hosts.get(host)?.limit };
      return {
        host,
        limit: w.limit,
        remaining: w.remaining,
        resetInSec:
          w.resetAt !== undefined
            ? Math.max(0, Math.ceil((w.resetAt - now) / 1000))
            : undefined,
      };
    });
  }

  /** The host's window, or undefined once its reset has passed. */
  private current(host: GqlHost): HostWindow | undefined {
    const w = this.hosts.get(host);
    if (!w) return undefined;
    if (w.resetAt !== undefined && this.now() >= w.resetAt) return undefined;
    return w;
  }
}
