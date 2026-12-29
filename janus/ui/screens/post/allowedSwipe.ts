import type {
  CommentSwipeActionId,
  CommentSwipeConfig,
} from "../../../app/settingsStore";

/**
 * The reader's comment swipes, less what the source can't do: on Hacker News
 * a throw set to save, or to downvote, does nothing, and under a job ad the
 * ones that vote and reply don't either. Folding always works.
 */
export function allowedSwipe(
  config: CommentSwipeConfig,
  can: { vote: boolean; save: boolean; reply: boolean },
): CommentSwipeConfig {
  const works = (a: CommentSwipeActionId): boolean =>
    a === "upvote" || a === "downvote"
      ? can.vote
      : a === "save"
        ? can.save
        : a !== "reply" || can.reply;
  const keep = (a: CommentSwipeActionId): CommentSwipeActionId =>
    works(a) ? a : "none";
  return {
    rightShort: keep(config.rightShort),
    rightLong: keep(config.rightLong),
    leftShort: keep(config.leftShort),
    leftLong: keep(config.leftLong),
  };
}
