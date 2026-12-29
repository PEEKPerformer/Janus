import React, { useEffect, useRef } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Animated from "react-native-reanimated";
import { Ionicons } from "@expo/vector-icons";
import type { VisibleComment } from "../../core/comment-tree";
import type { JanusId } from "../../core/ids";
import type { Comment, ArchiveProvenance } from "../../core/model";
import { Vote } from "../../core/vote";
import {
  radius,
  readableText,
  useTheme,
  withAlpha,
  contrastRatio,
  relativeLuminance,
  lighten,
  darken,
  type Theme,
} from "../theme";
import {
  compactNumber,
  compactQuantity,
  relativeTime,
  spokenCount,
  spokenQuantity,
  spokenRelativeTime,
} from "../format";
import {
  linkSpokenName,
  Markdown,
  markdownLinks,
  markdownSpoilers,
  markdownToPlainText,
} from "./Markdown";
import type { Obscured } from "./MarkdownImage";
import { a11yActionProps, announce, focusOn } from "../a11y";
import { isHttpUrl, openLink } from "../links";
import { openImageViewer } from "../imageViewer";
import { VoteControl } from "./VoteControl";
import { Icon } from "./Icon";
import { IconButton } from "./IconButton";
import { JText } from "./JText";
import type { UserTag } from "../../app/userTags";
import { chipLabelFor, type AiTreatment } from "../../app/aiLensPolicy";
import { AiLensChip, aiChipInk } from "./AiLensChip";
import { longEnoughToJudge } from "../aiPrefetch";
import { userColor } from "../userColors";
import { useVotePop } from "../useVotePop";

/** Indent levels before depth stops adding margin (rails still change colour). */
export const MAX_INDENT = 8;
/** Points of indent per depth level. */
export const INDENT_STEP = 10;

/** Six distinct hues for the optional "Colorful thread lines" setting. */
const RAIL_HUES = [
  "#e5534b",
  "#e0823d",
  "#c9a227",
  "#57ab5a",
  "#39a5cf",
  "#8e7cf0",
];
/** WCAG 1.4.11 non-text contrast for a structural line. */
const RAIL_MIN_CONTRAST = 3;
const railCache = new Map<string, string[]>();

