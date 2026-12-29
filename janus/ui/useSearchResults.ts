import { useCallback, useEffect, useRef, useState } from "react";

import type { SourceAdapter } from "../core/adapter";
import type { TimeWindow } from "../core/capabilities";
import type { JanusId } from "../core/ids";
import type { Comment, Post, User } from "../core/model";
import type { Page } from "../core/pagination";
import { SearchRun, type SearchView } from "./searchRun";
import { MIN_SEARCH_CHARS } from "./useCommunitySearch";

interface Hits {
  posts: Post;
  comments: Comment;
  users: User;
}
type Kind = keyof Hits;
type Hit<K extends Kind> = Hits[K];

export interface SearchResults<T> extends SearchView<T> {
  /** Nothing to show for this search yet. */
  loading: boolean;
  /** `items` answer the previous search of this kind, until this one's do. */
  stale: boolean;
  /** Names the list on screen: a new one starts at the top. */
  listKey: string;
  /** The list neared its end. */
  loadMore: () => void;
  /** The reader asked for more themselves. */
  loadMoreNow: () => void;
  /** Ask again: the sources that failed, or all of them after an error. */
  retry: () => void;
  /** The reader started scrolling (see {@link SearchRun.hold}). */
  hold: () => void;
}

/** Finished searches kept for coming back to. */
const KEEP = 4;

const NOTHING: SearchView<never> = {
  items: [],
  waiting: [],
  failures: [],
  loadingMore: false,
  atEnd: false,
};

/**
 * Posts, comments or people matching `q`, from every source given, paged. What it
 * returns always belongs to the arguments of THIS render: a result set is
 * tagged with the search it answers, so switching from people to posts can't
 * hand a person to a post card, not even for a frame.
 *
 * The last few finished searches are kept while the screen is open: flipping
 * between tabs or sorts and back asks nobody again.
 */
export function useSearchResults<K extends Kind>({
  q,
  kind,
  sources,
  sort,
  timeWindow,
  communityId,
  communityIds,
  enabled = true,
  onSettled,
}: {
  /** Trimmed; under {@link MIN_SEARCH_CHARS} nothing is searched. */
  q: string;
  kind: K;
  sources: SourceAdapter[];
  sort?: string;
  timeWindow?: TimeWindow;
  communityId?: JanusId;
  /** A multireddit's. */
  communityIds?: JanusId[];
  enabled?: boolean;
  /** Every source has answered or failed. */
  onSettled?: (view: SearchView<Hit<K>>) => void;
}): SearchResults<Hit<K>> {
  type T = Hit<K>;
  const key =
    enabled && q.length >= MIN_SEARCH_CHARS
      ? JSON.stringify([
          kind,
          q,
          sort,
          timeWindow,
          communityId,
          communityIds,
          // The account too: signing in changes what a source answers.
          sources.map((a) => `${a.source}:${a.instance}:${a.account.id}`),
        ])
      : null;
  const [shown, setShown] = useState<{
    key: string;
    kind: Kind;
    view: SearchView<T>;
  } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const run = useRef<SearchRun<T> | null>(null);
  const finished = useRef(new Map<string, SearchRun<T>>());
  const settled = useRef(onSettled);
  settled.current = onSettled;

  useEffect(() => {
    if (!key) {
      setShown(null);
      return;
    }
    const kept = finished.current.get(key);
    const r: SearchRun<T> =
      kept ??
      new SearchRun<T>(
        sources,
        (a, page) =>
          a.search(q, kind, {
            ...page,
            sort,
            timeWindow,
            communityId,
            communityIds,
          }) as Promise<Page<T>>,
        {
          change: (view) => {
            if (run.current === r) setShown({ key, kind, view });
          },
          settled: (view) => settled.current?.(view),
        },
      );
    run.current = r;
    if (kept) setShown({ key, kind, view: kept.view() });
    else r.start();
    return () => {
      run.current = null;
      finished.current.delete(key);
      if (!r.done) {
        r.stop(); // superseded: whatever it's still asking is wasted
        return;
      }
      finished.current.set(key, r);
      if (finished.current.size > KEEP)
        finished.current.delete(finished.current.keys().next().value!);
    };
    // `key` covers every argument the run reads.
  }, [key, attempt]);

  const current = shown && shown.key === key ? shown : null;
  const previous = !current && key && shown?.kind === kind ? shown : null;
  const view = (current ?? previous)?.view ?? NOTHING;
  const failed = !!current?.view.error;

  const loadMore = useCallback(() => void run.current?.loadMore(), []);
  const loadMoreNow = useCallback(() => void run.current?.loadMore(true), []);
  const hold = useCallback(() => run.current?.hold(), []);
  const retry = useCallback(() => {
    if (!failed) {
      run.current?.retryFailed();
      return;
    }
    setShown(null);
    setAttempt((n) => n + 1);
  }, [failed]);

  return {
    ...(previous ? { ...NOTHING, items: view.items } : view),
    loading: !!key && !current,
    stale: !!previous,
    listKey: (current ?? previous)?.key ?? "",
    loadMore,
    loadMoreNow,
    retry,
    hold,
  };
}
