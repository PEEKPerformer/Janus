import { useCallback, useRef, useState } from "react";
import { Alert } from "react-native";
import * as Clipboard from "expo-clipboard";
import type { SourceAdapter, RecoveredComment } from "../../../core/adapter";
import type { Comment, Post, RichText } from "../../../core/model";
import type { JanusId, SourceKind } from "../../../core/ids";
import { Vote } from "../../../core/vote";
import {
  isConnectivityError,
  NotAuthenticatedError,
} from "../../../core/errors";
import { isOffline } from "../../../app/offline";
import {
  dropQueuedVote,
  enqueueVote,
  queuedVoteFor,
} from "../../../app/outbox";
import { withQueuedVote } from "../../outboxPending";
import { showToast } from "../../components/Toast";
import { track } from "../../../app/analytics";
import { ensureArchiveConsent } from "../../archiveConsent";
import { commentShareUrl } from "../../links";
import { openReportFor } from "../../reportFlow";
import { markdownToCopyText } from "../../components/Markdown";
import { toastFailed, toastSignIn, toastSuccess } from "./feedback";
import { noteUsage, noteVote } from "../../../app/usageStats";
import { shareLink } from "../../present";
import { voteFailedMessage } from "../../writeErrors";

function setToggled<T>(prev: Set<T>, id: T, on: boolean): Set<T> {
  const next = new Set(prev);
  if (on) next.add(id);
  else next.delete(id);
  return next;
}

const asBody = (b: string | RichText): RichText =>
  typeof b === "string" ? { markdown: b, text: b } : b;

/**
 * How far a thread's page may run behind your own writes. Reddit's can show
 * the old vote for a while after taking the new one; believing it would
 * flash your vote away.
 */
const PAGE_LAG_MS = 60_000;

/**
 * Per-comment writes and their optimistic state: votes, saves, edits,
 * deletes, archive recovery, share / copy / report. Every write goes through
 * `adapter` — the post's OWNING adapter (W2).
 */
/** How a queued comment vote reads in Plane Mode's outbox. */
const commentVoteTitle = (postTitle: string) => `a comment in “${postTitle}”`;

