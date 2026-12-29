import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SourceAdapter } from "../../../core/adapter";
import type { Comment, LoadMoreRef, Post } from "../../../core/model";
import type { JanusId } from "../../../core/ids";
import type { Page } from "../../../core/pagination";
import { NotFoundError } from "../../../core/errors";
import {
  buildCommentTree,
  filledRows,
  flattenVisible,
  keepSameRows,
  loadMoreKey,
  type VisibleComment,
} from "../../../core/comment-tree";
import {
  COMMENTS_CACHE,
  COMMENTS_TTL_MS,
  commentsCacheKey,
} from "../../../app/contentCaches";
import { defaultCommentSortFor } from "../../../app/commentSortResolve";
import {
  getCommunitySort,
  setCommunitySort,
} from "../../../app/communityPrefs";
import { getPackedItem } from "../../../app/offlinePack";
import { track, trackError } from "../../../app/analytics";
import { useCachedAsync, useOffline } from "../../hooks";
import { newestAt } from "../../liveThread";
import {
  foldedAsBefore,
  foldedIn,
  foldsIn,
  noteStart,
  rememberFolds,
  unopenedIn,
} from "./threadFolds";
import { useLiveThread } from "./useLiveThread";
import { toastRefreshFailed } from "./feedback";

const EMPTY = new Set<JanusId>();

/** What is now true of some comments, by id. */
type CommentChanges = ReadonlyMap<JanusId, Partial<Comment>>;

function toggled<T>(set: Set<T>, id: T, on: boolean): Set<T> {
  if (set.has(id) === on) return set;
  const next = new Set(set);
  if (on) next.add(id);
  else next.delete(id);
  return next;
}

/**
 * The thread's comment data: sort (default + remembered per community), the
 * cache-first fetch, locally-added comments, live mode, the built tree,
 * collapse state (remembered for the session), and load-more paging.
 *
 * Comments are textual and re-read constantly (History / Read Later / watches /
 * scroll-restore all reopen threads). The shared cache (also bulk-warmed by
 * the plane-mode packer) means a reopen within the TTL paints instantly AND
 * skips the network — fewer Reddit hits. Live mode and pull-to-refresh still
 * fetch fresh.
 */
