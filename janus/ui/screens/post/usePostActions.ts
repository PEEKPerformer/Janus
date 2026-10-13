import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Share } from "react-native";
import * as Clipboard from "expo-clipboard";
import type { SourceAdapter } from "../../../core/adapter";
import type { Post } from "../../../core/model";
import type { SourceKind } from "../../../core/ids";
import { Vote } from "../../../core/vote";
import {
  NotAuthenticatedError,
  isConnectivityError,
} from "../../../core/errors";
import { isOffline } from "../../../app/offline";
import {
  dropQueuedVote,
  enqueueVote,
  queuedVoteFor,
} from "../../../app/outbox";
import { useQueuedVote, withQueuedVote } from "../../outboxPending";
import { noteUsage, noteVote } from "../../../app/usageStats";
import { track } from "../../../app/analytics";
import {
  initReadLater,
  isReadLater,
  toggleReadLater,
} from "../../../app/readLater";
import { openExternal, postShareUrl } from "../../links";
import { openReportFor } from "../../reportFlow";
import { playHaptic } from "../../haptics";
import {
  toastFailed,
  toastQueued,
  toastSignIn,
  toastSuccess,
} from "./feedback";

/**
 * Post-level actions: optimistic vote and save, Read Later, share / copy /
 * open-in-browser, report, delete. Every write goes through `adapter` — the
 * adapter that OWNS the post (W2), never the focused account.
 */
export function usePostActions({
  post,
  adapter,
  archived,
  embedded,
  requestLogin,
  onDeleted,
}: {
  post: Post;
  adapter: SourceAdapter;
  /** Archived threads take no votes. */
  archived: boolean;
  /** In the split-view pane: deleting doesn't pop the navigator (T13). */
  embedded: boolean;
  requestLogin: (s: SourceKind) => void;
  /** Called after a successful delete when not embedded (navigation pop). */
  onDeleted: () => void;
}) {
  // A vote queued offline (reopened thread) shows as cast, marked pending.
  const [initialVote] = useState(
    () =>
      withQueuedVote(
        { vote: post.userVote, score: post.score },
        undefined,
        queuedVoteFor(post.id),
      ) ?? { vote: post.userVote, score: post.score },
  );
  const [vote, setVote] = useState<Vote>(initialVote.vote);
  const [score, setScore] = useState<number>(initialVote.score);
  const votePending = useQueuedVote(post.id) !== null;
  const [saved, setSaved] = useState<boolean>(post.saved);
  const [postBody, setPostBody] = useState<string | undefined>(post.body.text);
  const votingRef = useRef(false);
  const savingRef = useRef(false);
  const guest = adapter.account.isGuest;

  const onVote = useCallback(
    async (next: Vote) => {
      if (votingRef.current) return;
      // Known-anonymous: skip the optimistic flip-and-revert glitch entirely.
      if (guest) {
        toastSignIn("Sign in to vote", post.source, requestLogin);
        return;
      }
      if (archived) {
        toastFailed("Archived — voting is closed");
        return;
      }
      votingRef.current = true;
      const prevVote = vote;
      const prevScore = score;
      setVote(next);
      setScore(prevScore + (next - prevVote));
      if (next !== 0 && next !== prevVote) {
        noteVote(next);
        track("vote", { source: post.source, target: "post", dir: next });
      }
      // Offline: keep the optimistic state, queue the vote for landing.
      if (isOffline()) {
        enqueueVote(post.id, next, Date.now(), post.title);
        toastQueued("Queued — sends when you're online");
        votingRef.current = false;
        return;
      }
      try {
        await adapter.vote(post.id, next);
        // Sent live: a vote queued earlier must not replay over this one.
        dropQueuedVote(post.id);
      } catch (e) {
        // Transient connectivity (garage, tunnel): keep the optimistic state
        // and queue it — the outbox sends on reconnect.
        if (isConnectivityError(e)) {
          enqueueVote(post.id, next, Date.now(), post.title);
          toastQueued("Queued — sends when you're back");
        } else {
          setVote(prevVote);
          setScore(prevScore);
          if (e instanceof NotAuthenticatedError)
            toastSignIn("Sign in to vote", post.source, requestLogin);
          else toastFailed("Couldn't vote — try again");
        }
      } finally {
        votingRef.current = false;
      }
    },
    [guest, archived, vote, score, post.id, post.source, adapter, requestLogin],
  );

  const onToggleSave = useCallback(async () => {
    if (savingRef.current) return;
    if (guest) {
      toastSignIn("Sign in to save", post.source, requestLogin);
      return;
    }
    savingRef.current = true;
    const next = !saved;
    setSaved(next);
    if (next) noteUsage("saves");
    try {
      await adapter.save(post.id, next);
      toastSuccess(next ? "Saved" : "Removed from saved");
    } catch (e) {
      setSaved(!next);
      if (e instanceof NotAuthenticatedError)
        toastSignIn("Sign in to save", post.source, requestLogin);
      else toastFailed("Couldn't save — try again");
    } finally {
      savingRef.current = false;
    }
  }, [guest, saved, adapter, post.id, post.source, requestLogin]);

  // Read Later — local, account-free queue (works signed-out, both networks).
  const [queued, setQueued] = useState(false);
  useEffect(() => {
    let alive = true;
    void initReadLater().then(() => {
      if (alive) setQueued(isReadLater(post.id));
    });
    return () => {
      alive = false;
    };
  }, [post.id]);
  const onToggleReadLater = useCallback(() => {
    const next = toggleReadLater(post);
    setQueued(next);
    toastSuccess(next ? "Added to Read Later" : "Removed from Read Later");
  }, [post]);

  const share = useCallback(async () => {
    const url = postShareUrl(post);
    try {
      await Share.share({ url, message: `${post.title}\n${url}` });
    } catch {
      /* user dismissed the share sheet */
    }
  }, [post]);
  const copyLink = useCallback(() => {
    void Clipboard.setStringAsync(postShareUrl(post)).then(() =>
      toastSuccess("Link copied"),
    );
  }, [post]);
  const openInBrowser = useCallback(() => {
    void openExternal(postShareUrl(post), { linkHandling: "browser" });
  }, [post]);

  // Reporting — available to signed-in users on content they don't own.
  const canReport = !guest && !!adapter.reportContent;
  // W17: the report sheet (community rules + reasons) through the OWNING
  // adapter; it shows its own success toast.
  const report = useCallback(
    () =>
      openReportFor({
        kind: "post",
        target: post.id,
        adapter,
        community: post.community,
      }),
    [adapter, post.id, post.community],
  );

  const deletePost = useCallback(() => {
    Alert.alert("Delete post", "This can't be undone.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: async () => {
          try {
            await adapter.deleteContent(post.id);
            playHaptic("success");
            toastSuccess("Post deleted");
            if (!embedded) onDeleted();
          } catch {
            toastFailed("Couldn't delete — try again");
          }
        },
      },
    ]);
  }, [adapter, post.id, embedded, onDeleted]);

  return {
    vote,
    score,
    /** The vote is queued offline, not yet sent. */
    votePending,
    saved,
    postBody,
    setPostBody,
    queued,
    onVote,
    onToggleSave,
    onToggleReadLater,
    share,
    copyLink,
    openInBrowser,
    canReport,
    report,
    deletePost,
  };
}
