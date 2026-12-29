import { useCallback, useRef, useState } from "react";
import { Alert, Share } from "react-native";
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
import { track } from "../../../app/analytics";
import { ensureArchiveConsent } from "../../archiveConsent";
import { commentShareUrl } from "../../links";
import { openReportFor } from "../../reportFlow";
import { markdownToPlainText } from "../../components/Markdown";
import { toastFailed, toastSignIn, toastSuccess } from "./feedback";
import { noteUsage, noteVote } from "../../../app/usageStats";

function setToggled<T>(prev: Set<T>, id: T, on: boolean): Set<T> {
  const next = new Set(prev);
  if (on) next.add(id);
  else next.delete(id);
  return next;
}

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
      setVotes((prev) => new Map(prev).set(comment.id, optimistic));
      if (next !== 0 && next !== cur.vote) {
        noteVote(next);
        track("vote", { source: comment.source, target: "comment", dir: next });
      }
      // Offline: keep the optimistic state, queue the vote for landing.
      if (isOffline()) {
        enqueueVote(comment.id, next, Date.now(), commentVoteTitle(post.title));
        return;
      }
      adapter.vote(comment.id, next).then(
        // Sent live: a vote queued earlier must not replay over this one.
        () => dropQueuedVote(comment.id),
        (e) => {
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
          setVotes((prev) => new Map(prev).set(comment.id, cur));
          if (e instanceof NotAuthenticatedError)
            toastSignIn("Sign in to vote", post.source, requestLogin);
          else toastFailed("Couldn't vote — try again");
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
      const next = !(savedRef.current.get(comment.id) ?? comment.saved);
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
          .catch(() => {
            /* archive offline / no coverage — leave the body as-is */
          });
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
    void Share.share({ url, message: url }).catch(() => {});
  }, []);
  const copy = useCallback(
    (c: Comment) => {
      void Clipboard.setStringAsync(markdownToPlainText(bodyOf(c))).then(() =>
        toastSuccess("Copied"),
      );
    },
    [bodyOf],
  );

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