export function useThreadComments({
  post,
  adapter,
  defaultSortSetting,
  rememberCommunitySort,
  collapseAutoModerator,
  startRepliesFolded = false,
  focused,
  onRefreshed,
  beforeInsert,
}: {
  post: Post;
  /** The adapter that OWNS this post (W2). */
  adapter: SourceAdapter;
  defaultSortSetting: string;
  rememberCommunitySort: boolean;
  collapseAutoModerator: boolean;
  /** Open with only the top-level comments (as set when the thread opened). */
  startRepliesFolded?: boolean;
  /** Screen focus — live mode only polls while focused. */
  focused: boolean;
  /** A pull-to-refresh brought new comments (the post may have changed too). */
  onRefreshed?: () => void;
  /** A "load more" is about to put its rows in (to animate them). */
  beforeInsert?: () => void;
}) {
  const beforeInsertRef = useRef(beforeInsert);
  beforeInsertRef.current = beforeInsert;
  const commentSorts = adapter.capabilities.sorts.comment;
  // Resolve the user's default comment sort against this adapter's options
  // case-insensitively (Lemmy ids are PascalCase, Reddit lowercase), so one
  // unified preference like "top" works across both sources.
  const [commentSort, setCommentSortState] = useState<string>(() =>
    defaultCommentSortFor(commentSorts, defaultSortSetting),
  );
  // Honour the community's remembered comment sort (if enabled).
  useEffect(() => {
    if (!rememberCommunitySort) return;
    let alive = true;
    void getCommunitySort(post.community.id, "comment").then((saved) => {
      if (alive && saved && commentSorts.some((s) => s.id === saved)) {
        setCommentSortState(saved);
      }
    });
    return () => {
      alive = false;
    };
  }, [post.community.id]);

  // Offline, a packed thread opens under the sort it was PACKED with when the
  // current default has no cached page (you changed the default after
  // packing) — otherwise it would look unpacked. Sticky for this screen (no
  // reshuffle when the signal returns) until you pick a sort yourself.
  const offline = useOffline();
  const [userPicked, setUserPicked] = useState(false);
  const [latchedSort, setLatchedSort] = useState<string | null>(null);
  const liveFallback = useMemo(
    () =>
      offline && !userPicked
        ? packedSortFallback(post.source, post.id, commentSort, commentSorts)
        : null,
    [offline, userPicked, post.source, post.id, commentSort],
  );
  useEffect(() => {
    if (liveFallback) setLatchedSort(liveFallback);
  }, [liveFallback]);
  const effectiveSort =
    liveFallback ?? (userPicked ? null : latchedSort) ?? commentSort;

  const cacheKey = commentsCacheKey(post.source, post.id, effectiveSort);
  const comments = useCachedAsync(
    COMMENTS_CACHE,
    cacheKey,
    COMMENTS_TTL_MS,
    () => adapter.getComments(post.id, { sort: effectiveSort || undefined }),
    [post.id, effectiveSort],
    { cacheFirst: true },
  );
  // A failed thread load (once per distinct error) — code only.
  const loadError = comments.error;
  useEffect(() => {
    if (loadError) trackError("thread", loadError);
  }, [loadError]);
  // Locally-submitted comments, merged into the fetched set and re-threaded.
  const [extraComments, setExtraComments] = useState<Comment[]>([]);
  const addComments = useCallback((more: Comment[]) => {
    if (more.length) setExtraComments((prev) => [...prev, ...more]);
  }, []);
  // The ones you wrote, for the cached page (see keepChanges).
  const posted = useRef<Comment[]>([]);
  const addPosted = useCallback(
    (created: Comment) => {
      posted.current.push(created);
      addComments([created]);
    },
    [addComments],
  );

  // Load-more rows already expanded (hides the row), by loadMoreKey: a
  // comment's replies under its id, the rest of its level under `<id>#more`,
  // so the two rows never share a state.
  const [loadedMore, setLoadedMore] = useState<Set<JanusId>>(new Set());
  /** `answer` joins `shown`: rows it leaves with nothing behind them go. */
  const hideFilled = useCallback(
    (answer: Comment[], shown: ReadonlyMap<string, Comment>) => {
      const filled = filledRows(answer, shown);
      if (filled.length) setLoadedMore((prev) => new Set([...prev, ...filled]));
    },
    [],
  );

  const fetched = comments.data?.items;
  const [live, setLive] = useState(false);
  // Ids on screen, for live-mode diffing — computed once per data change, not
  // on every render (T10).
  const knownIds = useMemo(() => {
    const s = new Set<string>();
    for (const c of fetched ?? []) s.add(c.id);
    for (const c of extraComments) s.add(c.id);
    return s;
  }, [fetched, extraComments]);
  // The fetched page alone: a reply you just posted is newer than ones from
  // others that haven't arrived yet.
  const knownUntil = useMemo(() => newestAt(fetched ?? []), [fetched]);
  const liveThread = useLiveThread({
    enabled: live,
    focused,
    fetchComments: () =>
      adapter.getComments(post.id, { sort: effectiveSort || undefined }),
    knownIds,
    knownUntil,
  });
  const { liveComments, liveNewIds, reset: resetLive } = liveThread;

  // One comment with what it answers and its replies, shown in place of the
  // thread (see openConversation).
  const [conversation, setConversation] = useState<{
    id: JanusId;
    items: Comment[];
  } | null>(null);
  const conversationRef = useRef(conversation);
  conversationRef.current = conversation;
  // The thread's own comments by id, also while a conversation is up instead.
  const threadById = useRef<() => Map<string, Comment>>(() => new Map());
  threadById.current = () =>
    new Map(
      mergeComments(liveComments ?? fetched ?? [], extraComments).map((c) => [
        c.id,
        c,
      ]),
    );
  /**
   * Bring in a comment the loaded thread doesn't have. When it answers one
   * that is on screen it joins the thread there. In a busy thread its root is
   * usually past the first page: then the conversation is shown by itself.
   * Resolves with which it was, and rejects when it couldn't be read.
   * `again`: refresh the one that's open.
   */
  const openConversation = useCallback(
    async (id: JanusId, again = false): Promise<"joined" | "alone"> => {
      const { items } = await adapter.getComments(post.id, {
        parentId: id,
        sort: effectiveSort || undefined,
      });
      if (!items.some((c) => c.id === id)) throw new NotFoundError();
      // Refreshed after "Show full thread": it's not what's on screen now.
      if (again && conversationRef.current?.id !== id) return "joined";
      const known = threadById.current();
      const joins =
        !conversationRef.current &&
        items.some(
          (c) => known.has(c.id) || (c.parentId && known.has(c.parentId)),
        );
      if (joins) {
        addComments(items);
        hideFilled(items, known);
      } else setConversation({ id, items });
      return joins ? "joined" : "alone";
    },
    [adapter, post.id, effectiveSort, addComments, hideFilled],
  );
  /** Back to the thread. What the conversation had stays in it. */
  const closeConversation = useCallback(() => {
    const open = conversationRef.current;
    if (!open) return;
    addComments(open.items);
    hideFilled(open.items, threadById.current());
    setConversation(null);
  }, [addComments, hideFilled]);

  const baseComments = conversation?.items ?? liveComments ?? fetched;
  // Local extras (your posted replies, load-more pages) drop out once the
  // server copy arrives (refresh, live tick, sort change) — otherwise the
  // tree gets the same node twice and FlashList duplicate keys.
  // A conversation takes only what's under it, and what you say to the post.
  const allComments = useMemo(
    () =>
      mergeComments(
        baseComments ?? [],
        conversation
          ? extrasUnder(conversation.items, extraComments, posted.current)
          : extraComments,
      ),
    [baseComments, conversation, extraComments],
  );
  const roots = useMemo(() => buildCommentTree(allComments), [allComments]);
  const byId = useMemo(() => {
    const m = new Map<string, Comment>();
    for (const c of allComments) m.set(c.id, c);
    return m;
  }, [allComments]);
  const byIdRef = useRef(byId);
  byIdRef.current = byId;

  const setCommentSort = useCallback(
    (id: string) => {
      if (id === effectiveSort) return;
      track("sort_changed", { surface: "comments", sort: id });
      // An explicit choice ends the offline packed-sort fallback.
      setUserPicked(true);
      setLatchedSort(null);
      setCommentSortState(id);
      // A different sort invalidates the live snapshot, and is a way of
      // reading the thread, not one conversation.
      resetLive();
      closeConversation();
      if (rememberCommunitySort)
        void setCommunitySort(post.community.id, "comment", id);
    },
    [
      effectiveSort,
      rememberCommunitySort,
      post.community.id,
      resetLive,
      closeConversation,
    ],
  );
  // So is watching it live.
  useEffect(() => {
    if (live) closeConversation();
  }, [live, closeConversation]);

  // What you folded and opened here, kept for the session (threadFolds). How
  // comments start (AutoModerator's folded) is worked out under it, so a
  // refresh or a late arrival can't undo a choice.
  const [folds, setFolds] = useState(() => foldsIn(post.id));
  const collapsed = useMemo(
    () => foldedIn(roots, folds, { autoModerator: collapseAutoModerator }),
    [roots, folds, collapseAutoModerator],
  );
  // One conversation is there to be read whole.
  const [startFolded] = useState(startRepliesFolded);
  const foldReplies = startFolded && !conversation;
  const [sameRows] = useState(() => !startFolded || foldedAsBefore(post.id));
  useEffect(() => noteStart(post.id, startFolded), [post.id, startFolded]);
  const repliesHidden = useMemo(
    () => (foldReplies ? unopenedIn(roots, folds, collapsed) : EMPTY),
    [foldReplies, roots, folds, collapsed],
  );
  const foldState = useRef({ folds, collapsed, repliesHidden });
  foldState.current = { folds, collapsed, repliesHidden };
  const fold = useCallback(
    (ids: readonly JanusId[], on: boolean) => {
      const next = new Map(foldState.current.folds);
      for (const id of ids) next.set(id, on);
      foldState.current.folds = next;
      rememberFolds(post.id, next);
      setFolds(next);
    },
    [post.id],
  );
  /** As of the last tap, drawn yet or not. Its replies alone count too. */
  const isFolded = useCallback((id: JanusId) => {
    const now = foldState.current;
    return (
      now.folds.get(id) ?? (now.collapsed.has(id) || now.repliesHidden.has(id))
    );
  }, []);
  const toggleCollapsed = useCallback(
    (id: JanusId) => fold([id], !isFolded(id)),
    [fold, isFolded],
  );
  const setCollapsedFor = useCallback(
    (id: JanusId, on: boolean) => fold([id], on),
    [fold],
  );
  /** Expand every id given (a search hit's collapsed ancestors). */
  const expand = useCallback(
    (ids: string[]) => {
      const shut = (ids as JanusId[]).filter(isFolded);
      if (shut.length) fold(shut, false);
    },
    [fold, isFolded],
  );
  /**
   * What's under these is to be seen in a thread that starts folded, now and
   * once there is something. One you folded yourself stays folded.
   */
  const showUnder = useCallback(
    (ids: readonly string[]) => {
      if (!startFolded) return;
      const now = foldState.current;
      const unset = (ids as readonly JanusId[]).filter(
        (id) => !now.folds.has(id) && !now.collapsed.has(id),
      );
      if (unset.length) fold(unset, false);
    },
    [startFolded, fold],
  );

  // Load-more rows being fetched (spinner) and failed (retry), by key, as in
  // loadedMore.
  const [loadingMore, setLoadingMore] = useState<Set<JanusId>>(new Set());
  const [failedMore, setFailedMore] = useState<Set<JanusId>>(new Set());
  const busyRef = useRef(new Set<JanusId>());
  const loadMore = useCallback(
    /**
     * Resolves with the comments that are new to the thread (or, when none
     * are, the one now showing the row for more), or null when busy / failed.
     * `continuation` says the row is `parent`'s continuation, not its
     * replies.
     */
    async (
      parent: Comment,
      ref: LoadMoreRef,
      continuation = false,
    ): Promise<Comment[] | null> => {
      const key = loadMoreKey({ comment: parent, continuation });
      if (busyRef.current.has(key)) return null;
      busyRef.current.add(key);
      setLoadingMore((prev) => toggled(prev, key, true));
      setFailedMore((prev) => toggled(prev, key, false));
      try {
        const more = await adapter.loadMoreComments(post.id, ref);
        // Lemmy and Reddit's app API answer with the whole subtree, comments
        // already on screen included.
        const shown = byIdRef.current;
        const fresh = more.filter((c) => !shown.has(c.id));
        // The row for the rest of a level comes on its last comment. When that
        // one is here already (a conversation you came from, your own reply),
        // the last new one beside it takes the row, or it does itself.
        const enders = more.filter(
          (c) =>
            c.continuation && shown.has(c.id) && !shown.get(c.id)!.continuation,
        );
        for (const { id, parentId, continuation } of enders) {
          const last = fresh.map((c) => c.parentId).lastIndexOf(parentId);
          if (last >= 0) fresh[last] = { ...fresh[last], continuation };
          else
            setExtraComments((prev) =>
              withChanges(prev, new Map([[id, { continuation }]])),
            );
        }
        beforeInsertRef.current?.();
        // You asked for these: they don't start folded.
        if (startFolded && !continuation) fold([parent.id], false);
        addComments(fresh);
        setLoadedMore((prev) => toggled(prev, key, true));
        hideFilled(more, shown);
        return fresh.length ? fresh : enders;
      } catch {
        setFailedMore((prev) => toggled(prev, key, true));
        return null;
      } finally {
        busyRef.current.delete(key);
        setLoadingMore((prev) => toggled(prev, key, false));
      }
    },
    [adapter, post.id, addComments, hideFilled, startFolded, fold],
  );

  const rowsRef = useRef<VisibleComment[]>([]);
  const visible = useMemo<VisibleComment[]>(
    () =>
      (rowsRef.current = keepSameRows(
        rowsRef.current,
        flattenVisible(roots, collapsed, loadedMore, repliesHidden),
      )),
    [roots, collapsed, loadedMore, repliesHidden],
  );

  // Pull-to-refresh, of whichever is on screen: the thread, or one
  // conversation. What's there stays up until the answer comes, and the
  // spinner turns until then. (`comments.loading` never says so: with a
  // cached copy to show, the hook counts as loaded.) `at` is the network
  // loads of the thread there had been, so the one this asked for can be
  // told apart; null when it's the conversation that was asked for. Which
  // of the two is on screen can change before the answer comes.
  const [refreshing, setRefreshing] = useState<{ at: number | null } | null>(
    null,
  );
  const { reload, networkLoads } = comments;
  const refresh = useCallback(() => {
    const alone = conversationRef.current;
    if (!alone) {
      setRefreshing({ at: networkLoads });
      reload();
      return;
    }
    const mine = { at: null };
    setRefreshing(mine);
    openConversation(alone.id, true)
      .then(
        () => latest.current.onRefreshed?.(),
        (e) => {
          if (latest.current.tell)
            toastRefreshFailed(e, () => latest.current.refresh());
        },
      )
      .finally(() => setRefreshing((now) => (now === mine ? null : now)));
  }, [networkLoads, reload, openConversation]);
  // With nothing on screen the list itself says what went wrong; with the
  // screen covered it's not the moment.
  const tell = focused && allComments.length > 0;
  const latest = useRef({ tell, onRefreshed, refresh });
  latest.current = { tell, onRefreshed, refresh };
  useEffect(() => {
    if (!refreshing || refreshing.at === null) return;
    if (networkLoads === refreshing.at) return;
    setRefreshing(null);
    if (!loadError) {
      // It supersedes the live snapshot.
      resetLive();
      latest.current.onRefreshed?.();
    } else if (latest.current.tell)
      toastRefreshFailed(loadError, () => latest.current.refresh());
  }, [refreshing, networkLoads, loadError, resetLive]);
  /** Rewrites this thread's cached pages, whatever sort they were read in. */
  const updateCached = useCallback(
    (changes: CommentChanges, mine: readonly Comment[] = []) => {
      const now = Date.now();
      for (const sort of new Set([
        effectiveSort,
        ...commentSorts.map((s) => s.id),
      ])) {
        const key = commentsCacheKey(post.source, post.id, sort);
        const hit = COMMENTS_CACHE.read<Page<Comment>>(
          key,
          now,
          COMMENTS_TTL_MS,
        );
        if (!hit) continue;
        const { items } = hit.value;
        const ids = new Set(mergeComments(items, mine).map((c) => c.id));
        // A reply to a comment that page doesn't have would sit there alone.
        const placed = mine.filter((c) => !c.parentId || ids.has(c.parentId));
        const next = withChanges(mergeComments(items, placed), changes);
        if (next === items) continue;
        // No newer than it was: it's still refetched when it would have been.
        COMMENTS_CACHE.write(
          key,
          { ...hit.value, items: next },
          now - hit.ageMs,
        );
      }
    },
    [post.source, post.id, effectiveSort, commentSorts],
  );
  /**
   * Put what you did here into the cached pages, on the way out. Opened again
   * within minutes, or on a plane, the thread comes from one of them: without
   * this your reply was missing from it and your votes were gone.
   */
  const keepChanges = useCallback(
    (changes: CommentChanges) => {
      const mine = posted.current;
      if (changes.size || mine.length) updateCached(changes, mine);
    },
    [updateCached],
  );
  /**
   * Have every other copy of these comments say the same: the ones loaded on
   * their own, an open conversation's, and the cached pages of other sorts.
   * Whichever is shown next would otherwise be from before your vote.
   */
  const updateCopies = useCallback(
    (changes: CommentChanges) => {
      if (!changes.size) return;
      setExtraComments((prev) => withChanges(prev, changes));
      setConversation((prev) => {
        const items = prev && withChanges(prev.items, changes);
        return prev && items && items !== prev.items
          ? { ...prev, items }
          : prev;
      });
      updateCached(changes);
    },
    [updateCached],
  );

  // Another sort is another request; the old one's answer won't come.
  useEffect(() => setRefreshing(null), [effectiveSort]);

  return {
    commentSorts,
    /** The sort on screen (offline, possibly the one the thread was packed under). */
    commentSort: effectiveSort,
    setCommentSort,
    comments,
    /** Fetched (or live) comments plus local ones, in thread order. */
    allComments,
    byId,
    roots,
    visible,
    collapsed,
    /** Not collapsed, but showing none of their replies yet. */
    repliesHidden,
    /** It opened as tall as you left it: where you were is where it was. */
    sameRows,
    toggleCollapsed,
    setCollapsedFor,
    expand,
    showUnder,
    loadedMore,
    loadingMore,
    failedMore,
    loadMore,
    /** Into the thread on this screen; `addPosted` also into what's kept. */
    addComments,
    addPosted,
    keepChanges,
    updateCopies,
    /** The comment whose conversation is shown instead of the thread. */
    conversation: conversation?.id ?? null,
    openConversation,
    closeConversation,
    live,
    setLive,
    liveRunning: liveThread.running,
    liveNewIds,
    refresh,
    /** A pull-to-refresh is still waiting for its answer. */
    refreshing: refreshing !== null,
    /** The sort you picked is on its way (or its cached page is stale). */
    sortLoading:
      userPicked &&
      (comments.loading || (comments.revalidating && comments.stale)),
  };
}

