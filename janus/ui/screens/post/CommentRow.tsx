import React from "react";
import type { VisibleComment } from "../../../core/comment-tree";
import type { JanusId } from "../../../core/ids";
import type { AccountRef } from "../../../core/adapter";
import type {
  ArchiveProvenance,
  Comment,
  LoadMoreRef,
} from "../../../core/model";
import type { Vote } from "../../../core/vote";
import type { UserTag } from "../../../app/userTags";
import type { AiTreatment } from "../../../app/aiLensPolicy";
import { CommentItem } from "../../components/CommentItem";
import type { Obscured } from "../../components/MarkdownImage";
import { isOwnAuthor } from "./ownership";
import { LoadMoreRow } from "../../components/LoadMoreRow";
import {
  SwipeableVoteRow,
  type RowSwipeAction,
  type RowSwipeConfig,
} from "../../components/SwipeableVoteRow";

/**
 * Every callback a comment row can fire. Built ONCE per screen (stable
 * identity, reading the latest state through a ref), so the memoized rows
 * below only re-render when their own data changes (T10).
 */
export interface CommentRowActions {
  toggle: (id: JanusId) => void;
  reply: (c: Comment) => void;
  vote: (c: Comment, next: Vote) => void;
  swipe: (c: Comment, action: RowSwipeAction) => void;
  openMenu: (c: Comment) => void;
  collapseThread: (c: Comment) => void;
  authorPress: (c: Comment) => void;
  authorLongPress: (c: Comment) => void;
  recover: (c: Comment) => void;
  /** VoiceOver "Save"/"Unsave" (A31). */
  save: (c: Comment) => void;
  checkWriting: (c: Comment) => void;
  revealAi: (c: Comment) => void;
  aiDetail: (c: Comment) => void;
  edit: (c: Comment) => void;
  remove: (c: Comment) => void;
  moderate: (c: Comment) => void;
  report: (c: Comment) => void;
  /** `continuation`: the row loads more of `c`'s level, not its replies. */
  loadMore: (c: Comment, ref: LoadMoreRef, continuation?: boolean) => void;
}

/** Screen-wide row flags — one memoized object, changes rarely. */
export interface CommentRowConfig {
  allowDownvote: boolean;
  colorizeAuthor: boolean;
  colorfulRails: boolean;
  showActionBar: boolean;
  showHumanChip: boolean;
  swipeEnabled: boolean;
  swipeConfig: RowSwipeConfig;
  edgeBackInset: number;
  canReply: boolean;
  canVote: boolean;
  canModerate: boolean;
  canReport: boolean;
  canRecover: boolean;
  /** Signed in (guests can't save), where there's something to save to. */
  canSave?: boolean;
  /** What you wrote can be changed from here. */
  canEdit?: boolean;
  aiLensOn: boolean;
  me: string | null;
  /** The signed-in account (null for a guest) — ownership is by user id. */
  account: AccountRef | null;
  /** The post is NSFW or a spoiler: its comments' pictures wait for a tap. */
  obscurePictures?: Obscured;
}

/** A load-more row (memoized; primitives only). */
export const LoadMoreCell = React.memo(function LoadMoreCell({
  item,
  busy,
  failed,
  colorfulRails,
  actions,
}: {
  item: VisibleComment;
  busy: boolean;
  failed: boolean;
  colorfulRails: boolean;
  actions: CommentRowActions;
}) {
  return (
    <LoadMoreRow
      item={item}
      busy={busy}
      failed={failed}
      colorfulRails={colorfulRails}
      onPress={() =>
        actions.loadMore(item.comment, item.loadMore!, !!item.continuation)
      }
    />
  );
});

/**
 * One comment row: the swipe wrapper + CommentItem. Props are the row's own
 * primitives (vote state, saved, tint flags, AI outcome…) plus the stable
 * `actions` / `config`, so typing in search or voting elsewhere re-renders
 * only the rows whose state actually changed.
 */
