/**
 * SourceAdapter — the single contract every backend implements. RedditAdapter
 * (wrapping Hydra), LemmyAdapter (porting Voyager) and HnAdapter (which
 * votes and replies; its other writes throw CapabilityError) all implement this. The
 * UI shell and state layer NEVER import Reddit/Lemmy clients directly — only this.
 *
 * Account model (decided after the Phase-0 spike): an adapter instance is bound
 * to a SOURCE with at most one ACTIVE account. iOS cannot reliably set
 * per-request Cookie headers, so two live Reddit sessions can't coexist; Reddit
 * account switches are a serial swap handled by the AccountManager. (Hacker
 * News has one account, whose cookie goes in a header with the shared jar
 * left out of the request: see sources/hn/site.ts.) Cross-source
 * concurrency (one Reddit + one Lemmy active at once) IS supported because they
 * use different hosts/transports.
 */

import type { RequestPriority } from "./requestBudget";
import type {
  Post,
  Comment,
  Community,
  User,
  Notification,
  Conversation,
  DirectMessage,
  Multireddit,
  LoadMoreRef,
  CustomEmoji,
  CommunityRule,
  WikiPage,
  PostFlairChoice,
  PostRequirements,
  RichText,
} from "./model";
import type { JanusId, SourceKind } from "./ids";
import { JanusError } from "./errors";
import type { Page, PageRequest } from "./pagination";
import type { Vote } from "./vote";
import {
  sourceCan,
  type SourceCapabilities,
  type TimeWindow,
} from "./capabilities";

// ---------------------------------------------------------------------------
// Auth / accounts
// ---------------------------------------------------------------------------

export interface AccountRef {
  id: JanusId; // "reddit:www.reddit.com:user:alice"
  source: SourceKind;
  instance: string;
  username: string;
  displayName?: string;
  avatarUrl?: string;
  isGuest: boolean;
  /**
   * Set when the source has limited the account itself, as its last answer
   * about who this is said. Never stored: it can be lifted at any time.
   */
  restriction?: AccountRestriction;
}

/** A limit on the whole account: it still reads, but every write is refused. */
export type AccountRestriction =
  /** Until its password is reset (Reddit saw unusual activity). */
  | { kind: "locked" }
  /** `until` is epoch ms, absent for a suspension without an end. */
  | { kind: "suspended"; until?: number };

/** Opaque secret bundle, persisted to the device Keychain by the shell. */
export type SecretBundle =
  | { source: "reddit"; sessionCookie: string; modhash?: string }
  | { source: "lemmy"; jwt: string }
  /** The value of news.ycombinator.com's `user` cookie. */
  | { source: "hn"; cookie: string };

/** Reddit needs a WebView; Lemmy completes inline. */
export type LoginChallenge =
  | { mode: "webview"; url: string; successCookieName: string }
  | { mode: "credentials"; needsTotp: boolean };

export type LoginInput =
  | {
      mode: "webview";
      capturedCookie: string;
      /** Who the signed-in web page says it is, when it could tell. */
      page?: { username: string; accountId?: string };
    }
  | {
      mode: "credentials";
      usernameOrEmail: string;
      password: string;
      totp?: string;
    };

// ---------------------------------------------------------------------------
// Query / write inputs
// ---------------------------------------------------------------------------

export interface FeedQuery {
  /** Capability-validated listing id (Reddit home/popular/all; Lemmy All/Local/Subscribed). */
  listingType?: string;
  /** Capability-validated sort id. */
  sort?: string;
  /** Only when the chosen sort.needsTimeWindow. */
  timeWindow?: TimeWindow;
  communityId?: JanusId;
  /** Reddit-only; ignored by Lemmy. */
  multiId?: JanusId;
  searchQuery?: string;
}

export type SubmitKind = "self" | "link" | "image";

export interface SubmitPostInput {
  communityId: JanusId;
  title: string;
  kind: SubmitKind;
  /** The body. Link and image posts may have one too. */
  markdown?: string;
  url?: string;
  /** Result of a prior uploadImage. */
  imageRef?: string;
  nsfw?: boolean;
  /** Reddit post-level spoiler flag; ignored where !capabilities.supportsSpoilers. */
  spoiler?: boolean;
  flairId?: string;
  /**
   * Alt text for an image post (Lemmy `alt_text`, 0.19.4+). Ignored where
   * !capabilities.supportsImageAltText.
   */
  altText?: string;
  /**
   * Every picture of an image post with two or more, in order, where
   * capabilities.multipleImages is a "gallery". `url` is still the first one's.
   */
  gallery?: PostImage[];
  /**
   * Told when the post is up but the source left a part of it out: say so,
   * and keep what was lost.
   */
  onOmitted?: (what: PostOmission) => void;
}

