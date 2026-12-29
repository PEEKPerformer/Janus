import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Comment, Post } from "../../../core/model";
import type { JanusId } from "../../../core/ids";
import type { CommentNode } from "../../../core/comment-tree";
import { ancestorIds, findThreadMatchIds } from "../../threadSearch";
import {
  initSavedSearches,
  isWatched,
  toggleSearch,
} from "../../../app/savedSearches";
import {
  seriesKeyForTitle,
  seriesLabelForTitle,
} from "../../../app/threadSeries";
import { hasSeenHint, markHintSeen } from "../../../app/hints";
import { playHaptic } from "../../haptics";
import { showToast } from "../../components/Toast";
import { flattenAll } from "./useThreadComments";
import { firstPositionAtOrAfter } from "./threadNav";

/** Typing settles for this long before the list jumps to the first hit. */
export const SEARCH_DEBOUNCE_MS = 250;

const NO_ROWS: ReturnType<typeof flattenAll> = [];
const NO_IDS: string[] = [];

/**
 * Find-in-thread (T19) + the comment-watch bell.
 *
 *  - Searches the WHOLE tree — comments inside collapsed subtrees (including
 *    auto-collapsed AutoModerator) match too; jumping to one expands its
 *    collapsed ancestors first, then scrolls.
 *  - Debounced: 250 ms after typing stops it jumps to the first match at or
 *    after what you're reading (no need to press return).
 *  - Exposes the current match separately so the row can show it apart from
 *    the other hits, and a "3 of 12" / "No matches" status.
 */
