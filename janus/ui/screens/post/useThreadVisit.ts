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
  const resumeOffsetRef = useRef<number | null>(null);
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
        resumeOffsetRef.current = prev.scrollOffset;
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
  const scrollRef = useRef(scrollToOffset);
  scrollRef.current = scrollToOffset;
  useEffect(() => {
    if (restoredRef.current || resumeOffsetRef.current == null) return;
    if (visible.length === 0) return;
    restoredRef.current = true;
    const offset = resumeOffsetRef.current;
    const id = setTimeout(() => scrollRef.current(offset), 120);
    return () => clearTimeout(id);
  }, [visible.length]);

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