/** One uploaded picture of a gallery. */
export interface PostImage {
  url: string;
  /** What Reddit's galleries know a picture by ({@link UploadedImage}). */
  mediaId?: string;
  /** Shown under it. */
  caption?: string;
}

/** What {@link SourceAdapter.uploadImage} resolves to. */
export interface UploadedImage {
  url: string;
  /** Deletes the copy again, where the source has {@link SourceAdapter.deleteImage}. */
  deleteToken?: string;
  /** Reddit's id for it, when the route it went through gave one. */
  mediaId?: string;
}

/** A part of a post the source left out while taking the rest. */
export type PostOmission = "body" | "captions";

/**
 * A post edit. Only the fields present are changed; `title`/`url` are honoured
 * only where `capabilities.postEdit` says so (Reddit titles are immutable).
 * `url: ""` clears a Lemmy post's link.
 */
export interface EditPostInput {
  id: JanusId;
  title?: string;
  markdown?: string;
  url?: string;
  nsfw?: boolean;
  spoiler?: boolean;
}

/** React Native file descriptor — NOT a DOM File (which doesn't exist in Hermes). */
export interface JanusFile {
  uri: string;
  mimeType: string;
  name: string;
}

export type SearchKind = "posts" | "comments" | "communities" | "users" | "all";
export type UserContentKind = "overview" | "posts" | "comments" | "saved";
/** The signed-in user's own lists of posts, by what they did to them. */
export type OwnPostList = "upvoted" | "downvoted" | "hidden";

/** A removed/deleted comment body recovered from a public archive. */
export interface RecoveredComment {
  /** The original comment text the archive preserved. */
  text: string;
  /** Original author, when the live comment showed `[deleted]`. */
  author?: string;
  provenance: import("./model").ArchiveProvenance;
}

export interface VoteResult {
  /**
   * The score after the vote, when the source's answer has one (Reddit's
   * never does). Absent: keep the score already on screen.
   */
  score?: number;
  userVote: Vote;
}

export interface ResolvedRemote {
  kind: "post" | "comment" | "community" | "user";
  id: JanusId;
  /** For a comment: the post it's on. */
  postId?: JanusId;
}

/**
 * A moderator action on a post or comment. Adapters translate each to the
 * source's native endpoint (Reddit /api/remove etc.; Lemmy /post/remove etc.).
 * Pin/lock/markNsfw apply to posts; distinguish applies to comments; remove and
 * approve apply to both.
 */
export type ModAction =
  /** `reason` is sent where the source accepts one (Lemmy); Reddit ignores it. */
  | { kind: "remove"; reason?: string }
  | { kind: "approve" }
  | { kind: "lock"; locked: boolean }
  | { kind: "pin"; pinned: boolean }
  | { kind: "distinguish"; distinguished: boolean }
  | { kind: "markNsfw"; nsfw: boolean };

/** Options for {@link SourceAdapter.reportContent}. */
export interface ReportOptions {
  /**
   * The community rule the report cites (Reddit `rule_reason`). When set, the
   * adapter sends it as the rule; `reason` still carries readable text.
   */
  ruleReason?: string;
}

/**
 * What part of the inbox to list. "activity" is everything except private
 * messages, which have their own screen; "unread" is the unread part of that.
 * "all" is both, for the notification poller.
 */
export type InboxView =
  | "all"
  | "activity"
  | "unread"
  | "replies"
  | "mentions"
  | "messages";

/** Unread counts split the way the shell shows them (bell vs Messages). */
export interface UnreadCounts {
  /** Replies + mentions (+ mod mail on Reddit) — what the Inbox lists. */
  inbox: number;
  /** Unread direct messages — what the Messages screen lists. */
  messages: number;
}

/**
 * A write was aimed at an entity that belongs to a different instance than the
 * adapter that was asked to perform it. Lemmy ids are only meaningful on the
 * instance that minted them, so sending `post_id: 42` from lemmy.world for a
 * lemmy.ml post would hit an unrelated post. Adapters throw this instead of
 * silently writing to the wrong target; callers should route through
 * `adapterForEntity` (W2).
 */
