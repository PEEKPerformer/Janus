/**
 * SourceCapabilities — the explicit declaration of what each source actually
 * supports. The shell reads this to show/hide controls instead of assuming
 * feature parity. Critically, a source must NOT advertise a capability it does
 * not genuinely implement (e.g. Hydra stubs awards/poll-voting, so the Reddit
 * adapter declares them false).
 */

export type TimeWindow = "hour" | "day" | "week" | "month" | "year" | "all";

/** Canonical short→long order, shared by every time-window picker. */
export const TIME_WINDOWS: readonly TimeWindow[] = [
  "hour",
  "day",
  "week",
  "month",
  "year",
  "all",
];

/** Human label for a window. Reddit/Lemmy both agree on the same six buckets. */
export const TIME_WINDOW_LABELS: Record<TimeWindow, string> = {
  hour: "Past Hour",
  day: "Today",
  week: "This Week",
  month: "This Month",
  year: "This Year",
  all: "All Time",
};

export interface SortOption {
  id: string;
  label: string;
  /** When true, the UI must compose this sort with a TimeWindow (Lemmy "Top"). */
  needsTimeWindow?: boolean;
}

export interface CommentSortOption {
  id: string;
  label: string;
}

export interface ListingType {
  id: string;
  label: string;
}

/** Subscription tri-state. "pending" only ever occurs on Lemmy. */
export type SubscribedState = "subscribed" | "pending" | "none";

export type CrosspostSupport = "firstClass" | "urlGrouped" | "none";
export type MarkdownInputMode = "html" | "markdown";

/** Server-side length limits (characters) for user-written text. */
export interface WriteLimits {
  title: number;
  postBody: number;
  comment: number;
  message: number;
  /** Free-text report reason (Reddit truncates at 100). */
  reportReason: number;
}

export interface SourceCapabilities {
  sorts: {
    feed: SortOption[];
    comment: CommentSortOption[];
    search: SortOption[];
  };
  listingTypes: ListingType[];
  /** Lemmy: Top is (sort × duration). Reddit folds time window into "top". */
  topRequiresTimeWindow: boolean;
  supportsMultireddits: boolean;
  supportsCrossposts: CrosspostSupport;
  supportsAwards: boolean;
  supportsUserFlair: boolean;
  supportsPolls: boolean;
  /** Lemmy resolveObject; Reddit has no analog. */
  supportsFederationResolve: boolean;
  supportsModeration: boolean;
  supportsPrivateMessages: boolean;
  supportsImageUpload: boolean;
  /** Structured per-community rules (Reddit /about/rules). Lemmy: false. */
  supportsRules: boolean;
  /** Community wiki pages (Reddit /wiki). Lemmy has no wiki: false. */
  supportsWiki: boolean;
  /** Reddit serves body_html; Lemmy serves markdown. Drives the renderer. */
  markdownInput: MarkdownInputMode;
  /** Character limits for composers/counters. Optional for older mocks. */
  limits?: WriteLimits;
  /**
   * A post-level spoiler flag (Reddit `spoiler`). Lemmy has none — spoilers
   * are inline `::: spoiler` blocks. Optional for older mocks (= false).
   */
  supportsSpoilers?: boolean;
  /**
   * What an author may change when editing a post (beyond the body). Lemmy
   * edits the title and URL; Reddit only the self text (titles are fixed).
   * Optional for older mocks (= neither).
   */
  postEdit?: { title: boolean; url: boolean };
  /**
   * Image posts accept alt text (Lemmy 0.19.4+ `alt_text`; older servers
   * ignore the field). Optional for older mocks (= false).
   */
  supportsImageAltText?: boolean;
  /**
   * More than one picture in a post, at most `max`: as a "gallery" (Reddit),
   * or with those after the first at the end of the "body" (a Lemmy post has
   * one picture of its own). Absent = one picture per post.
   */
  multipleImages?: { as: "gallery" | "body"; max: number };
  /**
   * The picture types an upload takes (MIME types, lower case). Absent when
   * the server decides, as every Lemmy instance does for itself.
   */
  imageTypes?: readonly string[];
  /**
   * What a source that does less (Hacker News) hasn't got. Absent means yes,
   * so only such a source says anything here; ask with {@link sourceCan}. The
   * UI leaves the control out rather than showing one that can't work.
   */
  /**
   * An account keeps things there: follows, saves, blocks, an inbox. You can
   * sign in to Hacker News too, but only to vote and reply.
   */
  supportsAccounts?: boolean;
  supportsVoting?: boolean;
  /**
   * Voting down, for a source where nobody can. Where it's up to each server
   * (Lemmy), ask the adapter's `getDownvotesEnabled` too.
   */
  supportsDownvoting?: boolean;
  /** Replying to a post or a comment. */
  supportsCommenting?: boolean;
  /** Submitting a new post. */
  supportsPosting?: boolean;
  /** Changing or deleting what you wrote. */
  supportsEditing?: boolean;
  /**
   * A post or comment older than this takes no more replies (Hacker News:
   * two weeks). Absent where age doesn't matter, or the item itself says.
   */
  repliesCloseAfterMs?: number;
}

const ACTION_FLAG = {
  account: "supportsAccounts",
  vote: "supportsVoting",
  downvote: "supportsDownvoting",
  comment: "supportsCommenting",
  post: "supportsPosting",
  edit: "supportsEditing",
} as const;

/** Whether a source has something at all, signed in or not. */
export function sourceCan(
  capabilities: SourceCapabilities,
  action: keyof typeof ACTION_FLAG,
): boolean {
  return capabilities[ACTION_FLAG[action]] !== false;
}