function railRamp(t: Theme, colorful: boolean): string[] {
  const key = `${t.colors.bg}|${colorful ? 1 : 0}|${t.colors.depthRails.join()}`;
  const hit = railCache.get(key);
  if (hit) return hit;
  const bg = t.colors.bg;
  const dark = relativeLuminance(bg) < 0.5;
  const base = colorful ? RAIL_HUES : t.colors.depthRails;
  const ramp = base.map((c) => {
    if (!/^#[0-9a-f]{6}$/i.test(c)) return c;
    let out = c;
    for (let i = 1; i <= 20 && contrastRatio(out, bg) < RAIL_MIN_CONTRAST; i++)
      out = dark ? lighten(c, i * 0.05) : darken(c, i * 0.05);
    return out;
  });
  railCache.set(key, ramp);
  return ramp;
}

/**
 * The nesting rail for `depth` (≥1): a ≥3:1 line against the background,
 * cycling through the neutral ramp — or six distinct hues when the user turned
 * on colorful thread lines. Shared with {@link LoadMoreRow}.
 */
export function railColor(t: Theme, depth: number, colorful = false): string {
  const rails = railRamp(t, colorful);
  return rails[(Math.max(1, depth) - 1) % rails.length];
}

/** Why a comment's body is gone, from the live (un-recovered) payload. */
export function missingReason(comment: Comment): "moderator" | "author" | null {
  const raw = comment.body.text?.trim();
  if (raw === "[removed]") return "moderator";
  if (raw === "[deleted]" || comment.author.username === "[deleted]")
    return "author";
  return null;
}

/**
 * What VoiceOver reads for a comment row: who, their flair, badges, score,
 * when, then the body as plain text (or the collapsed summary). Exported for
 * tests.
 */
export function commentA11yLabel(opts: {
  comment: Comment;
  depth: number;
  score: number;
  collapsed: boolean;
  descendantCount: number;
  edited: boolean;
  saved: boolean;
  isOwn: boolean;
  isNew: boolean;
  body: string | undefined;
  missing: "moderator" | "author" | null;
  /** Replies folded under it, with the comment itself shown. */
  repliesHidden?: number;
  /** How many of those are new. */
  newReplies?: number;
  aiChip?: string | null;
  /** A vote on it is queued offline. */
  votePending?: boolean;
  /** The author is muted and the body is folded behind a stub. */
  muted?: "user" | "ai-lens" | null;
}): string {
  const c = opts.comment;
  const parts: string[] = [c.author.handle];
  if (c.author.flair?.text) parts.push(`flair: ${c.author.flair.text}`);
  if (c.isOP) parts.push("original poster");
  if (c.distinguished === "moderator") parts.push("moderator");
  if (c.distinguished === "admin") parts.push("admin");
  if (opts.isOwn) parts.push("you");
  if (c.isStickied) parts.push("pinned");
  if (opts.isNew) parts.push("new");
  if (opts.depth > 0) parts.push(`reply level ${opts.depth + 1}`);
  if (!c.scoreHidden) parts.push(spokenQuantity(opts.score, "point"));
  if (opts.votePending) parts.push("vote pending");
  // Spoken forms: VoiceOver reads "5m" as "5 meters" (A9).
  const when = spokenRelativeTime(c.createdAt);
  if (when) parts.push(when);
  if (opts.edited) parts.push("edited");
  if (opts.saved) parts.push("saved");
  if (opts.aiChip) parts.push(`AI Lens: likely ${opts.aiChip}`);
  if (opts.muted && !opts.collapsed)
    parts.push(
      opts.muted === "ai-lens"
        ? "hidden, muted by AI Lens"
        : "hidden, from a muted user",
    );
  if (opts.collapsed) {
    const n = opts.descendantCount;
    parts.push(
      n > 0
        ? `collapsed, ${spokenQuantity(n, "reply", "replies")} hidden`
        : "collapsed",
    );
    return parts.join(", ");
  }
  if (opts.repliesHidden)
    parts.push(
      `${spokenQuantity(opts.repliesHidden, "reply", "replies")} hidden${
        opts.newReplies ? `, ${spokenCount(opts.newReplies)} new` : ""
      }`,
    );
  const text = opts.missing
    ? opts.missing === "moderator"
      ? "Removed by a moderator"
      : "Deleted by the author"
    : markdownToPlainText(opts.body ?? "");
  return text ? `${parts.join(", ")}. ${text}` : parts.join(", ");
}

/** A micro badge (OP / MOD / ADMIN / YOU / NEW / tag / AI chip). */
function Badge({
  label,
  color,
  fill,
  ink,
  a11y,
}: {
  label: string;
  color: string;
  /** Solid fill (NEW, YOU); otherwise an outlined badge in `color`. */
  fill?: string;
  ink?: string;
  a11y?: string;
}) {
  return (
    <JText
      variant="micro"
      numberOfLines={1}
      accessibilityLabel={a11y}
      style={[
        styles.badge,
        fill
          ? { color: ink ?? color, backgroundColor: fill, borderColor: fill }
          : { color, borderColor: color },
      ]}
    >
      {label}
    </JText>
  );
}

/**
 * A single, flat, virtualizable comment row (the tree is flattened by
 * flattenVisible). Depth shows as a capped indent + a ≥3:1 rail; tapping
 * toggles collapse. No recursion — so a huge thread can't stall the JS thread.
 *
 * Actions live behind long-press / the ⋯ button ({@link onOpenMenu}) and the
 * row's swipes; the old inline action bar is opt-in (`showActionBar`).
 * VoiceOver reads the whole comment as one element, with custom actions for
 * vote / reply / author / more.
 */
export const CommentItem = React.memo(function CommentItem({
  item,
  onToggle,
  onReply,
  onVote,
  voteState,
  votePending = false,
  onEdit,
  onDelete,
  onModerate,
  onReport,
  onOpenMenu,
  onCollapseThread,
  showActionBar = false,
  saved = false,
  isOwn = false,
  bodyOverride,
  recoveredText,
  recoveredReason,
  onRecover,
  deleted,
  allowDownvote = true,
  isNew = false,
  newReplies = 0,
  searchHit = false,
  currentMatch = false,
  tag,
  onAuthorPress,
  onAuthorLongPress,
  onCheckWriting,
  aiVerdict,
  showHumanChip = false,
  aiTreatment = "label",
  aiRevealed = false,
  onRevealAi,
  onPressAiChip,
  aiStatus,
  aiChipNote,
  muted = null,
  colorizeAuthor = false,
  colorfulRails = false,
  onToggleSave,
  a11yFocus,
  obscurePictures,
}: {
  item: VisibleComment;
  onToggle: (id: JanusId) => void;
  onReply?: (comment: Comment) => void;
  onVote?: (comment: Comment, next: Vote) => void;
  allowDownvote?: boolean;
  /** Optimistic vote override from the screen; falls back to the comment's own. */
  voteState?: { vote: Vote; score: number };
  /** The vote is queued in the offline outbox, not yet sent. */
  votePending?: boolean;
  /** Manage actions (action-bar mode), shown only for the user's own comment. */
  onEdit?: (comment: Comment) => void;
  onDelete?: (comment: Comment) => void;
  /** Mod action entry (action-bar mode), when you moderate this community. */
  onModerate?: (comment: Comment) => void;
  /** Report action (action-bar mode), for others' comments when signed in. */
  onReport?: (comment: Comment) => void;
  /** Long-press / ⋯ / VoiceOver "More actions": the full comment menu. */
  onOpenMenu?: (comment: Comment) => void;
  /** VoiceOver "Fold thread": the whole branch, up to its top-level comment. */
  onCollapseThread?: (comment: Comment) => void;
  /** Bring back the classic inline action bar (Settings → Comments). */
  showActionBar?: boolean;
  /** Saved by you (optimistic) — a bookmark glyph in the meta row. */
  saved?: boolean;
  /** Written by the signed-in account — the YOU badge. */
  isOwn?: boolean;
  /** Locally-edited body / deleted state (optimistic). */
  bodyOverride?: string;
  /**
   * A `[removed]`/`[deleted]` body recovered from a public archive — renders the
   * original text under a provenance caption, distinct from the "edited" marker.
   */
  recoveredText?: string;
  recoveredReason?: ArchiveProvenance["reason"];
  /**
   * Offer to recover a `[removed]`/`[deleted]` body from a public archive on
   * tap. Shown only while the body is missing and not yet recovered; the tap is
   * the user's consent to the third-party lookup.
   */
  onRecover?: (comment: Comment) => void;
  deleted?: boolean;
  /** Landed after your previous visit to this thread (NEW badge). */
  isNew?: boolean;
  /** Of the replies folded under it (`item.repliesHidden`). */
  newReplies?: number;
  /** A find-in-thread match / the focused comment (row tint). */
  searchHit?: boolean;
  /** THE current find-in-thread match (tint + accent bar). */
  currentMatch?: boolean;
  /** RES-style local tag for this author. */
  tag?: UserTag;
  /** Tap the author name (e.g. open profile). */
  onAuthorPress?: (comment: Comment) => void;
  /** Long-press the author name (e.g. edit tag). */
  onAuthorLongPress?: (comment: Comment) => void;
  /** AI Lens: ask for an on-device verdict (action-bar mode "AI?"). */
  onCheckWriting?: (comment: Comment) => void;
  /** AI Lens verdict for this comment, once judged (chip + policy input). */
  aiVerdict?: { index: number; confidence: number };
  /** Render judged-human comments with the quiet green chip. */
  showHumanChip?: boolean;
  /** The user's policy outcome for this verdict (label/dim/collapse/hide). */
  aiTreatment?: AiTreatment;
  /** True once the user tapped through a collapse/hide veil. */
  aiRevealed?: boolean;
  onRevealAi?: (comment: Comment) => void;
  /** Tap the verdict chip (screen shows the full breakdown). */
  onPressAiChip?: (comment: Comment) => void;
  /** Transient AI Lens line for a manual check ("Checking…", "Too short…"). */
  aiStatus?: string;
  /** Automatic AI Lens outcome without a verdict — a micro chip, not a line. */
  aiChipNote?: string;
  /**
   * The author is on the mute list ("ai-lens" = auto-muted by AI Lens): the
   * body folds into a one-line stub, one tap (`onRevealAi`) from visible —
   * muted, never silently removed. `aiRevealed` lifts it like an AI veil.
   */
  muted?: "user" | "ai-lens" | null;
  /**
   * Color the author name with a stable per-user hue so the same commenter is
   * the same color throughout the thread. OP keeps the accent (already their
   * marker); the OP badge still flags them.
   */
  colorizeAuthor?: boolean;
  /** Six distinct rail hues instead of the neutral ramp. */
  colorfulRails?: boolean;
  /** VoiceOver "Save" / "Unsave" custom action (A31). */
  onToggleSave?: (comment: Comment) => void;
  /**
   * Move VoiceOver focus to this row (A5): a truthy value that changes —
   * a nonce — focuses it after the scroll settles (jump, find-next, posted).
   */
  a11yFocus?: number | boolean;
  /** The post is NSFW or a spoiler: pictures in the text wait for a tap. */
  obscurePictures?: Obscured;
}) {
  const t = useTheme();
  const rowRef = useRef<View>(null);
  const { comment, depth, collapsed, descendantCount, hasChildren } = item;
  // With some of them still to be loaded, the site's own count is the one.
  const repliesHidden = item.repliesHidden
    ? Math.max(descendantCount, comment.childCount)
    : 0;
  const indent = Math.min(depth, MAX_INDENT);
  const edited =
    (!!comment.editedAt && comment.editedAt > comment.createdAt) ||
    bodyOverride !== undefined;
  // Archive recovery takes precedence over the live [removed]/[deleted] body,
  // but a local optimistic delete still wins (it's the user's own action).
  const recovered = recoveredText !== undefined;
  const missing =
    !recovered && !deleted && bodyOverride === undefined
      ? missingReason(comment)
      : null;
  const body = deleted
    ? "*[deleted]*"
    : (recoveredText ?? bodyOverride ?? comment.body.text)?.trim();
  const recoveredNote = recovered
    ? recoveredReason === "moderator-removed"
      ? "Recovered from archive · removed by a moderator"
      : recoveredReason === "user-deleted"
        ? "Recovered from archive · deleted by the author"
        : "Recovered from archive"
    : null;
  const authorGone = comment.author.username === "[deleted]";
  const vote = voteState?.vote ?? comment.userVote;
  const score = voteState?.score ?? comment.score;
  const authorColor = comment.isOP
    ? t.colors.accentText
    : colorizeAuthor && !authorGone
      ? userColor(comment.author.username, t.scheme)
      : t.colors.textSecondary;
  // Votes and replies make no sense on a removed/deleted husk.
  const canVote = !!onVote && !deleted && !missing;
  const canReply = !!onReply && !deleted && !missing;
  const canManage = !deleted && (onEdit || onDelete || onModerate || onReport);

  // AI Lens: chip + the user's policy outcome. A collapse/hide veil replaces
  // the body until tapped through — judged, never silently disappeared.
  const aiChip = aiVerdict
    ? chipLabelFor(aiVerdict.index, showHumanChip)
    : null;
  // Policy hues are tuned for dark chips; make them legible as text here (A13).
  const aiColor = aiVerdict ? aiChipInk(aiVerdict.index, t.colors) : undefined;
  // The "human" chip (index 0) carries no policy treatment — it's always
  // "none" — so it must not be gated on treatment the way AI chips are.
  const isHumanChip = aiVerdict?.index === 0;
  const showAiChip = !!aiChip && (isHumanChip || aiTreatment !== "none");
  // The detector refuses text below MIN_BODY_CHARS, so don't offer the manual
  // "AI?" check on a comment too short to ever get a verdict.
  const judgeable = longEnoughToJudge(comment.body.text);
  const muteVeil =
    !collapsed && !deleted && !aiRevealed && muted ? muted : null;
  const aiVeil =
    !muteVeil &&
    !collapsed &&
    !deleted &&
    !aiRevealed &&
    aiChip &&
    (aiTreatment === "collapse" || aiTreatment === "hide")
      ? aiTreatment
      : null;
  const aiDim = aiTreatment === "dim" && !!aiChip && !aiRevealed;

  // Lemmy remote handles: "name@instance" — the name carries the colour, the
  // instance is tertiary and truncates first (Voyager-style).
  const at = comment.author.handle.indexOf("@");
  const handleName = at > 0 ? comment.author.handle.slice(0, at) : null;
  const handleInstance = at > 0 ? comment.author.handle.slice(at) : null;

  const scoreColor =
    vote === Vote.Up
      ? t.colors.upvoteText
      : vote === Vote.Down
        ? t.colors.downvoteText
        : t.colors.textTertiary;
  // In action-bar mode the VoteControl already shows the score.
  // Hacker News shows a comment's points to nobody but its author, so there
  // it's the arrow alone, and only once you've voted.
  const scoreless = comment.source === "hn";
  const showMetaScore =
    !(showActionBar && canVote) && (!scoreless || vote !== Vote.None);
  const votePop = useVotePop(comment.id, vote);

  // --- VoiceOver -----------------------------------------------------------
  const a11yLabel = commentA11yLabel({
    comment,
    depth,
    score,
    collapsed,
    descendantCount,
    edited,
    saved,
    isOwn,
    isNew,
    body: aiVeil || muteVeil ? undefined : body,
    missing,
    repliesHidden,
    newReplies,
    aiChip: showAiChip ? aiChip : null,
    votePending: canVote && votePending,
    muted: muteVeil,
  });
  const a11yActions: { name: string; label: string }[] = [];
  if (canVote) {
    a11yActions.push({
      name: "upvote",
      label: vote === Vote.Up ? "Remove upvote" : "Upvote",
    });
    if (allowDownvote)
      a11yActions.push({
        name: "downvote",
        label: vote === Vote.Down ? "Remove downvote" : "Downvote",
      });
  }
  if (canReply) a11yActions.push({ name: "reply", label: "Reply" });
  if (onCollapseThread && (depth > 0 || !collapsed))
    a11yActions.push({ name: "collapseThread", label: "Fold thread" });
  if (onAuthorPress && !authorGone)
    a11yActions.push({
      name: "openAuthor",
      label: `View ${comment.author.handle}`,
    });
  if ((aiVeil || muteVeil) && onRevealAi)
    a11yActions.push({ name: "revealAi", label: "Show hidden comment" });
  if (onRecover && missing)
    a11yActions.push({ name: "recover", label: "Recover from archive" });
  if (onToggleSave && !deleted)
    a11yActions.push({ name: "save", label: saved ? "Unsave" : "Save" });
  if (showAiChip && onPressAiChip)
    a11yActions.push({ name: "aiDetail", label: "AI Lens details" });
  // Links, images and spoilers inside the body are unreachable while the row
  // is one element (A7): expose them as actions instead.
  const readable =
    !collapsed && !aiVeil && !muteVeil && !missing && !deleted && body;
  const links = readable ? markdownLinks(body).slice(0, 5) : [];
  links.forEach((l, i) =>
    a11yActions.push({
      name: `link:${i}`,
      label:
        l.kind === "image"
          ? `Open image: ${l.text.trim() || "image"}`
          : `Open link: ${linkSpokenName(l)}`,
    }),
  );
  const spoilers = readable ? markdownSpoilers(body) : [];
  if (spoilers.length)
    a11yActions.push({ name: "revealSpoilers", label: "Read spoilers" });
  if (onOpenMenu) a11yActions.push({ name: "more", label: "More actions" });
  const onA11yAction = (name: string) => {
    switch (name) {
      case "upvote":
        onVote?.(comment, vote === Vote.Up ? Vote.None : Vote.Up);
        break;
      case "downvote":
        onVote?.(comment, vote === Vote.Down ? Vote.None : Vote.Down);
        break;
      case "reply":
        onReply?.(comment);
        break;
      case "collapseThread":
        onCollapseThread?.(comment);
        break;
      case "openAuthor":
        onAuthorPress?.(comment);
        break;
      case "revealAi":
        onRevealAi?.(comment);
        break;
      case "recover":
        onRecover?.(comment);
        break;
      case "more":
        onOpenMenu?.(comment);
        break;
      case "save":
        onToggleSave?.(comment);
        break;
      case "aiDetail":
        onPressAiChip?.(comment);
        break;
      case "revealSpoilers":
        announce(
          spoilers
            .map((sp, i) =>
              spoilers.length > 1
                ? `Spoiler ${i + 1}: ${sp}`
                : `Spoiler: ${sp}`,
            )
            .join(". "),
          { queue: false },
        );
        break;
      case "activate":
        onToggle(comment.id);
        break;
      default: {
        const m = /^link:(\d+)$/.exec(name);
        const l = m ? links[Number(m[1])] : undefined;
        if (!l) break;
        if (l.kind === "image" && isHttpUrl(l.url))
          openImageViewer(
            [l.url],
            0,
            undefined,
            l.text.trim() ? [l.text.trim()] : undefined,
          );
        else void openLink(l.url);
      }
    }
  };
  // Keyed on the counter itself, not a boolean: PostScreen bumps `n` to focus
  // the SAME comment again while the previous request is still set.
  useEffect(() => {
    if (!a11yFocus) return;
    return focusOn(rowRef, 350);
  }, [a11yFocus]);

  const tinted = searchHit || currentMatch;
  // The row keeps a thin right edge so the "…" button lines up with the
  // header's. Words need the same margin they have on the left.
  const bodyInset = onOpenMenu
    ? { marginRight: t.spacing.lg - t.spacing.xs }
    : undefined;

  return (
    <Pressable
      ref={rowRef}
      onPress={() => onToggle(comment.id)}
      onLongPress={onOpenMenu ? () => onOpenMenu(comment) : undefined}
      delayLongPress={350}
      accessibilityRole="button"
      // Only a comment that can fold (has replies) or is folded is
      // "expanded"/"collapsed" (A31); a leaf would otherwise say "expanded".
      accessibilityState={
        hasChildren || collapsed
          ? { expanded: !collapsed && !repliesHidden }
          : undefined
      }
      accessibilityLabel={a11yLabel}
      accessibilityHint={
        collapsed
          ? "Double-tap to expand."
          : repliesHidden
            ? "Double-tap to show the replies. Swipe up or down for actions."
            : "Double-tap to collapse. Swipe up or down for actions."
      }
      {...a11yActionProps(a11yActions, onA11yAction)}
      style={[
        styles.row,
        {
          marginLeft: indent * INDENT_STEP,
          borderLeftWidth: depth > 0 ? 2 : 0,
          borderLeftColor:
            depth > 0 ? railColor(t, depth, colorfulRails) : "transparent",
          paddingLeft: depth > 0 ? 10 : t.spacing.lg,
          paddingRight: onOpenMenu ? t.spacing.xs : t.spacing.lg,
          paddingVertical: t.spacing.sm + 2,
          backgroundColor: tinted
            ? withAlpha(t.colors.accentActive, 0.14)
            : t.colors.bg,
          borderBottomColor: t.colors.border,
        },
      ]}
    >
      {currentMatch ? (
        <View
          pointerEvents="none"
          style={[styles.matchBar, { backgroundColor: t.colors.accentActive }]}
        />
      ) : null}
      <View style={styles.metaRow}>
        <Pressable
          onPress={onAuthorPress ? () => onAuthorPress(comment) : undefined}
          onLongPress={
            onAuthorLongPress ? () => onAuthorLongPress(comment) : undefined
          }
          disabled={authorGone || (!onAuthorPress && !onAuthorLongPress)}
          hitSlop={6}
          accessibilityRole={
            onAuthorPress && !authorGone ? "button" : undefined
          }
          accessibilityLabel={`${comment.author.handle}. Tap for profile, long-press to tag.`}
          style={styles.authorPress}
        >
          <Text
            style={[
              t.type.small,
              {
                fontWeight: "700",
                color: authorColor,
                flexShrink: 1,
                fontStyle: authorGone ? "italic" : "normal",
              },
            ]}
            numberOfLines={1}
          >
            {handleName && handleInstance ? (
              <>
                {handleName}
                <Text
                  style={{ color: t.colors.textTertiary, fontWeight: "500" }}
                >
                  {handleInstance}
                </Text>
              </>
            ) : (
              comment.author.handle
            )}
          </Text>
          {tag ? (
            <Badge
              label={tag.label}
              color={readableText(tag.color, t.colors)}
            />
          ) : null}
        </Pressable>
        {comment.author.flair?.text ? (
          <JText
            variant="micro"
            tone="tertiary"
            numberOfLines={1}
            style={styles.flair}
          >
            {comment.author.flair.text}
          </JText>
        ) : null}
        {isNew ? (
          <Badge
            label="NEW"
            color={t.colors.onAccent}
            fill={t.colors.accentActive}
            ink={t.colors.onAccent}
            a11y="new"
          />
        ) : null}
        {comment.isOP ? (
          <Badge
            label="OP"
            color={t.colors.accentText}
            a11y="original poster"
          />
        ) : null}
        {comment.distinguished === "moderator" ? (
          <Badge label="MOD" color={t.colors.success} a11y="moderator" />
        ) : null}
        {comment.distinguished === "admin" ? (
          <Badge label="ADMIN" color={t.colors.danger} a11y="admin" />
        ) : null}
        {isOwn ? (
          <Badge
            label="YOU"
            color={t.colors.onAccent}
            fill={t.colors.accentActive}
            ink={t.colors.onAccent}
            a11y="you"
          />
        ) : null}
        {comment.isStickied ? (
          <Ionicons
            name="pin"
            size={12}
            color={t.colors.success}
            style={{ marginLeft: 5 }}
            accessibilityLabel="pinned"
          />
        ) : null}
        {showMetaScore ? (
          <Animated.View style={[styles.score, votePop]}>
            <Text
              style={[
                t.type.small,
                {
                  color: scoreColor,
                  fontWeight: "600",
                  opacity: votePending ? 0.55 : 1,
                },
              ]}
              numberOfLines={1}
            >
              {vote === Vote.Down ? "↓" : "↑"}
              {scoreless
                ? ""
                : ` ${comment.scoreHidden ? "•" : compactNumber(score)}`}
            </Text>
          </Animated.View>
        ) : null}
        <Text
          style={[
            t.type.small,
            {
              color: t.colors.textTertiary,
              marginLeft: showMetaScore ? 0 : 6,
              flexShrink: 0,
            },
          ]}
          numberOfLines={1}
        >
          {showMetaScore ? " · " : ""}
          {relativeTime(comment.createdAt)}
          {edited ? " · edited" : ""}
        </Text>
        {saved ? (
          <Ionicons
            name="bookmark"
            size={11}
            color={t.colors.accentText}
            style={{ marginLeft: 5 }}
          />
        ) : null}
        <View style={{ flex: 1, minWidth: 8 }} />
        {/* AI Lens marker after the spacer: a verdict landing mid-read takes
            free space instead of shifting the author/score/time. */}
        {showAiChip ? (
          <AiLensChip
            kind="verdict"
            index={aiVerdict!.index}
            label={aiChip!}
            itemKey={comment.id}
            onPress={onPressAiChip ? () => onPressAiChip(comment) : undefined}
            accessibilityLabel={
              onPressAiChip
                ? `AI Lens: likely ${aiChip}. Tap for details.`
                : `AI Lens: likely ${aiChip}`
            }
            style={styles.aiChip}
          />
        ) : aiChipNote ? (
          <AiLensChip
            kind="note"
            label={aiChipNote}
            itemKey={comment.id}
            style={styles.aiChip}
          />
        ) : null}
        {collapsed && descendantCount > 0 ? (
          <Text
            style={[
              t.type.small,
              { color: t.colors.accentText, fontWeight: "700" },
            ]}
          >
            +{descendantCount}
          </Text>
        ) : collapsed ? (
          <Ionicons
            name="chevron-forward"
            size={t.iconSize.sm}
            color={t.colors.textTertiary}
          />
        ) : hasChildren && !repliesHidden ? (
          <Ionicons
            name="chevron-down"
            size={t.iconSize.sm}
            color={t.colors.textTertiary}
          />
        ) : null}
        {onOpenMenu ? (
          <IconButton
            icon="ellipsis-horizontal"
            size="sm"
            tone="tertiary"
            label="Comment actions"
            onPress={() => onOpenMenu(comment)}
            style={styles.moreBtn}
          />
        ) : null}
      </View>
      {muteVeil ? (
        <Pressable
          onPress={onRevealAi ? () => onRevealAi(comment) : undefined}
          disabled={!onRevealAi}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel={`Comment hidden: ${
            muteVeil === "ai-lens" ? "muted by AI Lens" : "from a muted user"
          }. Tap to show it.`}
          style={styles.verdictRow}
          testID={`muted-stub-${comment.id}`}
        >
          <Ionicons
            name="volume-mute-outline"
            size={12}
            color={t.colors.textTertiary}
          />
          <JText
            variant="small"
            tone="tertiary"
            numberOfLines={1}
            style={styles.stubText}
          >
            {muteVeil === "ai-lens"
              ? "Muted by AI Lens — show"
              : "From a muted user — show"}
          </JText>
        </Pressable>
      ) : aiVeil ? (
        <Pressable
          onPress={onRevealAi ? () => onRevealAi(comment) : undefined}
          disabled={!onRevealAi}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel={`Comment ${
            aiVeil === "hide" ? "hidden" : "folded"
          } by AI Lens (likely ${aiChip}). Tap to show it.`}
          style={styles.verdictRow}
        >
          <Ionicons name="scan-outline" size={12} color={aiColor} />
          <Text
            style={[
              t.type.small,
              { color: t.colors.textTertiary, marginLeft: 5 },
            ]}
            numberOfLines={1}
          >
            {aiVeil === "hide" ? "Hidden" : "Folded"} by AI Lens ({aiChip}) —
            show
          </Text>
        </Pressable>
      ) : (
        <>
          {!collapsed && missing ? (
            <JText
              variant="body"
              tone="tertiary"
              style={[styles.bodyGap, bodyInset, { fontStyle: "italic" }]}
            >
              {missing === "moderator"
                ? "Removed by a moderator"
                : "Deleted by the author"}
            </JText>
          ) : !collapsed && body ? (
            <View
              style={[styles.bodyGap, bodyInset, { opacity: aiDim ? 0.55 : 1 }]}
            >
              {/* key: FlashList recycles this cell for other comments — a
                  fresh Markdown per comment means a revealed spoiler or a
                  hidden image can't carry over (T11). */}
              <Markdown
                key={comment.id}
                source={body}
                color={t.colors.text}
                obscurePictures={obscurePictures}
              />
            </View>
          ) : null}
          {!collapsed && recoveredNote ? (
            <View style={styles.verdictRow}>
              <Ionicons
                name="archive-outline"
                size={12}
                color={t.colors.textTertiary}
              />
              <Text
                style={[
                  t.type.small,
                  { color: t.colors.textTertiary, marginLeft: 5 },
                ]}
              >
                {recoveredNote}
              </Text>
            </View>
          ) : null}
          {!collapsed && onRecover && missing ? (
            <Pressable
              onPress={() => onRecover(comment)}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Recover this comment from a public archive"
              style={styles.actionBtn}
            >
              <Ionicons
                name="archive-outline"
                size={t.iconSize.xs}
                color={t.colors.textSecondary}
              />
              <Text
                style={[
                  t.type.small,
                  { color: t.colors.textSecondary, marginLeft: 5 },
                ]}
              >
                Recover from archive
              </Text>
            </Pressable>
          ) : null}
          {!collapsed && aiStatus ? (
            <View style={styles.verdictRow}>
              <Ionicons
                name="scan-outline"
                size={12}
                color={t.colors.accentText}
              />
              <Text
                style={[
                  t.type.small,
                  { color: t.colors.textSecondary, marginLeft: 5 },
                ]}
                numberOfLines={2}
              >
                {aiStatus}
              </Text>
            </View>
          ) : null}
        </>
      )}
      {repliesHidden ? (
        // Not a button of its own: tapping anywhere on the comment opens them.
        <View style={styles.repliesRow}>
          <JText variant="label" tone="accent">
            {compactQuantity(repliesHidden, "reply", "replies")}
            {newReplies ? `, ${compactNumber(newReplies)} new` : ""}
          </JText>
          <Icon
            name="chevron-down"
            size={t.iconSize.xs}
            color={t.colors.accentText}
            style={styles.repliesIcon}
          />
        </View>
      ) : null}
      {showActionBar &&
      !collapsed &&
      !deleted &&
      !aiVeil &&
      !muteVeil &&
      (canReply || canVote || canManage) ? (
        <View style={styles.actionRow}>
          {canVote ? (
            <VoteControl
              score={score}
              userVote={vote}
              scoreHidden={comment.scoreHidden}
              scoreless={scoreless}
              size={t.iconSize.sm}
              target="comment"
              allowDownvote={allowDownvote}
              pending={votePending}
              itemKey={comment.id}
              onVote={(next) => onVote!(comment, next)}
            />
          ) : null}
          {canReply ? (
            <ActionBtn
              icon="arrow-undo-outline"
              text="Reply"
              label={`Reply to ${comment.author.handle}`}
              color={t.colors.textSecondary}
              onPress={() => onReply!(comment)}
              style={canVote ? { marginLeft: 8 } : undefined}
            />
          ) : null}
          {onCheckWriting && !aiVerdict && !aiStatus && judgeable ? (
            <ActionBtn
              icon="scan-outline"
              text="AI?"
              label="Check whether this comment reads AI-written"
              color={t.colors.textSecondary}
              onPress={() => onCheckWriting(comment)}
            />
          ) : null}
          {onEdit ? (
            <ActionBtn
              icon="create-outline"
              text="Edit"
              label="Edit comment"
              color={t.colors.textSecondary}
              onPress={() => onEdit(comment)}
            />
          ) : null}
          {onDelete ? (
            <ActionBtn
              icon="trash-outline"
              text="Delete"
              label="Delete comment"
              color={t.colors.danger}
              onPress={() => onDelete(comment)}
            />
          ) : null}
          {onModerate ? (
            <ActionBtn
              icon="shield-outline"
              text="Mod"
              label="Moderate comment"
              color={t.colors.accentText}
              onPress={() => onModerate(comment)}
            />
          ) : null}
          {onReport ? (
            <ActionBtn
              icon="flag-outline"
              label="Report comment"
              color={t.colors.textTertiary}
              onPress={() => onReport(comment)}
            />
          ) : null}
        </View>
      ) : null}
    </Pressable>
  );
});

function ActionBtn({
  icon,
  text,
  label,
  color,
  onPress,
  style,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  text?: string;
  label: string;
  color: string;
  onPress: () => void;
  style?: object;
}) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onPress}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={[styles.actionBtn, styles.barBtn, style]}
    >
      <Ionicons name={icon} size={t.iconSize.xs} color={color} />
      {text ? (
        <Text style={[t.type.small, { color, marginLeft: 5 }]}>{text}</Text>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { borderBottomWidth: StyleSheet.hairlineWidth },
  matchBar: { position: "absolute", left: 0, top: 0, bottom: 0, width: 3 },
  metaRow: { flexDirection: "row", alignItems: "center" },
  authorPress: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 1,
  },
  // Gives way before the name does. Both shrink by their width, so a small
  // factor still took a few letters off a name beside a long flair; at this
  // one the name loses nothing until the flair is gone.
  flair: { marginLeft: 6, flexShrink: 10_000 },
  bodyGap: { marginTop: 4 },
  moreBtn: { marginVertical: -12, marginLeft: 2 },
  actionRow: { flexDirection: "row", alignItems: "center", marginTop: 6 },
  stubText: { marginLeft: 5 },
  repliesRow: { flexDirection: "row", alignItems: "center", marginTop: 6 },
  repliesIcon: { marginLeft: 4 },
  verdictRow: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 6,
  },
  actionBtn: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 2,
    paddingRight: 12,
  },
  barBtn: { minHeight: 32 },
  aiChip: { marginLeft: 0, marginRight: 6 },
  score: { marginLeft: 6, flexShrink: 0 },
  badge: {
    marginLeft: 6,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.sm,
    paddingHorizontal: 4,
    overflow: "hidden",
  },
});