export class InstanceMismatchError extends JanusError {
  readonly expected: string;
  readonly actual: string;
  constructor(expected: string, actual: string) {
    super(
      "FORBIDDEN",
      `That belongs to ${actual}, but this account is on ${expected}.`,
    );
    this.expected = expected;
    this.actual = actual;
  }
}

/**
 * The source accepted a submission but hasn't produced the finished post yet
 * (Reddit processes `kind=image` posts asynchronously and returns no fullname).
 * The post WAS made — callers must not offer "try again" (it would duplicate);
 * show "Posted — still processing" and leave the composer instead.
 */
export class SubmissionPendingError extends JanusError {
  readonly pending = true;
  constructor(message = "Posted — the image is still processing.") {
    super("NOT_FOUND", message);
  }
}

// ---------------------------------------------------------------------------
// The interface
// ---------------------------------------------------------------------------

export interface SourceAdapter {
  readonly source: SourceKind;
  readonly instance: string;
  readonly account: AccountRef; // current identity (may be guest)
  readonly capabilities: SourceCapabilities;

  /**
   * Whether downvotes are allowed on this instance right now (some Lemmy
   * instances, e.g. Hexbear, disable them site-wide). Runtime + per-instance, so
   * it's a method rather than a static capability. Optional — callers default to
   * allowing downvotes when absent.
   */
  getDownvotesEnabled?(): Promise<boolean>;

  /** Instance custom emoji for the composer picker (Lemmy/Hexbear). Optional. */
  getCustomEmojis?(): Promise<CustomEmoji[]>;

  /**
   * A live view of this adapter whose requests all go out at `priority` in
   * the origin's request budget (core/requestBudget.ts). Background callers
   * (prefetch, icons, history, poller, packs) use it via `atPriority`.
   * Optional — fakes without it just run at the default tier.
   */
  withPriority?(priority: RequestPriority): this;

  // --- Auth -----------------------------------------------------------------
  beginLogin(opts: { instance: string }): Promise<LoginChallenge>;
  completeLogin(
    input: LoginInput,
  ): Promise<{ account: AccountRef; secret: SecretBundle }>;
  /** Rehydrate from a Keychain-stored secret on launch / account switch. */
  restore(secret: SecretBundle): Promise<AccountRef>;
  /**
   * Sign in from a stored identity WITHOUT the network — `restore` couldn't
   * reach the server (offline cold start, server down). Must not do I/O.
   */
  restoreOffline?(secret: SecretBundle, account: AccountRef): AccountRef;
  /**
   * Ask the server whose session is live, changing nothing about it. Throws
   * NotAuthenticatedError only when the server says it's over.
   */
  confirmSession?(): Promise<AccountRef>;
  logout(): Promise<void>;

  // --- Feeds ----------------------------------------------------------------
  getFeed(query: FeedQuery, page: PageRequest): Promise<Page<Post>>;
  getPost(id: JanusId): Promise<Post>;
  /**
   * Returns FLAT comments; the core CommentTree builder nests them.
   * `parentId` asks for one comment where it was said instead of the thread:
   * what it answers (as far up as the source goes) and its replies, plus
   * whatever else of that conversation comes in the same answer. The topmost
   * comment keeps its `parentId` even when that one isn't there. Throws
   * NotFoundError when the comment is gone.
   */
  getComments(
    postId: JanusId,
    opts: {
      parentId?: JanusId;
      maxDepth?: number;
      sort?: string;
    } & PageRequest,
  ): Promise<Page<Comment>>;
  loadMoreComments(postId: JanusId, more: LoadMoreRef): Promise<Comment[]>;

