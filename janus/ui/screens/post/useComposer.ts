import { useCallback, useState } from "react";
import {
  SubmissionPendingError,
  type SourceAdapter,
} from "../../../core/adapter";
import type { Comment, Post, RichText } from "../../../core/model";
import { sourceName, type JanusId, type SourceKind } from "../../../core/ids";
import { trackError } from "../../../app/analytics";
import { draftKeys } from "../../../app/drafts";
import { playHaptic } from "../../haptics";
import { queuedReplyMessage, sendReply } from "../../sendReply";
import { writeErrorInfo, type WriteErrorInfo } from "../../writeErrors";
import {
  toastFailed,
  toastQueued,
  toastSignIn,
  toastSuccess,
} from "./feedback";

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
  closedByAge,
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
  /** The source takes no more replies to something this old. */
  closedByAge?: (item: Pick<Post | Comment, "createdAt">) => boolean;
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
      if (closedByAge?.(target ?? post)) {
        toastFailed(`Too old. ${sourceName(post.source)} has closed replies`);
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
    [replyBlockedReason, closedByAge, guest, post, requestLogin],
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
      setSubmitting(true);
      setError(null);
      try {
        if (composer.mode === "reply") {
          // One that can't leave queues in the outbox (visible in Plane Mode)
          // and sends on reconnect — never silently lost. Edits stay
          // online-only.
          const sent = await sendReply(adapter, {
            postId: post.id,
            parentId: composer.targetId,
            markdown,
            postTitle: post.title,
          });
          if (sent.queued) {
            setComposer(null);
            toastQueued(queuedReplyMessage(sent));
            return;
          }
          playHaptic("success");
          toastSuccess("Comment posted");
          onPosted(sent.created);
        } else {
          // One that was saved but couldn't be read back is still saved:
          // what was typed stands in for the server's copy.
          const saved = await adapter
            .editContent(composer.targetId, markdown)
            .catch((e: unknown) => {
              if (e instanceof SubmissionPendingError) return e;
              throw e;
            });
          const pending = saved instanceof SubmissionPendingError;
          const targetId = composer.targetId;
          if (targetId === post.id) onEditedPost(markdown);
          else
            onEditedComment(targetId, {
              markdown,
              text:
                adapter.redrawBody?.(markdown, [
                  composer.before ?? {},
                  pending ? {} : saved.body,
                ]) ?? markdown,
            });
          playHaptic("success");
          toastSuccess(
            pending
              ? saved.message
              : targetId === post.id
                ? "Post edited"
                : "Comment edited",
          );
        }
        setComposer(null);
      } catch (e) {
        trackError("submit", e);
        // One that went out and got no answer, or that the server failed on
        // after taking it, may have posted: writeErrorInfo says to look first.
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
      ? {
          label: "Sign in",
          onPress: () => requestLogin(post.source),
        }
      : undefined,
    startReply,
    startEditComment,
    startEditPost,
    submit,
    cancel,
  };
}
