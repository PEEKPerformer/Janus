import { useCallback, useState } from "react";
import type { SourceAdapter } from "../../../core/adapter";
import type { Comment, Post, RichText } from "../../../core/model";
import type { JanusId, SourceKind } from "../../../core/ids";
import { isConnectivityError, NetworkError } from "../../../core/errors";
import { isOffline } from "../../../app/offline";
import { enqueueComment, sendMayHaveLanded } from "../../../app/outbox";
import { bumpUsage } from "../../../app/usageStats";
import { track, trackError } from "../../../app/analytics";
import { draftKeys } from "../../../app/drafts";
import { playHaptic } from "../../haptics";
import { writeErrorInfo, type WriteErrorInfo } from "../../writeErrors";
import {
  toastFailed,
  toastQueued,
  toastSignIn,
  toastSuccess,
} from "./feedback";

/** A server error after the request went out: the write may have landed. */
function serverFailedAfterSend(e: unknown): boolean {
  return e instanceof NetworkError && (e.status ?? 0) >= 500;
}
export interface ComposerState {
  mode: "reply" | "edit";
  targetId: JanusId;
  /** The comment being replied to (undefined = top-level / post edit). */
  parent?: Comment;
  label: string;
  initial: string;
  /** Editing a comment: its body as it is now. */
  before?: RichText;
  /** W1: the draft slot — `reply:<target>` / `edit:<target>`. */
  draftKey: string;
}

/**
 * The PostScreen side of the comment composer: who you're replying to or
 * editing, submit (online, offline-queued, or connectivity-queued), and the
 * failure state.
 *
 *  - Replies are blocked on locked/archived threads (W16) and for guests,
 *    with a Sign-in action on the toast.
 *  - A failed submit keeps the composer open with an inline, plain-language
 *    error (W3 — `writeErrorInfo`) and REJECTS, so the composer keeps the
 *    draft (W1). The error clears on the next submit.
 *  - A posted reply plays the success haptic and is handed to `onPosted`,
 *    which scrolls to and flashes it (W32).
 *  - A reply queues only when it can't have left: offline before sending,
 *    or a connection that never got through. One that went out and got no
 *    answer in time may have posted, so it keeps the draft and says to
 *    check the thread rather than queue a second copy.
 */