export function useCommentActions({
  post,
  adapter,
  archived,
  archiveRecovery,
  enableArchiveRecovery,
  requestLogin,
}: {
  post: Post;
  adapter: SourceAdapter;
  /** Archived threads take no votes. */
  archived: boolean;
  /** Settings → archive recovery acknowledged (skips the consent prompt). */
  archiveRecovery: boolean;
  enableArchiveRecovery: () => void;
  requestLogin: (s: SourceKind) => void;
}) {
  const guest = adapter.account.isGuest;
  const me = guest ? null : adapter.account.username;

  // Per-comment optimistic vote state, keyed by comment id.
  const [votes, setVotes] = useState<
    Map<JanusId, { vote: Vote; score: number }>
  >(new Map());
  const votesRef = useRef(votes);
  votesRef.current = votes;
  // Votes on their way, per comment: the latest one's number, how many are
  // unanswered, and what the server last agreed to. Changing your mind sends
  // a second vote before the first is answered, and a refusal then puts back
  // what the server has, not whatever was on screen in between.
  const sending = useRef(
    new Map<
      JanusId,
      { latest: number; open: number; agreed: { vote: Vote; score: number } }
    >(),
  );
  // When you last voted on or saved each comment (see forgetOld).
  const touched = useRef(new Map<JanusId, number>());
  const vote = useCallback(
    (comment: Comment, next: Vote) => {
      if (guest) {
        toastSignIn("Sign in to vote", post.source, requestLogin);
        return;
      }
      if (archived) {
        toastFailed("Archived — voting is closed");
        return;
      }
      const cur = effectiveVote(comment, votesRef.current);
      const optimistic = { vote: next, score: cur.score + (next - cur.vote) };
      touched.current.set(comment.id, Date.now());
      setVotes((prev) => new Map(prev).set(comment.id, optimistic));
      if (next !== 0 && next !== cur.vote) {
        noteVote(next);
        track("vote", { source: comment.source, target: "comment", dir: next });
      }
      const out = sending.current.get(comment.id) ?? {
        latest: 0,
        open: 0,
        agreed: cur,
      };
      const mine = ++out.latest;
      // Offline: keep the optimistic state, queue the vote for landing.
      if (isOffline()) {
        enqueueVote(comment.id, next, Date.now(), commentVoteTitle(post.title));
        return;
      }
      sending.current.set(comment.id, out);
      out.open++;
      const answered = () => {
        if (--out.open === 0) sending.current.delete(comment.id);
        return mine === out.latest;
      };
      adapter.vote(comment.id, next).then(
        () => {
          out.agreed = optimistic;
          // Sent live: a vote queued earlier must not replay over this one.
          if (answered()) dropQueuedVote(comment.id);
        },
        (e) => {
          // The newer vote speaks for this one.
          if (!answered()) return;
          if (isConnectivityError(e)) {
            // keep optimistic, send on reconnect
            enqueueVote(
              comment.id,
              next,
              Date.now(),
              commentVoteTitle(post.title),
            );
            return;
          }
          setVotes((prev) => new Map(prev).set(comment.id, out.agreed));
          if (e instanceof NotAuthenticatedError)
            toastSignIn("Sign in to vote", post.source, requestLogin);
          else toastFailed(voteFailedMessage(e));
        },
      );
    },
    [guest, archived, adapter, post.source, post.title, requestLogin],
  );
  /** Swipe semantics: the same direction again clears the vote. */
  const toggleVote = useCallback(
    (comment: Comment, target: Vote) => {
      const cur = effectiveVote(comment, votesRef.current).vote;
      vote(comment, cur === target ? Vote.None : target);
    },
    [vote],
  );

  const [saved, setSaved] = useState<Map<JanusId, boolean>>(new Map());
  const savedRef = useRef(saved);
  savedRef.current = saved;
  const isSaved = useCallback(
    (c: Comment) => savedRef.current.get(c.id) ?? c.saved,
    [],
  );
  const toggleSave = useCallback(
    (comment: Comment) => {
      if (guest) {
        toastSignIn("Sign in to save", post.source, requestLogin);
        return;
      }
      if (isOffline()) {
        // Saves aren't queued.
        showToast({
          message: "You're offline. Save this comment when you're back online.",
          icon: "cloud-offline-outline",
          tone: "warning",
        });
        return;
      }
      const next = !(savedRef.current.get(comment.id) ?? comment.saved);
      touched.current.set(comment.id, Date.now());
      setSaved((prev) => new Map(prev).set(comment.id, next));
      if (next) noteUsage("saves");
      adapter
        .save(comment.id, next)
        .then(() => toastSuccess(next ? "Saved" : "Unsaved"))
        .catch(() => {
          setSaved((prev) => new Map(prev).set(comment.id, !next));
          toastFailed("Couldn't save — try again");
        });
    },
    [guest, adapter, post.source, requestLogin],
  );

  // Local edits/deletes of the user's own comments (optimistic overrides).
  // An edited body keeps both forms: `text` is drawn, `markdown` is what the
  // next edit starts from.
  const [editedBodies, setEditedBodies] = useState<Map<JanusId, RichText>>(
    new Map(),
  );
  const setEditedBody = useCallback((id: JanusId, body: RichText) => {
    setEditedBodies((prev) => new Map(prev).set(id, body));
  }, []);
  const [deletedIds, setDeletedIds] = useState<Set<JanusId>>(new Set());
  const deleteComment = useCallback(
    (comment: Comment) => {
      Alert.alert("Delete comment", "This can't be undone.", [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: async () => {
            setDeletedIds((prev) => setToggled(prev, comment.id, true));
            try {
              await adapter.deleteContent(comment.id);
            } catch {
              setDeletedIds((prev) => setToggled(prev, comment.id, false));
              toastFailed("Couldn't delete — try again");
            }
          },
        },
      ]);
    },
    [adapter],
  );

  // Recover one [removed]/[deleted] comment from a public archive, on tap
  // (Reddit-only). The tap is the consent; the first one discloses the
  // third-party lookup. Nothing reaches the archive before the user asks.
  const [recovered, setRecovered] = useState<Map<JanusId, RecoveredComment>>(
    new Map(),
  );
  const recoveredRef = useRef(recovered);
  recoveredRef.current = recovered;
  const canRecover = typeof adapter.recoverRemovedComments === "function";
  const recover = useCallback(
    (comment: Comment) => {
      if (typeof adapter.recoverRemovedComments !== "function") return;
      if (recoveredRef.current.has(comment.id)) return;
      ensureArchiveConsent(archiveRecovery, enableArchiveRecovery, () => {
        void adapter.recoverRemovedComments!(post.id, [comment])
          .then((map) => {
            if (map.size === 0) {
              toastFailed("Not in the archive");
              return;
            }
            setRecovered((prev) => {
              const next = new Map(prev);
              for (const [id, rc] of map) next.set(id, rc);
              return next;
            });
          })
          .catch(() => toastFailed("Couldn't reach the archive — try again"));
      });
    },
    [adapter, post.id, archiveRecovery, enableArchiveRecovery],
  );

  const editedBodiesRef = useRef(editedBodies);
  editedBodiesRef.current = editedBodies;
  const bodyOf = useCallback(
    (c: Comment) =>
      recoveredRef.current.get(c.id)?.text ??
      editedBodiesRef.current.get(c.id)?.text ??
      c.body.text ??
      "",
    [],
  );
  const share = useCallback((c: Comment) => {
    const url = commentShareUrl(c);
    void shareLink({ url, message: url });
  }, []);
  const copy = useCallback(
    (c: Comment) => {
      void Clipboard.setStringAsync(markdownToCopyText(bodyOf(c))).then(() =>
        toastSuccess("Copied"),
      );
    },
    [bodyOf],
  );

  /**
   * A fresh page came in. The comments in it have your votes and saves by
   * now, and the scores as they are, so stop showing the ones from when you
   * voted. The newest stay (see PAGE_LAG_MS), as do votes still on their way
   * or queued, and anything on a comment the page doesn't have, or a save it
   * had no way to show. Returns what the page says of the ones let go, for
   * the thread's other copies of them.
   */
  const forgetOld = useCallback((page: readonly Comment[]) => {
    const settled = new Map<JanusId, Partial<Comment>>();
    for (const c of page) {
      if (!votesRef.current.has(c.id) && !savedRef.current.has(c.id)) continue;
      const recent =
        Date.now() - (touched.current.get(c.id) ?? 0) <= PAGE_LAG_MS;
      if (recent || sending.current.has(c.id) || queuedVoteFor(c.id) !== null)
        continue;
      settled.set(c.id, {
        userVote: c.userVote,
        score: c.score,
        ...(!(c.ext?.source === "reddit" && c.ext.savedUnknown) && {
          saved: c.saved,
        }),
      });
    }
    if (settled.size) {
      const without =
        (key: "userVote" | "saved") =>
        <T>(prev: Map<JanusId, T>) =>
          new Map(
            [...prev].filter(([id]) => settled.get(id)?.[key] === undefined),
          );
      setVotes(without("userVote"));
      setSaved(without("saved"));
    }
    return settled;
  }, []);

  /** What you changed here, for the copy of the thread that's kept. */
  const changes = (): Map<JanusId, Partial<Comment>> => {
    const out = new Map<JanusId, Partial<Comment>>();
    const add = (id: JanusId, change: Partial<Comment>) =>
      out.set(id, { ...out.get(id), ...change });
    for (const [id, v] of votes) add(id, { userVote: v.vote, score: v.score });
    for (const [id, on] of saved) add(id, { saved: on });
    for (const [id, edited] of editedBodies) add(id, { body: asBody(edited) });
    for (const id of deletedIds) add(id, { body: asBody("[deleted]") });
    return out;
  };

  const canReport = !guest && !!adapter.reportContent;
  // W17: the report sheet (community rules + reasons) through the OWNING
  // adapter; it shows its own success toast.
  const report = useCallback(
    (c: Comment) =>
      openReportFor({
        kind: "comment",
        target: c.id,
        adapter,
        community: post.community,
      }),
    [adapter, post.community],
  );

  return {
    me,
    guest,
    votes,
    vote,
    toggleVote,
    saved,
    isSaved,
    toggleSave,
    editedBodies,
    setEditedBody,
    deletedIds,
    deleteComment,
    recovered,
    canRecover,
    recover,
    bodyOf,
    share,
    copy,
    canReport,
    report,
    forgetOld,
    changes,
  };
}

/**
 * What a comment's vote control shows: the local optimistic state, else a
 * vote still queued in the outbox (a thread reopened offline), else the
 * server copy.
 */
export function effectiveVote(
  comment: Comment,
  local: Map<JanusId, { vote: Vote; score: number }>,
): { vote: Vote; score: number } {
  const server = { vote: comment.userVote, score: comment.score };
  return (
    withQueuedVote(server, local.get(comment.id), queuedVoteFor(comment.id)) ??
    server
  );
}
