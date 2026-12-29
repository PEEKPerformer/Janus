import type {
  CommentSwipeActionId,
  CommentSwipeConfig,
} from "../../../app/settingsStore";

const LOCAL: readonly CommentSwipeActionId[] = [
  "none",
  "collapse",
  "collapseThread",
];

/**
 * The reader's comment swipes where nothing can be sent (Hacker News):
 * folding stays, and a throw set to vote, save or reply does nothing.
 */
export function readOnlySwipe(config: CommentSwipeConfig): CommentSwipeConfig {
  const keep = (a: CommentSwipeActionId): CommentSwipeActionId =>
    LOCAL.includes(a) ? a : "none";
  return {
    rightShort: keep(config.rightShort),
    rightLong: keep(config.rightLong),
    leftShort: keep(config.leftShort),
    leftLong: keep(config.leftLong),
  };
}