/**
 * Offline: the sort a packed thread should open under instead of `sort`, or
 * null to keep `sort`. Falls back only when the pack recorded a different
 * sort, the current sort has no cached page (browsing may have cached it —
 * then it wins), and the packed sort's page IS cached. Pure over the stores.
 */
export function packedSortFallback(
  source: string,
  postId: string,
  sort: string,
  sorts: readonly { id: string }[],
): string | null {
  const row = getPackedItem(postId);
  const packed = row?.sort;
  if (!row || row.status === "failed" || !packed || packed === sort)
    return null;
  // The pack stores the resolved id, so it should be one of the adapter's.
  if (sorts.length && !sorts.some((s) => s.id === packed)) return null;
  const now = Date.now();
  if (
    COMMENTS_CACHE.read(
      commentsCacheKey(source, postId, sort),
      now,
      COMMENTS_TTL_MS,
    )
  )
    return null;
  return COMMENTS_CACHE.read(
    commentsCacheKey(source, postId, packed),
    now,
    COMMENTS_TTL_MS,
  )
    ? packed
    : null;
}

/**
 * Fetched comments followed by the local extras not already among them (each
 * id once; the server copy wins).
 */
export function mergeComments(
  base: readonly Comment[],
  extras: readonly Comment[],
): Comment[] {
  if (extras.length === 0) return base as Comment[];
  const seen = new Set<string>();
  for (const c of base) seen.add(c.id);
  const out = [...base];
  for (const c of extras) {
    if (seen.has(c.id)) continue;
    seen.add(c.id);
    out.push(c);
  }
  return out;
}