  // --- Communities ----------------------------------------------------------
  getCommunity(id: JanusId): Promise<Community>;
  /**
   * Batch-look-up community icons by id, for listings that name a community
   * without its icon (Reddit's /user comment rows carry no `sr_detail`; the
   * public archive carries none at all). Optional — the UI's icon resolver
   * (app/communityIcons) skips network resolution when absent.
   *
   * Result, keyed by the REQUESTED id: a string = the icon URL; `null` = the
   * community exists but has no icon; a missing key = couldn't tell (lookup
   * failed or the community wasn't found), which callers must not treat as
   * authoritative.
   */
  getCommunityIcons?(
    ids: JanusId[],
    opts?: { signal?: AbortSignal },
  ): Promise<Record<string, string | null>>;
  getSubscriptions(): Promise<Community[]>;
  setSubscription(id: JanusId, subscribed: boolean): Promise<Community>;
  searchCommunities(q: string, page: PageRequest): Promise<Page<Community>>;
  getTrendingCommunities(): Promise<Community[]>;
  /** Reddit custom multireddits; only when capabilities.supportsMultireddits. */
  getMultireddits?(): Promise<Multireddit[]>;
  /** Create a new (empty) multireddit. Reddit-only. */
  createMultireddit?(name: string): Promise<Multireddit>;
  /** Delete a multireddit. Reddit-only. */
  deleteMultireddit?(id: JanusId): Promise<void>;
  /** Add a community to a multireddit. Reddit-only. */
  addToMultireddit?(id: JanusId, communityId: JanusId): Promise<void>;
  /** Remove a community from a multireddit. Reddit-only. */
  removeFromMultireddit?(id: JanusId, communityId: JanusId): Promise<void>;
  /** A community's rules; only when capabilities.supportsRules (Reddit). */
  getCommunityRules?(id: JanusId): Promise<CommunityRule[]>;
  /**
   * Selectable post flairs for composing in a community (Reddit link flair).
   * Returns [] when the community has none you may pick, and throws when it
   * couldn't be asked; absent on sources without flair.
   */
  getPostFlairs?(id: JanusId): Promise<PostFlairChoice[]>;
  /**
   * What the community asks of a new post (Reddit). Null when it doesn't
   * say, and absent on sources where a community asks nothing.
   */
  getPostRequirements?(id: JanusId): Promise<PostRequirements | null>;
  /**
   * Accept a quarantine/gated subreddit interstitial so its feed loads. Called
   * by the shell after the user accepts a {@link GatedContentError}. Reddit-only.
   */
  optInToCommunity?(id: JanusId, kind: "quarantine" | "gated"): Promise<void>;
  /**
   * A community wiki page; only when capabilities.supportsWiki (Reddit).
   * `page` defaults to the wiki index. Throws NotFoundError when the page or the
   * community's wiki doesn't exist.
   */
  getWikiPage?(id: JanusId, page?: string): Promise<WikiPage>;

  // --- Write / interactions -------------------------------------------------
  vote(target: JanusId, vote: Vote): Promise<VoteResult>;
  save(target: JanusId, saved: boolean): Promise<void>;
  /**
   * Report a post or comment to the moderators with a free-text reason. Both
   * sources support this (Reddit /api/report; Lemmy /post|comment/report).
   * Optional so a source without reporting just hides the action.
   */
  reportContent?(
    target: JanusId,
    reason: string,
    opts?: ReportOptions,
  ): Promise<void>;
  submitPost(input: SubmitPostInput): Promise<Post>;
  submitComment(input: {
    parentId: JanusId;
    postId: JanusId;
    markdown: string;
  }): Promise<Comment>;
  editContent(id: JanusId, markdown: string): Promise<Post | Comment>;
  /**
   * How a body reads on screen (RichText.text) once `markdown` replaces it.
   * `known`: copies that already show its pictures, best first.
   * Optional, for a source whose markdown names pictures by an id (Reddit);
   * without it, a body shows as written.
   */
  redrawBody?(markdown: string, known: readonly RichText[]): string;
  /**
   * Edit a post's fields (W33): title/url where `capabilities.postEdit`
   * allows, body, NSFW and (Reddit) spoiler. Resolves the updated post.
   * Optional — callers fall back to {@link editContent} for the body.
   */
  editPost?(input: EditPostInput): Promise<Post>;
  deleteContent(id: JanusId): Promise<void>;
  uploadImage(file: JanusFile): Promise<UploadedImage>;
  /**
   * Delete a previously uploaded image (the user removed it before posting).
   * Optional — only sources whose upload returns a `deleteToken` (Lemmy
   * pict-rs). Best-effort: callers ignore failures.
   */
  deleteImage?(ref: { url: string; deleteToken: string }): Promise<void>;

  // --- Users ----------------------------------------------------------------
  /**
   * Apply a moderator action to a post or comment. Only meaningful when
   * capabilities.supportsModeration and the signed-in user moderates the target's
   * community (Post.canModerate). Optional — absent on sources without mod tools.
   */
  moderate?(target: JanusId, action: ModAction): Promise<void>;