export function useComposer({
  post,
  adapter,
  replyBlockedReason,
  requestLogin,
  onPosted,
  onEditedComment,
  onEditedPost,
}: {
  post: Post;
  /** The post's OWNING adapter (W2). */
  adapter: SourceAdapter;
  /** Why replies are closed ("This thread is locked"), or null if open. */
  replyBlockedReason: string | null;
  requestLogin: (s: SourceKind) => void;
  /** A reply landed: merge it into the thread, scroll to + flash it (W32). */
  onPosted: (created: Comment) => void;
  onEditedComment: (id: JanusId, body: RichText) => void;
  onEditedPost: (markdown: string) => void;
}) {
  const [composer, setComposer] = useState<ComposerState | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<WriteErrorInfo | null>(null);
  const guest = adapter.account.isGuest;

  /** Open a reply (to `target`, or top-level); `initialText` seeds a quote. */
  const startReply = useCallback(
    (target?: Comment, initialText = "") => {
      if (replyBlockedReason) {
        toastFailed(replyBlockedReason);
        return;
      }
      if (guest) {
        toastSignIn("Sign in to comment", post.source, requestLogin);
        return;
      }
      const targetId = target?.id ?? post.id;
      setError(null);
      setComposer({
        mode: "reply",
        targetId,
        parent: target,
        label: target ? `Replying to ${target.author.handle}` : "Add a comment",
        initial: initialText,
        draftKey: draftKeys.reply(targetId),
      });
    },
    [replyBlockedReason, guest, post.id, post.source, requestLogin],
  );

  const startEditComment = useCallback((comment: Comment, body: RichText) => {
    setError(null);
    setComposer({
      mode: "edit",
      targetId: comment.id,
      label: "Edit comment",
      // As written: `text` has Reddit's GIF and image tokens resolved, and
      // saving those URLs back would break them.
      initial: body.markdown ?? body.text ?? "",
      before: body,
      draftKey: draftKeys.edit(comment.id),
    });
  }, []);

  const startEditPost = useCallback(
    (current: string) => {
      setError(null);
      setComposer({
        mode: "edit",
        targetId: post.id,
        label: "Edit post",
        initial: current,
        draftKey: draftKeys.edit(post.id),
      });
    },
    [post.id],
  );

  const cancel = useCallback(() => {
    setComposer(null);
    setError(null);
  }, []);

  const submit = useCallback(
    async (markdown: string) => {
      if (!composer || submitting) return;
      // Offline replies queue in the outbox (visible in Plane Mode) and send
      // on reconnect — never silently lost. Edits stay online-only.
      if (isOffline() && composer.mode === "reply") {
        enqueueComment({
          postId: post.id,
          parentId: composer.targetId,
          markdown,
          postTitle: post.title,
        });
        setComposer(null);
        toastQueued("Queued — posts when you're online");
        return;
      }
      setSubmitting(true);
      setError(null);
      try {
        if (composer.mode === "reply") {
          const created = await adapter.submitComment({
            postId: post.id,
            parentId: composer.targetId,
            markdown,
          });
          void bumpUsage("commentsPosted", Date.now());
          track("comment_submitted", {
            source: post.source,
            top_level: composer.targetId === post.id,
          });
          playHaptic("success");
          toastSuccess("Comment posted");
          onPosted(created);
        } else {
          const saved = await adapter.editContent(composer.targetId, markdown);
          const targetId = composer.targetId;
          if (targetId === post.id) onEditedPost(markdown);
          else
            onEditedComment(targetId, {
              markdown,
              text:
                adapter.redrawBody?.(markdown, [
                  composer.before ?? {},
                  saved.body,
                ]) ?? markdown,
            });
          playHaptic("success");
          toastSuccess(targetId === post.id ? "Post edited" : "Comment edited");
        }
        setComposer(null);
      } catch (e) {
        // A reply whose connection never got through queues instead of
        // failing — the text is never lost. Edits still surface the error.
        if (
          isConnectivityError(e) &&
          !sendMayHaveLanded(e) &&
          composer.mode === "reply"
        ) {
          enqueueComment({
            postId: post.id,
            parentId: composer.targetId,
            markdown,
            postTitle: post.title,
          });
          setComposer(null);
          toastQueued("Queued — posts when you're back");
          return;
        }
        trackError("submit", e);
        // It went out and no answer came back in time, or the server failed
        // after taking it (a 5xx, or Reddit's backend timing out behind its
        // app API): it may have posted, and sending again could post twice.
        // The draft stays.
        const unanswered = sendMayHaveLanded(e);
        if (
          (unanswered || serverFailedAfterSend(e)) &&
          composer.mode === "reply"
        ) {
          const where = post.source === "reddit" ? "Reddit" : adapter.instance;
          setError({
            message: `${where} ${unanswered ? "didn't answer" : "had a problem with it"} — your reply may have posted. Check the thread before you send it again.`,
            kind: "other",
            retryable: false,
            signIn: false,
          });
          throw e;
        }
        // Inline in the composer (above its toolbar), and reject so the
        // composer keeps the draft.
        setError(
          writeErrorInfo(e, {
            source: post.source,
            instance: adapter.instance,
            action: composer.mode === "edit" ? "edit" : "reply",
          }),
        );
        throw e;
      } finally {
        setSubmitting(false);
      }
    },
    [
      composer,
      submitting,
      post.id,
      post.title,
      post.source,
      adapter,
      onPosted,
      onEditedComment,
      onEditedPost,
    ],
  );

  return {
    composer,
    submitting,
    error,
    /** "Sign in" next to the inline error when the failure was auth. */
    errorAction: error?.signIn
      ? { label: "Sign in", onPress: () => requestLogin(post.source) }
      : undefined,
    startReply,
    startEditComment,
    startEditPost,
    submit,
    cancel,
  };
}
