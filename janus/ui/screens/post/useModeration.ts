import { useCallback, useEffect, useState } from "react";
import type { SourceAdapter, ModAction } from "../../../core/adapter";
import type { Comment, Post } from "../../../core/model";
import type { JanusId } from "../../../core/ids";
import type { ModMenuItem } from "../../components/ModActionSheet";
import { showToast } from "../../components/Toast";

/** What a successful mod action says, and how to undo it (W35). */
export function modOutcome(
  target: "post" | "comment",
  action: ModAction,
): { message: string; undo?: ModAction } {
  const noun = target === "post" ? "Post" : "Comment";
  switch (action.kind) {
    case "remove":
      return { message: `${noun} removed`, undo: { kind: "approve" } };
    case "approve":
      return { message: `${noun} approved` };
    case "lock":
      return action.locked
        ? {
            message: "Comments locked",
            undo: { kind: "lock", locked: false },
          }
        : { message: "Comments unlocked" };
    case "pin":
      return action.pinned
        ? { message: `${noun} pinned`, undo: { kind: "pin", pinned: false } }
        : { message: `${noun} unpinned` };
    case "distinguish":
      return {
        message: action.distinguished
          ? "Distinguished as moderator"
          : "Undistinguished",
      };
    case "markNsfw":
      return { message: action.nsfw ? "Marked NSFW" : "Unmarked NSFW" };
  }
}

/**
 * Moderation for this post and its comments — only when you moderate the
 * community. Tracks the optimistic locked/pinned/removed state (the locked
 * state also gates replies, T2) and toasts what happened, with Undo where it
 * makes sense ("Post removed · Undo").
 */
export function useModeration({
  post,
  adapter,
}: {
  post: Post;
  adapter: SourceAdapter;
}) {
  const canModerate = post.canModerate && !!adapter.moderate;
  const [sheet, setSheet] = useState<ModMenuItem[] | null>(null);
  const [target, setTarget] = useState<JanusId | null>(null);
  const [postLocked, setPostLocked] = useState(
    post.interactionStatus === "locked",
  );
  const [postPinned, setPostPinned] = useState(post.isStickied);
  const [postRemoved, setPostRemoved] = useState(post.isRemoved);
  // The post was read again (pull-to-refresh): someone may have acted on it.
  const { interactionStatus, isStickied, isRemoved } = post;
  useEffect(
    () => setPostLocked(interactionStatus === "locked"),
    [interactionStatus],
  );
  useEffect(() => setPostPinned(isStickied), [isStickied]);
  useEffect(() => setPostRemoved(isRemoved), [isRemoved]);
  const [removedComments, setRemovedComments] = useState<Set<JanusId>>(
    new Set(),
  );

  const apply = useCallback(
    (id: JanusId, action: ModAction) => {
      if (id === post.id) {
        if (action.kind === "remove") setPostRemoved(true);
        else if (action.kind === "approve") setPostRemoved(false);
        else if (action.kind === "lock") setPostLocked(action.locked);
        else if (action.kind === "pin") setPostPinned(action.pinned);
      } else if (action.kind === "remove") {
        setRemovedComments((p) => new Set(p).add(id));
      } else if (action.kind === "approve") {
        setRemovedComments((p) => {
          const n = new Set(p);
          n.delete(id);
          return n;
        });
      }
    },
    [post.id],
  );

  const run = useCallback(
    async (id: JanusId, action: ModAction, isUndo = false) => {
      try {
        await adapter.moderate!(id, action);
        apply(id, action);
        const outcome = modOutcome(id === post.id ? "post" : "comment", action);
        showToast({
          message: outcome.message,
          icon: "shield-checkmark-outline",
          tone: "success",
          action:
            outcome.undo && !isUndo
              ? {
                  label: "Undo",
                  onPress: () => void run(id, outcome.undo!, true),
                }
              : undefined,
        });
      } catch {
        showToast({
          message: "Action failed — are you still a mod here?",
          icon: "alert-circle-outline",
          tone: "danger",
          haptic: "warning",
        });
      }
    },
    [adapter, apply, post.id],
  );

  const openPostMod = useCallback(() => {
    setTarget(post.id);
    setSheet([
      postRemoved
        ? {
            label: "Approve",
            icon: "checkmark-circle-outline",
            action: { kind: "approve" },
          }
        : {
            label: "Remove",
            icon: "close-circle-outline",
            action: { kind: "remove" },
            destructive: true,
          },
      {
        label: postLocked ? "Unlock comments" : "Lock comments",
        icon: postLocked ? "lock-open-outline" : "lock-closed-outline",
        action: { kind: "lock", locked: !postLocked },
      },
      {
        label: postPinned ? "Unpin" : "Pin",
        icon: "pin-outline",
        action: { kind: "pin", pinned: !postPinned },
      },
    ]);
  }, [post.id, postRemoved, postLocked, postPinned]);

  const openCommentMod = useCallback(
    (comment: Comment) => {
      const removed = removedComments.has(comment.id);
      setTarget(comment.id);
      setSheet([
        removed
          ? {
              label: "Approve",
              icon: "checkmark-circle-outline",
              action: { kind: "approve" },
            }
          : {
              label: "Remove",
              icon: "close-circle-outline",
              action: { kind: "remove" },
              destructive: true,
            },
        {
          label:
            comment.distinguished === "moderator"
              ? "Undistinguish"
              : "Distinguish as mod",
          icon: "shield-checkmark-outline",
          action: {
            kind: "distinguish",
            distinguished: comment.distinguished !== "moderator",
          },
        },
      ]);
    },
    [removedComments],
  );

  return {
    canModerate,
    postLocked,
    postPinned,
    postRemoved,
    removedComments,
    sheet,
    sheetTitle: target === post.id ? "Moderate post" : "Moderate comment",
    onSelect: (action: ModAction) => {
      if (target) void run(target, action);
    },
    closeSheet: () => setSheet(null),
    openPostMod,
    openCommentMod,
  };
}