export const CommentRow = React.memo(function CommentRow({
  item,
  actions,
  config,
  voteState,
  votePending = false,
  saved,
  deleted,
  bodyOverride,
  recoveredText,
  recoveredReason,
  isNew,
  newReplies = 0,
  searchHit,
  currentMatch,
  tag,
  aiVerdict,
  aiTreatment,
  aiRevealed,
  aiStatus,
  aiChipNote,
  muted = null,
  a11yFocus = 0,
}: {
  item: VisibleComment;
  actions: CommentRowActions;
  config: CommentRowConfig;
  voteState?: { vote: Vote; score: number };
  /** The vote is queued in the outbox (offline), not yet sent. */
  votePending?: boolean;
  saved: boolean;
  deleted: boolean;
  bodyOverride?: string;
  recoveredText?: string;
  recoveredReason?: ArchiveProvenance["reason"];
  isNew: boolean;
  /** Of the replies still folded under it. */
  newReplies?: number;
  searchHit: boolean;
  currentMatch: boolean;
  tag?: UserTag;
  aiVerdict?: { index: number; confidence: number };
  aiTreatment: AiTreatment;
  aiRevealed: boolean;
  aiStatus?: string;
  aiChipNote?: string;
  /** The author is muted ("ai-lens" = auto-muted): the body is a stub. */
  muted?: "user" | "ai-lens" | null;
  /** Nonce: move VoiceOver focus to this row when it changes (A5). */
  a11yFocus?: number;
}) {
  const c = item.comment;
  const isOwn = isOwnAuthor(c.author, config.account);
  const canEdit = config.showActionBar && isOwn && config.canEdit !== false;
  const vote = voteState?.vote ?? c.userVote;
  return (
    <SwipeableVoteRow
      enabled={config.swipeEnabled && !deleted}
      allowDownvote={config.allowDownvote}
      userVote={vote}
      saved={saved}
      config={config.swipeConfig}
      edgeBackInset={config.edgeBackInset}
      onAction={(a) => actions.swipe(c, a)}
    >
      <CommentItem
        item={item}
        onToggle={actions.toggle}
        onReply={config.canReply ? actions.reply : undefined}
        onVote={config.canVote ? actions.vote : undefined}
        voteState={voteState}
        votePending={votePending}
        allowDownvote={config.allowDownvote}
        colorizeAuthor={config.colorizeAuthor}
        colorfulRails={config.colorfulRails}
        showActionBar={config.showActionBar}
        onOpenMenu={actions.openMenu}
        onCollapseThread={actions.collapseThread}
        saved={saved}
        isOwn={isOwn}
        onEdit={canEdit ? actions.edit : undefined}
        onDelete={canEdit ? actions.remove : undefined}
        onModerate={
          config.showActionBar && config.canModerate
            ? actions.moderate
            : undefined
        }
        onReport={
          config.showActionBar && config.canReport && !isOwn
            ? actions.report
            : undefined
        }
        bodyOverride={bodyOverride}
        recoveredText={recoveredText}
        recoveredReason={recoveredReason}
        onRecover={config.canRecover ? actions.recover : undefined}
        deleted={deleted}
        isNew={isNew}
        newReplies={newReplies}
        searchHit={searchHit}
        currentMatch={currentMatch}
        tag={tag}
        onAuthorPress={actions.authorPress}
        onAuthorLongPress={actions.authorLongPress}
        onCheckWriting={config.aiLensOn ? actions.checkWriting : undefined}
        aiVerdict={aiVerdict}
        aiTreatment={aiTreatment}
        aiRevealed={aiRevealed}
        onRevealAi={actions.revealAi}
        onPressAiChip={actions.aiDetail}
        showHumanChip={config.showHumanChip}
        aiStatus={aiStatus}
        aiChipNote={aiChipNote}
        muted={muted}
        onToggleSave={config.canSave ? actions.save : undefined}
        a11yFocus={a11yFocus}
        obscurePictures={config.obscurePictures}
      />
    </SwipeableVoteRow>
  );
});
