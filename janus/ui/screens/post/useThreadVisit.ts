import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Comment, Post } from "../../../core/model";
import type { VisibleComment } from "../../../core/comment-tree";
import {
  initThreadVisits,
  recordVisit,
  updateVisitScroll,
} from "../../../app/threadVisits";
import { isNewComment } from "../../threadSearch";

/**
 * New-since-last-visit + resume-where-you-left-off. Records this open, learns
 * when we were last here (comments newer than that are NEW — on Reddit and
 * Lemmy alike, visits key on JanusIds), persists the scroll offset on settle,
 * and restores it once comments render.
 */
export function useThreadVisit({
  post,
  excludeNsfw,
  me,
  liveNewIds,
  visible,
  scrollToOffset,
  scrollYRef,
}: {
  post: Post;
  /** Settings → keep NSFW threads out of History / new-comment tracking. */
  excludeNsfw: boolean;
  me: string | null;
  liveNewIds: Set<string>;
  visible: VisibleComment[];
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
      if (prev?.scrollOffset && prev.scrollOffset > 400) {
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
  const newIndices = useMemo(
    () =>
      visible.flatMap((v, i) =>
        !v.loadMore && commentIsNew(v.comment) ? [i] : [],
      ),
    [visible, commentIsNew],
  );

  return { prevVisit, commentIsNew, newIndices, persistScroll };
}
