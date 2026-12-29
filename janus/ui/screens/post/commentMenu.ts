/**
 * The long-press / ⋯ menu for one comment (T6), as a pure item builder so the
 * gating rules (locked, guest, own, mod, AI Lens) unit-test without a screen.
 * Labels double as accessibility labels (ActionSheet uses `label`).
 */
import type { ActionItem } from "../../components/ActionSheet";
import type { Comment } from "../../../core/model";
import { Vote } from "../../../core/vote";

export interface CommentMenuState {
  /** Row depth in the thread (0 = top-level). */
  depth: number;
  /** It's folded already. */
  folded: boolean;
  vote: Vote;
  saved: boolean;
  allowDownvote: boolean;
  /** Signed in, not archived, and the comment still has a body. */
  canVote: boolean;
  /** Signed in and replies are open (not locked/archived). */
  canReply: boolean;
  /** Signed in (saving needs an account). */
  canSave: boolean;
  isOwn: boolean;
  /** You've muted the author (on this device). */
  authorMuted: boolean;
  canModerate: boolean;
  /** Signed in with a report endpoint (never offered on your own comment). */
  canReport: boolean;
  /** AI Lens is ready and this comment is long enough and not yet judged. */
  canCheckWriting: boolean;
  /** The body has text worth copying/selecting. */
  hasText: boolean;
  /** The site's name, when it can't be voted or replied to from here. */
  site?: string;
  /** The site's name, when what you wrote can only be changed there. */
  editSite?: string;
}

export interface CommentMenuHandlers {
  vote: (c: Comment, next: Vote) => void;
  reply: (c: Comment) => void;
  /** Reply with the whole body pre-quoted (W7). */
  quote: (c: Comment) => void;
  save: (c: Comment) => void;
  /** Fold the whole branch, up to its top-level comment. */
  collapseThread: (c: Comment) => void;
  gotoParent: (c: Comment) => void;
  share: (c: Comment) => void;
  /** The comment on its own site. */
  openSite: (c: Comment) => void;
  copy: (c: Comment) => void;
  selectText: (c: Comment) => void;
  checkWriting: (c: Comment) => void;
  viewAuthor: (c: Comment) => void;
  tagAuthor: (c: Comment) => void;
  /** Mute the author, or unmute them. */
  muteAuthor: (c: Comment) => void;
  edit: (c: Comment) => void;
  remove: (c: Comment) => void;
  moderate: (c: Comment) => void;
  report: (c: Comment) => void;
}

export function commentMenuItems(
  comment: Comment,
  s: CommentMenuState,
  on: CommentMenuHandlers,
): ActionItem[] {
  const items: ActionItem[] = [];
  if (s.canVote) {
    items.push({
      label: "Upvote",
      icon: "arrow-up",
      selected: s.vote === Vote.Up,
      onPress: () => on.vote(comment, s.vote === Vote.Up ? Vote.None : Vote.Up),
    });
    if (s.allowDownvote)
      items.push({
        label: "Downvote",
        icon: "arrow-down",
        selected: s.vote === Vote.Down,
        onPress: () =>
          on.vote(comment, s.vote === Vote.Down ? Vote.None : Vote.Down),
      });
  }
  // In the place of Upvote and Reply, which it's for.
  if (s.site)
    items.push({
      label: `Open on ${s.site}`,
      icon: "open-outline",
      subtitle: "Vote and reply there",
      onPress: () => on.openSite(comment),
    });
  if (s.canReply) {
    items.push({
      label: "Reply",
      icon: "arrow-undo-outline",
      onPress: () => on.reply(comment),
    });
    if (s.hasText)
      items.push({
        label: "Quote in reply",
        icon: "chatbox-ellipses-outline",
        onPress: () => on.quote(comment),
      });
  }
  if (s.canSave)
    items.push({
      label: s.saved ? "Unsave" : "Save",
      icon: s.saved ? "bookmark" : "bookmark-outline",
      onPress: () => on.save(comment),
    });
  if (s.depth > 0 || !s.folded)
    items.push({
      label: "Fold thread",
      icon: "contract-outline",
      onPress: () => on.collapseThread(comment),
    });
  if (s.depth > 0) {
    items.push({
      label: "Go to parent",
      icon: "return-up-back-outline",
      onPress: () => on.gotoParent(comment),
    });
  }
  items.push({
    label: "Share comment",
    icon: "share-outline",
    onPress: () => on.share(comment),
  });
  if (s.hasText) {
    items.push({
      label: "Copy text",
      icon: "copy-outline",
      onPress: () => on.copy(comment),
    });
    items.push({
      label: "Select text",
      icon: "text-outline",
      onPress: () => on.selectText(comment),
    });
  }
  if (s.canCheckWriting)
    items.push({
      label: "Check writing with AI Lens",
      icon: "scan-outline",
      onPress: () => on.checkWriting(comment),
    });
  if (comment.author.username !== "[deleted]") {
    items.push({
      label: `View ${comment.author.handle}`,
      icon: "person-circle-outline",
      onPress: () => on.viewAuthor(comment),
    });
    items.push({
      label: `Tag ${comment.author.handle}`,
      icon: "pricetag-outline",
      onPress: () => on.tagAuthor(comment),
    });
    if (!s.isOwn)
      items.push({
        label: `${s.authorMuted ? "Unmute" : "Mute"} ${comment.author.handle}`,
        icon: s.authorMuted ? "person-add-outline" : "person-remove-outline",
        onPress: () => on.muteAuthor(comment),
      });
  }
  if (s.isOwn && s.editSite)
    items.push({
      label: `Edit on ${s.editSite}`,
      icon: "open-outline",
      subtitle: "Or delete it there",
      onPress: () => on.openSite(comment),
    });
  else if (s.isOwn) {
    items.push({
      label: "Edit comment",
      icon: "create-outline",
      onPress: () => on.edit(comment),
    });
    items.push({
      label: "Delete comment",
      icon: "trash-outline",
      destructive: true,
      onPress: () => on.remove(comment),
    });
  }
  if (s.canModerate)
    items.push({
      label: "Moderate comment",
      icon: "shield-outline",
      onPress: () => on.moderate(comment),
    });
  if (s.canReport && !s.isOwn)
    items.push({
      label: "Report comment",
      icon: "flag-outline",
      onPress: () => on.report(comment),
    });
  return items;
}
