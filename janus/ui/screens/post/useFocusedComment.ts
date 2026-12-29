import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { NotFoundError } from "../../../core/errors";
import type { JanusId } from "../../../core/ids";
import { isOffline } from "../../../app/offline";
import { announce } from "../../a11y";
import { showToast } from "../../components/Toast";
import { toastInfo } from "./feedback";
import type { useThreadComments } from "./useThreadComments";

/** Lets the list lay out before scrolling to a comment that's there already. */
const SETTLE_MS = 400;

/**
 * Opening a thread at one comment: an inbox reply, a comment on a profile, a
 * watch hit. If the loaded thread has it, go there. If not, read it with what
 * it answers (useThreadComments' openConversation) and go to it there.
 *
 * A miss only counts once nothing newer is on its way. A thread opened before
 * paints its cached copy first, which predates the reply you were notified
 * about; and a cached copy that held the whole thread is simply read again.
 */
export function useFocusedComment({
  request,
  thread,
  reveal,
}: {
  /** A new object each time a comment is asked for, the same one included. */
  request: { id: string } | null;
  thread: Pick<
    ReturnType<typeof useThreadComments>,
    "comments" | "byId" | "allComments" | "conversation" | "openConversation"
  >;
  reveal: (id: string) => void;
}): {
  /** Still looking for it, with the thread already up. */
  finding: boolean;
} {
  const [done, setDone] = useState<object | null>(null);
  const waiting = request && done !== request ? request : null;
  const revealRef = useRef(reveal);
  revealRef.current = reveal;
  const requestRef = useRef(request);
  requestRef.current = request;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // For the comment being looked for: how many network loads there had been,
  // whether the thread was read again for it, and it was asked for itself.
  const search = useRef<{
    for: object;
    loads: number;
    reread: boolean;
    asked: boolean;
  } | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  const { openConversation } = thread;
  const find = useCallback(
    async (wanted: { id: string }) => {
      // The reader moved on: another comment asked for, or the screen gone.
      const current = () => alive.current && requestRef.current === wanted;
      setDone((was) => (was === wanted ? null : was)); // a retry
      try {
        const where = await openConversation(wanted.id as JanusId);
        if (!current()) return;
        // Alone, it's in a list of its own that has yet to be laid out.
        if (where === "joined") revealRef.current(wanted.id);
        else
          timer.current = setTimeout(
            () => revealRef.current(wanted.id),
            SETTLE_MS,
          );
      } catch (e) {
        if (!current()) return;
        if (e instanceof NotFoundError)
          toastInfo("That comment was deleted or removed");
        else
          showToast({
            message: isOffline()
              ? "That comment isn't in your saved copy. Connect to load it."
              : "Couldn't load that comment",
            icon: "alert-circle-outline",
            tone: "warning",
            action: { label: "Retry", onPress: () => void find(wanted) },
          });
      } finally {
        if (current()) setDone(wanted);
      }
    },
    [openConversation],
  );

  const { byId, allComments, conversation } = thread;
  const { data, loading, revalidating, stale, networkLoads, reload } =
    thread.comments;
  // Everything the server had when this copy was made: no row says otherwise.
  const whole = useMemo(
    () => !allComments.some((c) => c.loadMore || c.continuation),
    [allComments],
  );
  useEffect(() => {
    if (!waiting) return;
    if (search.current?.for !== waiting)
      search.current = {
        for: waiting,
        loads: networkLoads,
        reread: false,
        asked: false,
      };
    const s = search.current;
    if (s.asked || !data || loading) return;
    if (byId.has(waiting.id)) {
      setDone(waiting);
      timer.current = setTimeout(
        () => revealRef.current(waiting.id),
        SETTLE_MS,
      );
      return;
    }
    if (revalidating) return;
    if (networkLoads === s.loads && !isOffline()) {
      // Only an earlier copy so far. A stale one is about to be refetched.
      if (stale) return;
      if (whole && !conversation) {
        if (!s.reread) {
          s.reread = true;
          reload();
        }
        return;
      }
    }
    s.asked = true;
    void find(waiting);
  }, [
    waiting,
    data,
    loading,
    revalidating,
    stale,
    networkLoads,
    byId,
    whole,
    conversation,
    reload,
    find,
  ]);

  const finding = !!waiting && !!data && !byId.has(waiting.id);
  useEffect(() => {
    if (finding) announce("Finding that comment");
  }, [finding]);
  return { finding };
}
