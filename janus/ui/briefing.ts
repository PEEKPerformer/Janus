import type { Post, Comment } from "../core/model";
import { parseId, type JanusId, type SourceKind } from "../core/ids";
import {
  listAllSeries,
  titleMatchesSeries,
  type FollowedSeries,
} from "../app/threadSeries";
import { listSavedSearches, type SavedSearch } from "../app/savedSearches";
import { getVisit } from "../app/threadVisits";
import { isOffline } from "../app/offline";
import { getPackedPost, listPackedItems } from "../app/offlinePack";
import { NetworkError } from "../core/errors";
import { resolveSeriesEdition, newestSortFor } from "../app/seriesResolve";
import {
  filterCommentsByQuery,
  unseenIds,
  type WatchAdapters,
} from "./runWatch";

/**
 * The Briefing — one digest per followed thread series, answering "what did
 * I miss?" for megathread-heavy communities (r/churning's dailies, game
 * threads, !casualconversation). Per series it resolves today's edition and
 * reports, against YOUR read state:
 *
 *  - a brand-new edition you haven't opened at all,
 *  - how many comments arrived since your last visit (threadVisits baseline),
 *  - unseen matches for every comment watch attached to the series,
 *  - the top-scored comments posted since you last looked (the "important"
 *    part — big datapoints surface even when you don't have a watch for them).
 *
 * ONE comments fetch per series powers both the watch matching and top-new,
 * paced politely. Cross-network by construction: a Lemmy daily briefs exactly
 * like a subreddit's.
 */

export interface WatchDigest {
  watch: SavedSearch;
  matches: Comment[];
  unseen: number;
}

export interface SeriesBriefing {
  series: FollowedSeries;
  /** Today's edition, or null when none was found (or known before a failure). */
  edition: Post | null;
  /**
   * Set when the community couldn't be asked just now. What the rest says is
   * then from the last check, or `edition` is the plane-mode pack's copy.
   */
  error?: Error;
  /** You've never opened this edition. */
  newEdition: boolean;
  /** Comments since your last visit (full count for a never-opened edition). */
  newComments: number;
  watches: WatchDigest[];
  /** Top-scored ROOT comment threads newer than your last visit, best first. */
  topNew: Comment[];
}

export interface BriefingOptions {
  sleep?: (ms: number) => Promise<void>;
  paceMs?: number;
  /** How many top new comment THREADS to surface per series. */
  topCount?: number;
  /** The last briefing: a series that can't be asked now keeps what it said. */
  previous?: readonly SeriesBriefing[];
  /** Each series as it's done (they're asked one after another). */
  onItem?: (item: SeriesBriefing) => void;
}

/** The newest packed edition of a series, for when nothing can be asked. */
function packedEdition(s: FollowedSeries): Post | null {
  const posts = listPackedItems()
    .filter(
      (i) =>
        i.status !== "failed" &&
        i.communityId === s.communityId &&
        titleMatchesSeries(i.title, s.seriesKey),
    )
    .map((i) => getPackedPost(i.id))
    .filter((p): p is Post => !!p);
  return posts.sort((a, b) => b.createdAt - a.createdAt)[0] ?? null;
}

/** Series with anything to show you — drives the "N to catch up" header. */
export function briefingNewsCount(items: readonly SeriesBriefing[]): number {
  return items.filter(
    (b) =>
      b.newEdition || b.newComments > 0 || b.watches.some((w) => w.unseen > 0),
  ).length;
}

export async function buildBriefing(
  ctx: WatchAdapters,
  opts: BriefingOptions = {},
): Promise<SeriesBriefing[]> {
  const sleep =
    opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const paceMs = opts.paceMs ?? 400;
  const topCount = opts.topCount ?? 5;

  const series = listAllSeries();
  const commentWatches = listSavedSearches().filter(
    (s) => s.kind === "comments",
  );

  const out: SeriesBriefing[] = [];
  for (const s of series) {
    const parts = parseId(s.communityId as JanusId);
    const adapter = ctx.adapterForEntity({
      source: parts.source as SourceKind,
      instance: parts.instance,
    });

    if (out.length > 0 && !isOffline()) await sleep(paceMs);
    const before = opts.previous?.find((b) => b.series.id === s.id);
    let edition: Post | null = null;
    let error: Error | undefined;
    try {
      if (isOffline()) throw new NetworkError("You're offline.");
      edition = await resolveSeriesEdition(
        adapter,
        s.communityId,
        s.label,
        s.seriesKey,
      );
    } catch (e) {
      // Not "no edition": the row says it couldn't check, over what it knew.
      error = e instanceof Error ? e : new Error(String(e));
      edition = before?.edition ?? packedEdition(s);
    }

    const seriesWatches = commentWatches.filter(
      (w) => w.communityId === s.communityId && w.seriesKey === s.seriesKey,
    );
    // One fetch serves watch matching AND top-new.
    let comments: Comment[] | null = null;
    if (edition && !error && (seriesWatches.length > 0 || topCount > 0)) {
      try {
        comments = await adapter
          .getComments(edition.id as JanusId, {
            sort: newestSortFor(adapter),
            limit: 100,
          })
          .then((p) => p.items);
      } catch {
        /* comments unreachable — edition status still shows */
      }
    }
    // Without them, what the last check found in this same edition.
    const known = before?.edition?.id === edition?.id ? before : undefined;

    const watches: WatchDigest[] = seriesWatches.map((watch) => {
      const matches = comments
        ? filterCommentsByQuery(comments, watch.query)
        : (known?.watches.find((w) => w.watch.id === watch.id)?.matches ?? []);
      return {
        watch,
        matches,
        unseen: unseenIds(watch.seenIds, matches).length,
      };
    });
    const visit = edition ? getVisit(edition.id) : undefined;
    const newEdition = !!edition && !visit;
    const newComments = Math.max(
      0,
      (edition?.commentCount ?? 0) - (visit?.commentCount ?? 0),
    );
    const since = visit?.lastVisit ?? 0;
    // Top-level threads only: a megathread's signal lives in its root
    // comments (datapoints, questions) — replies belong in the thread
    // itself, one tap away.
    const topNew = (comments ?? known?.topNew ?? [])
      .filter((c) => !c.parentId && c.createdAt > since)
      .sort((a, b) => b.score - a.score)
      .slice(0, topCount);

    const item: SeriesBriefing = {
      series: s,
      edition,
      ...(error ? { error } : null),
      newEdition,
      newComments,
      watches,
      topNew,
    };
    out.push(item);
    opts.onItem?.(item);
  }
  return out;
}
