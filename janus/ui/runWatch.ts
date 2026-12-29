import type { Post, Comment } from "../core/model";
import type { SourceAdapter } from "../core/adapter";
import type { SavedSearch } from "../app/savedSearches";
import { parseId, type SourceKind, type JanusId } from "../core/ids";
import { resolveSeriesEdition } from "../app/seriesResolve";
import { HN_INSTANCE } from "../sources/hn/ids";
import { bodyHas } from "./threadSearch";
import {
  AggregateFeedError,
  sourceFailure,
  type SourceFailure,
} from "./feedFailures";

/**
 * Resolve which adapters a watch fans out over, then run its query as a
 * newest-first post search on each and merge — newest across sources first.
 * Cross-network falls straight out of the adapter interface: a global watch
 * hits Reddit, the focused Lemmy instance and (while it's on) Hacker News,
 * like the search it was made from; a community watch hits just that
 * community's origin. Pure given its adapters, so it's easy to test.
 */
export interface WatchAdapters {
  reddit: SourceAdapter;
  /** The focused Lemmy adapter (back-compat single-source view). */
  lemmy: SourceAdapter;
  /** `useHackerNews()`: null while it's switched off. */
  hn?: SourceAdapter | null;
  adapterForEntity: (e: {
    source: SourceKind;
    instance: string;
  }) => SourceAdapter;
}

export function adaptersForWatch(
  search: SavedSearch,
  ctx: WatchAdapters,
): SourceAdapter[] {
  if (search.communityId) {
    const parts = parseId(search.communityId as Parameters<typeof parseId>[0]);
    return [
      ctx.adapterForEntity({
        source: parts.source as SourceKind,
        instance: parts.instance,
      }),
    ];
  }
  if (search.source === "reddit") return [ctx.reddit];
  if (search.source === "lemmy") return [ctx.lemmy];
  if (search.source === "hn")
    return [ctx.adapterForEntity({ source: "hn", instance: HN_INSTANCE })];
  return [ctx.reddit, ctx.lemmy, ...(ctx.hn ? [ctx.hn] : [])];
}

/** Who a global search or watch asks: "Reddit + Lemmy", and HN while it's on. */
export const everywhereLabel = (hn: unknown): string =>
  `Reddit + Lemmy${hn ? " + HN" : ""}`;

/** Search sorts are lowercase, except Lemmy's PascalCase — pick "newest". */
function newestSort(adapter: SourceAdapter): string {
  return adapter.source === "lemmy" ? "New" : "new";
}

export interface WatchRun {
  posts: Post[];
  /** Sources that couldn't be searched while another answered. */
  failures: SourceFailure[];
}

/**
 * Throws when NO source could be searched: "nothing new" is only true of a
 * check that happened.
 */
export async function runWatch(
  search: SavedSearch,
  ctx: WatchAdapters,
  limit = 25,
): Promise<WatchRun> {
  const adapters = adaptersForWatch(search, ctx);
  const settled = await Promise.allSettled(
    adapters.map((a) =>
      a.search(search.query, "posts", {
        limit,
        sort: newestSort(a),
        communityId: search.communityId
          ? (search.communityId as Parameters<typeof parseId>[0])
          : undefined,
      }),
    ),
  );
  const failures = settled.flatMap((r, i) =>
    r.status === "rejected" ? [sourceFailure(adapters[i], r.reason)] : [],
  );
  if (failures.length === adapters.length)
    throw failures.length === 1
      ? failures[0].error
      : new AggregateFeedError(failures);
  const posts: Post[] = settled.flatMap((r) =>
    r.status === "fulfilled"
      ? (r.value.items.filter((i) => "title" in i) as Post[])
      : [],
  );
  // Newest across sources first; de-dupe federated echoes by dedupKey.
  const seen = new Set<string>();
  return {
    posts: posts
      .sort((a, b) => b.createdAt - a.createdAt)
      .filter((p) => {
        const k = p.dedupKey ?? p.id;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      }),
    failures,
  };
}

/**
 * What decides "new" for a watch: when it was made and last looked at, and
 * what it has shown.
 */
export type WatchBaseline = Pick<
  SavedSearch,
  "seenIds" | "createdAt" | "lastCheckedAt"
>;

const onHn = (id: string): boolean => id.startsWith("hn:");

/**
 * Ids in `results` that are news to this watch — the "N new" count: posted
 * since you made it, and not shown to you yet. Whatever already existed when
 * the watch was made is a result, not news. A watch can also be older than
 * its Hacker News (switched on since): until it has shown something from
 * there, what was posted before you last looked isn't news either.
 */
export function unseenIds(
  watch: WatchBaseline,
  results: readonly { id: string; createdAt: number }[],
): string[] {
  const seen = new Set(watch.seenIds);
  const hnSince = watch.seenIds.some(onHn)
    ? watch.createdAt
    : Math.max(watch.createdAt, watch.lastCheckedAt);
  return results
    .filter(
      (r) =>
        r.createdAt > (onHn(r.id) ? hnSince : watch.createdAt) &&
        !seen.has(r.id),
    )
    .map((r) => r.id);
}

/** Comments whose body contains the query (case-insensitive), newest first. */
export function filterCommentsByQuery(
  comments: readonly Comment[],
  query: string,
): Comment[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return comments
    .filter((c) => bodyHas(c.body.text, q))
    .sort((a, b) => b.createdAt - a.createdAt);
}

export interface CommentWatchResult {
  /** The thread edition the matches came from (for navigation), or null. */
  post: Post | null;
  matches: Comment[];
}

/**
 * Run a comment watch: resolve the newest edition of the watched thread series
 * (so it follows r/churning's daily as it rotates), fetch its comments, and
 * keep the ones matching the keyword. Falls back to the thread the watch was
 * created from if the series search comes up empty. Single-community by
 * nature, but works the same on a subreddit or a Lemmy community. Throws when
 * the comments can't be read; a missing `post` only costs the way in.
 */
export async function runCommentWatch(
  search: SavedSearch,
  ctx: WatchAdapters,
): Promise<CommentWatchResult> {
  if (!search.communityId) return { post: null, matches: [] };
  const parts = parseId(search.communityId as JanusId);
  const adapter = ctx.adapterForEntity({
    source: parts.source as SourceKind,
    instance: parts.instance,
  });

  // Resolve the newest edition of the series.
  let postId = search.postId;
  let edition: Post | null = null;
  const { seriesKey, seriesLabel } = search;
  if (seriesKey && seriesLabel) {
    try {
      edition = await resolveSeriesEdition(
        adapter,
        search.communityId,
        seriesLabel,
        seriesKey,
      );
      if (edition) postId = edition.id;
    } catch {
      /* fall back to the stored postId */
    }
  }
  if (!postId) return { post: null, matches: [] };

  const [post, comments] = await Promise.all([
    // The series search already returned the edition whole.
    edition ?? adapter.getPost(postId as JanusId).catch(() => null),
    adapter
      .getComments(postId as JanusId, { sort: newestSort(adapter) })
      .then((p) => p.items),
  ]);
  return { post, matches: filterCommentsByQuery(comments, search.query) };
}
