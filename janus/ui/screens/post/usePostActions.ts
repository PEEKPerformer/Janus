import { useCallback, useEffect, useRef, useState } from "react";
import { Alert } from "react-native";
import * as Clipboard from "expo-clipboard";
import type { SourceAdapter } from "../../../core/adapter";
import type { Post } from "../../../core/model";
import type { SourceKind } from "../../../core/ids";
import { Vote } from "../../../core/vote";
import { NotAuthenticatedError } from "../../../core/errors";
import { isOffline } from "../../../app/offline";
import { castPostVote, setPostSaved } from "../../../app/viewerPosts";
import { useQueuedVote } from "../../outboxPending";
import { toastSaveNeedsNetwork, useViewerPost } from "../../postState";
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
import { shareLink } from "../../present";
import { voteFailedMessage } from "../../writeErrors";

/**
 * Post-level actions: vote and save (shared with every list through
 * app/viewerPosts), Read Later, share / copy /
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
  // Yours, wherever you made them; one queued offline shows as cast.
  const { userVote: vote, score, saved } = useViewerPost(post);
  const votePending = useQueuedVote(post.id) !== null;
  const [postBody, setPostBody] = useState<string | undefined>(post.body.text);
  const savingRef = useRef(false);
  const guest = adapter.account.isGuest;

  const onVote = useCallback(
    async (next: Vote) => {
      // Known-anonymous: skip the optimistic flip-and-revert glitch entirely.
      if (guest) {
        toastSignIn("Sign in to vote", post.source, requestLogin);
        return;
      }
      if (archived) {
        toastFailed("Archived — voting is closed");
        return;
      }
      const wasOffline = isOffline();
      const outcome = await castPostVote(adapter, post, next);
      if (outcome.status === "queued")
        toastQueued(
          wasOffline
            ? "Queued — sends when you're online"
            : "Queued — sends when you're back",
        );
      else if (outcome.status === "failed") {
        if (outcome.error instanceof NotAuthenticatedError)
          toastSignIn("Sign in to vote", post.source, requestLogin);
        else toastFailed(voteFailedMessage(outcome.error));
      }
    },
    [guest, archived, post, adapter, requestLogin],
  );

  const onToggleSave = useCallback(async () => {
    if (savingRef.current) return;
    if (guest) {
      toastSignIn("Sign in to save", post.source, requestLogin);
      return;
    }
    savingRef.current = true;
    const next = !saved;
    const outcome = await setPostSaved(adapter, post, next);
    savingRef.current = false;
    if (outcome.status === "sent")
      toastSuccess(next ? "Saved" : "Removed from saved");
    else if (outcome.status === "offline") toastSaveNeedsNetwork();
    else if (outcome.status === "failed") {
      if (outcome.error instanceof NotAuthenticatedError)
        toastSignIn("Sign in to save", post.source, requestLogin);
      else toastFailed("Couldn't save — try again");
    }
  }, [guest, saved, adapter, post, requestLogin]);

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
    await shareLink({ url, message: `${post.title}\n${url}` });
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