/** The `extras` that are replies in `items`, at any depth, or roots of `mine`. */
function extrasUnder(
  items: readonly Comment[],
  extras: readonly Comment[],
  mine: readonly Comment[],
): Comment[] {
  const ids = new Set(items.map((c) => c.id));
  const parentOf = new Map(extras.map((c) => [c.id, c.parentId]));
  return extras.filter((c) => {
    if (!c.parentId) return mine.some((m) => m.id === c.id);
    // Bounded: malformed federated data can name parents in a circle.
    let up: JanusId | undefined = c.parentId;
    for (let hops = 0; up && !ids.has(up) && hops < 200; hops++)
      up = parentOf.get(up);
    return !!up && ids.has(up);
  });
}

/** `items` with `changes` made; the same array when they all were already. */
function withChanges(items: Comment[], changes: CommentChanges): Comment[] {
  let changed = false;
  const next = items.map((c) => {
    const change = changes.get(c.id);
    if (
      !change ||
      (Object.keys(change) as (keyof Comment)[]).every(
        (k) => c[k] === change[k],
      )
    )
      return c;
    changed = true;
    return { ...c, ...change };
  });
  return changed ? next : items;
}

/** The whole tree flattened with nothing collapsed — for full-tree search. */
export function flattenAll(
  roots: ReturnType<typeof buildCommentTree>,
  loadedMore: Set<JanusId>,
): VisibleComment[] {
  return flattenVisible(roots, EMPTY, loadedMore);
}
