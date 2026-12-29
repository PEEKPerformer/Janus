/**
 * Live thread mode — the merge logic behind auto-refreshing comments (game
 * threads, megathreads, AMAs). A silent refetch replaces the comment set;
 * anything not seen before is "live-new" and gets the NEW treatment. Pure and
 * source-agnostic: both adapters' comments flow through unchanged.
 */

/** How often live mode refetches. Gentle on both networks' rate limits. */
export const LIVE_REFRESH_MS = 20_000;

/** When the newest of these was written (ms), 0 for none. */
export function newestAt(comments: readonly { createdAt: number }[]): number {
  return comments.reduce((at, c) => Math.max(at, c.createdAt), 0);
}

/**
 * Ids present in `incoming` that aren't in `known` — the fresh arrivals.
 * One written before `since` isn't fresh, only unseen: a refetch can hold
 * more of the thread than the page on screen did, or rank an old comment
 * into it.
 */
export function diffNewIds(
  known: ReadonlySet<string>,
  incoming: readonly { id: string; createdAt?: number }[],
  since = 0,
): string[] {
  const out: string[] = [];
  const dup = new Set<string>();
  for (const c of incoming) {
    if ((c.createdAt ?? Infinity) <= since) continue;
    if (!known.has(c.id) && !dup.has(c.id)) {
      dup.add(c.id);
      out.push(c.id);
    }
  }
  return out;
}