export function useThreadSearch({
  post,
  roots,
  loadedMore,
  byId,
  indexById,
  collapsed,
  repliesHidden,
  expand,
  scrollTo,
  currentIndex,
}: {
  post: Post;
  roots: CommentNode[];
  loadedMore: Set<JanusId>;
  byId: ReadonlyMap<string, Comment>;
  indexById: ReadonlyMap<string, number>;
  collapsed: Set<JanusId>;
  /** Shown themselves, with their replies folded. */
  repliesHidden?: ReadonlySet<JanusId>;
  expand: (ids: string[]) => void;
  scrollTo: (index: number, viewPosition?: number) => void;
  currentIndex: () => number;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQueryRaw] = useState("");
  const [debounced, setDebounced] = useState("");
  useEffect(() => {
    const id = setTimeout(() => setDebounced(query), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(id);
  }, [query]);
  const active = debounced.trim().length >= 2;

  // Full-tree rows, only built while a search is active.
  const allRows = useMemo(
    () => (active ? flattenAll(roots, loadedMore) : NO_ROWS),
    [active, roots, loadedMore],
  );
  const matches = useMemo(
    () => (active ? findThreadMatchIds(allRows, debounced) : NO_IDS),
    [active, allRows, debounced],
  );
  const matchSet = useMemo(() => new Set(matches), [matches]);
  const [cursor, setCursor] = useState(0);
  const currentMatchId = matches.length ? (matches[cursor] ?? null) : null;

  // Jump once the target row exists (after ancestors expand).
  const pendingRef = useRef<string | null>(null);
  const goTo = useCallback(
    (id: string) => {
      // The hit itself may be folded too (its body is what matched).
      const hidden = [id, ...ancestorIds(id, byId)].filter(
        (a) =>
          collapsed.has(a as JanusId) ||
          (a !== id && repliesHidden?.has(a as JanusId)),
      );
      if (hidden.length) {
        pendingRef.current = id;
        expand(hidden);
        return;
      }
      const idx = indexById.get(id);
      if (idx != null) scrollTo(idx, 0.2);
    },
    [byId, collapsed, repliesHidden, expand, indexById, scrollTo],
  );
  useEffect(() => {
    const id = pendingRef.current;
    if (!id) return;
    const idx = indexById.get(id);
    if (idx == null) return;
    pendingRef.current = null;
    scrollTo(idx, 0.2);
  }, [indexById, scrollTo]);

  // A settled query lands on the first hit at/after the viewport.
  const indexByIdRef = useRef(indexById);
  indexByIdRef.current = indexById;
  const byIdRef = useRef(byId);
  byIdRef.current = byId;
  // The hit the cursor pointed at as of the last commit (synced by an effect
  // declared AFTER the landing effect, so that effect sees the previous one).
  const currentMatchRef = useRef<string | null>(null);
  // The query we last landed for. A new `matches` array for the SAME query
  // (live tick, load-more, a posted reply rebuild `roots`) must not yank the
  // scroll back — it only re-finds the current hit's position.
  const landedForRef = useRef<string | null>(null);
  useEffect(() => {
    if (!active || matches.length === 0) {
      if (!active) landedForRef.current = null;
      setCursor(0);
      return;
    }
    if (landedForRef.current === debounced) {
      const keep = currentMatchRef.current
        ? matches.indexOf(currentMatchRef.current)
        : -1;
      const next = keep >= 0 ? keep : Math.min(cursor, matches.length - 1);
      if (next !== cursor) setCursor(next);
      return;
    }
    landedForRef.current = debounced;
    // A hit inside a collapsed subtree has no row yet: rank it at its
    // nearest on-screen ancestor, which keeps the thread order.
    const order = matches.map((id) => {
      const own = indexByIdRef.current.get(id);
      if (own != null) return own;
      for (const a of ancestorIds(id, byIdRef.current)) {
        const at = indexByIdRef.current.get(a);
        if (at != null) return at;
      }
      return 0;
    });
    const pos = firstPositionAtOrAfter(order, Math.max(0, currentIndex()));
    setCursor(pos);
    goTo(matches[pos]);
    // Only when the settled query (or its result set) changes.
  }, [matches]);
  useEffect(() => {
    currentMatchRef.current = currentMatchId;
  });

  const gotoMatch = useCallback(
    (dir: 1 | -1) => {
      if (matches.length === 0) return;
      const next = (cursor + dir + matches.length) % matches.length;
      setCursor(next);
      playHaptic("selection");
      goTo(matches[next]);
    },
    [matches, cursor, goTo],
  );

  const setQuery = useCallback((q: string) => setQueryRaw(q), []);
  const close = useCallback(() => {
    setOpen(false);
    setQueryRaw("");
    setDebounced("");
  }, []);
  const toggleOpen = useCallback(() => {
    if (open) close();
    else setOpen(true);
  }, [open, close]);

  const status =
    query.trim().length < 2
      ? ""
      : !active || debounced !== query
        ? ""
        : matches.length === 0
          ? "No matches"
          : `${cursor + 1} of ${matches.length}`;

  // Comment watch: turn the current find-in-thread term into a saved watch on
  // this thread's series (follows r/churning's daily as it rotates).
  const [watchVersion, setWatchVersion] = useState(0);
  useEffect(() => {
    void initSavedSearches().then(() => setWatchVersion((v) => v + 1));
  }, []);
  const seriesKey = seriesKeyForTitle(post.title);
  const watched =
    query.trim().length >= 2 &&
    (void watchVersion,
    isWatched(query, post.source, post.community.id, "comments", seriesKey));
  // One-time teach: the bell is how a find-in-thread term becomes a watch.
  const [bellHintSeen, setBellHintSeen] = useState(() =>
    hasSeenHint("watch.bell"),
  );
  const toggleWatch = useCallback(() => {
    markHintSeen("watch.bell");
    setBellHintSeen(true);
    const now = toggleSearch({
      kind: "comments",
      query: query.trim(),
      source: post.source,
      communityId: post.community.id,
      communityHandle: post.community.handle,
      seriesKey,
      seriesLabel: seriesLabelForTitle(post.title),
      postId: post.id,
    });
    setWatchVersion((v) => v + 1);
    showToast({
      message: now
        ? `Watching "${query.trim()}" in this thread`
        : "Stopped watching",
      icon: now ? "notifications" : "notifications-off-outline",
      tone: now ? "success" : "default",
    });
  }, [query, post, seriesKey]);

  return {
    open,
    toggleOpen,
    close,
    query,
    setQuery,
    matches,
    matchSet,
    currentMatchId,
    gotoMatch,
    status,
    watched,
    toggleWatch,
    showBellHint: open && query.trim().length >= 2 && !watched && !bellHintSeen,
  };
}