  getUser(id: JanusId): Promise<User>;
  getUserContent(
    id: JanusId,
    kind: UserContentKind,
    page: PageRequest,
  ): Promise<Page<Post | Comment>>;
  /**
   * The signed-in user's OWN upvoted (Reddit `/user/<me>/upvoted`) or liked
   * (Lemmy `/post/list?liked_only=true`, 0.19+) posts — a private, self-only
   * listing, used on-device to learn which communities you engage with
   * (app/historyAffinity). Optional; throws NotAuthenticatedError as a guest.
   * A Lemmy server that ignores `liked_only` ends the listing (no cursor)
   * rather than passing off unliked posts as likes.
   */
  getUpvotedPosts?(page: PageRequest): Promise<Page<Post>>;
  /**
   * The signed-in user's own upvoted, downvoted or hidden posts, for the
   * tabs on their profile. Private to them; throws NotAuthenticatedError as
   * a guest. Optional: only a source that keeps all three (Reddit) has it.
   */
  getOwnPosts?(list: OwnPostList, page: PageRequest): Promise<Page<Post>>;
  blockUser(id: JanusId, blocked: boolean): Promise<void>;

  /**
   * Reconstruct a user's posts/comments from a public archive when their live
   * history is hidden (the listing 403s). Optional — present only on sources
   * with an archive (Reddit); the UI gates on `recoverUserContent != null` and
   * on the user's opt-in setting. Returned items carry `ext.archived`.
   */
  recoverUserContent?(
    id: JanusId,
    kind: UserContentKind,
    page: PageRequest,
  ): Promise<Page<Post | Comment>>;
  /**
   * Recover the original bodies of `[removed]`/`[deleted]` comments in one
   * thread from a public archive. Pass the live comments; returns a map from
   * comment id to its recovered text + provenance (only for those found).
   * Optional, Reddit-only, opt-in — same gating as recoverUserContent.
   */
  recoverRemovedComments?(
    postId: JanusId,
    comments: Comment[],
  ): Promise<Map<JanusId, RecoveredComment>>;

  // --- Inbox / notifications ------------------------------------------------
  getUnreadCount(): Promise<number>;
  /**
   * The unread total split into inbox activity vs direct messages, so the bell
   * and the Messages button can each show their own badge. Optional — callers
   * fall back to {@link getUnreadCount} (all inbox) when absent.
   */
  getUnreadCounts?(): Promise<UnreadCounts>;
  getInbox(filter: InboxView, page: PageRequest): Promise<Page<Notification>>;
  markRead(id: JanusId, read: boolean): Promise<void>;
  markAllRead(): Promise<void>;
  /** `subject` is used by Reddit (which threads by subject); Lemmy ignores it. */
  sendMessage(input: {
    to: JanusId;
    markdown: string;
    subject?: string;
  }): Promise<void>;

  // --- Direct messages (conversations) --------------------------------------
  /** Private-message threads, grouped by correspondent, newest activity first. */
  getConversations(page: PageRequest): Promise<Page<Conversation>>;
  /** The full back-and-forth with one correspondent, oldest message first. */
  getMessageThread(
    correspondentId: JanusId,
    page: PageRequest,
  ): Promise<Page<DirectMessage>>;

  // --- Search (mixed kinds) -------------------------------------------------
  search(
    q: string,
    kind: SearchKind,
    opts: {
      sort?: string;
      /** Only when the chosen search sort.needsTimeWindow (Top). */
      timeWindow?: TimeWindow;
      /** Restrict a post search to one community (in-community search). */
      communityId?: JanusId;
      /**
       * Restrict a post search to these communities, a multireddit's; only
       * when capabilities.supportsMultireddits. None of them finds nothing.
       * Every page needs the same ones.
       */
      communityIds?: JanusId[];
    } & PageRequest,
  ): Promise<Page<Post | Comment | Community | User>>;

  // --- Links (Lemmy federates; Hacker News reads its own; Reddit throws) ----
  resolveRemoteUrl(url: string): Promise<ResolvedRemote>;

  /**
   * The full address behind one of the source's own short share links
   * (Reddit's `/r/<sub>/s/<id>`), or null when it won't say.
   */
  resolveShareLink?(url: string): Promise<string | null>;

  /**
   * Posts here with comments that link to `address`, near matches included
   * (Hacker News). Every word of it has to match, so leave out what may
   * differ: the scheme, "www.", tracking. The caller decides what counts as
   * the same address: app/hnDiscussion.
   */
  findByUrl?(address: string): Promise<Post[]>;
}

/**
 * Signed in where the account keeps something: follows, saves, blocks, an
 * inbox. Not Hacker News, whose account is only for voting and replying.
 */
export const hasHome = (
  a: Pick<SourceAdapter, "account" | "capabilities">,
): boolean => !a.account.isGuest && sourceCan(a.capabilities, "account");
