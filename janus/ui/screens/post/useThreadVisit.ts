import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Comment, Post } from "../../../core/model";
import type { CommentNode, VisibleComment } from "../../../core/comment-tree";
import type { JanusId } from "../../../core/ids";
import {
  initThreadVisits,
  recordVisit,
  updateVisitScroll,
} from "../../../app/threadVisits";
import { isNewComment } from "../../threadSearch";
import { countUnder } from "./threadFolds";

const NO_ROOTS: CommentNode[] = [];
const NONE: ReadonlySet<JanusId> = new Set();

/**
 * New-since-last-visit + resume-where-you-left-off. Records this open, learns
 * when we were last here (comments newer than that are NEW — on Reddit and
 * Lemmy alike, visits key on JanusIds), persists the scroll offset on settle,
 * and restores it once comments render (`resume`: unless the thread opens with
 * branches folded that weren't, when that offset is some other place).
 */
export function useThreadVisit({
  post,
  excludeNsfw,
  me,
  liveNewIds,
  visible,
  roots = NO_ROOTS,
  repliesHidden = NONE,
  resume = true,
  scrollToOffset,
  scrollYRef,
}: {
  post: Post;
  /** Settings → keep NSFW threads out of History / new-comment tracking. */
  excludeNsfw: boolean;
  me: string | null;
  liveNewIds: Set<string>;
  visible: VisibleComment[];
  roots?: readonly CommentNode[];
  /** The roots shown with their replies still folded. */
  repliesHidden?: ReadonlySet<JanusId>;
  resume?: boolean;
  scrollToOffset: (offset: number) => void;
  scrollYRef: { current: number };
}) {
  const [prevVisit, setPrevVisit] = useState<number | null>(null);
  // State, not a ref: cached comments render BEFORE initThreadVisits()
  // resolves, so the restore effect must re-run when the offset arrives.
  const [resumeOffset, setResumeOffset] = useState<number | null>(null);
  useEffect(() => {
    let alive = true;
    void initThreadVisits().then(() => {
      if (!alive) return;
      if (excludeNsfw && post.isNSFW) {
        setPrevVisit(null);
        return;
      }
      const prev = recordVisit(post);
      setPrevVisit(prev ? prev.lastVisit : null);
      // Resume where you left off (meaningful scroll depth only).
      if (resume && prev?.scrollOffset && prev.scrollOffset > 400) {
        setResumeOffset(prev.scrollOffset);
      }
    });
    return () => {
      alive = false;
    };
  }, [post.id]);

  const persistScroll = useCallback(() => {
    updateVisitScroll(post.id, scrollYRef.current);
  }, [post.id, scrollYRef]);

  // Once comments have rendered, jump back to the remembered scroll position.
  const restoredRef = useRef(false);
  const restoreTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollRef = useRef(scrollToOffset);
  scrollRef.current = scrollToOffset;
  useEffect(() => {
    if (restoredRef.current || resumeOffset == null) return;
    if (visible.length === 0) return;
    restoredRef.current = true;
    // Cleared only on unmount — a row-count change inside the 120 ms (fresh
    // data replacing the cached copy) must not cancel the one restore.
    restoreTimer.current = setTimeout(
      () => scrollRef.current(resumeOffset),
      120,
    );
  }, [visible.length, resumeOffset]);
  useEffect(
    () => () => {
      if (restoreTimer.current) clearTimeout(restoreTimer.current);
    },
    [],
  );

  // A comment is NEW if it postdates your last visit OR arrived via live mode.
  const commentIsNew = useCallback(
    (c: Comment) =>
      isNewComment(c, prevVisit, me) || liveNewIds.has(c.id as string),
    [prevVisit, me, liveNewIds],
  );
  // Replies that are folded because threads start that way: you haven't seen
  // them, so the comment they're under says how many are new.
  const newUnder = useMemo(
    () => countUnder(roots, repliesHidden, commentIsNew),
    [roots, repliesHidden, commentIsNew],
  );
  const { newIndices, newCount } = useMemo(() => {
    const newIndices: number[] = [];
    let newCount = 0;
    visible.forEach((v, i) => {
      if (v.loadMore) return;
      const n =
        (commentIsNew(v.comment) ? 1 : 0) + (newUnder.get(v.comment.id) ?? 0);
      if (n) newIndices.push(i);
      newCount += n;
    });
    return { newIndices, newCount };
  }, [visible, commentIsNew, newUnder]);

  return {
    prevVisit,
    commentIsNew,
    newUnder,
    newIndices,
    newCount,
    persistScroll,
  };
}
