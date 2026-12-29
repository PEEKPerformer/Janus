/**
 * The unified, source-agnostic domain model. Every UI component renders these
 * shapes and never touches Reddit or Lemmy data directly. The RedditAdapter
 * (wrapping Hydra), the LemmyAdapter (porting Voyager) and the HnAdapter map
 * their native shapes onto these.
 *
 * Design notes on impedance mismatch:
 *  - Reddit subreddits (single host) vs Lemmy communities (federated,
 *    community@instance) → Community.handle is instance-qualified for remote
 *    Lemmy actors, plain "r/name" for Reddit.
 *  - Federation: every entity carries `dedupKey` (Lemmy ap_id; Reddit fullname)
 *    for cross-instance dedup, distinct from the canonical routing `id`.
 *  - Several "shared" fields are actually source-asymmetric (scoreHidden is
 *    Reddit-only, etc.) — defaulted on the side that lacks them. Genuinely
 *    one-sided concepts (awards, crossposts, federation) live in `ext`.
 */

import type { JanusId, DedupKey, SourceKind } from "./ids";
import type { Vote } from "./vote";

// ---------------------------------------------------------------------------
// Primitives
// ---------------------------------------------------------------------------

export interface RichText {
  /** Source markdown, for compose/edit round-trips. */
  markdown?: string;
  /** Rendered HTML (Reddit body_html direct; Lemmy markdown→html in adapter). */
  html?: string;
  /** Plain-text fallback. */
  text?: string;
}

export interface Flair {
  text?: string;
  backgroundColor?: string;
  textColor?: string;
}

/** A selectable post flair template (Reddit link flair) for the composer. */
export interface PostFlairChoice {
  /** Flair template id, passed back as SubmitPostInput.flairId. */
  id: string;
  text: string;
  backgroundColor?: string;
  textColor?: string;
}

/**
 * What a community asks of a new post. The composer says it before sending:
 * Reddit's app API turns a post that breaks one of these down with a bare
 * "invalid input", and doesn't check the picture counts at all.
 */
export interface PostRequirements {
  flairRequired: boolean;
  /** "required" is about text posts; "not_allowed" is about every kind. */
  body: "optional" | "required" | "not_allowed";
  /** The most pictures one post may have: 1 where galleries aren't allowed. */
  maxImages: number;
  /** The fewest a gallery may have. One picture isn't a gallery. */
  minGalleryImages: number;
}

export interface AuthorRef {
  id: JanusId;
  username: string;
  /** Instance-qualified ("name@instance") for remote Lemmy actors. */
  handle: string;
  avatarUrl?: string;
  flair?: Flair;
}

export interface CommunityRef {
  id: JanusId;
  name: string;
  /** "r/name" (Reddit) or "name" / "name@instance" (Lemmy local/remote). */
  handle: string;
  icon?: string;
  /**
   * Community-level NSFW flag (Reddit `sr_detail.over18`, Lemmy
   * `community.nsfw`). Absent when the listing didn't say (Reddit comment
   * rows, the public archive) — unknown, not "safe".
   */
  nsfw?: boolean;
}

export type MediaKind =
  | "image"
  | "gallery"
  | "video"
  | "link"
  | "poll"
  | "crosspost";

export interface MediaVariant {
  uri: string;
  width?: number;
  height?: number;
}

export interface MediaItem {
  kind: MediaKind;
  url: string;
  thumbnailUrl?: string;
  width?: number;
  height?: number;
  aspectRatio?: number;
  variants?: MediaVariant[];
  hlsUrl?: string;
  /**
   * A silent looping clip the source presents as a GIF (Reddit gif posts ship
   * an mp4 rendition). Players should autoplay it muted, looped, without
   * transport controls — GIF semantics, video container.
   */
  isGif?: boolean;
  /** The poster's caption for this picture (Reddit galleries). */
  caption?: string;
  /** Where the poster links this picture to (Reddit gallery outbound URL). */
  linkUrl?: string;
  /** Alt text: a description for VoiceOver (Lemmy `alt_text`). */
  alt?: string;
  /**
   * Reddit made it out of a link in a text post's own words. When that link
   * is to a picture, the text shows it too.
   */
  fromText?: true;
  isNSFW: boolean;
}

export interface OpenGraphData {
  title?: string;
  description?: string;
  image?: string;
  siteName?: string;
}

/**
 * One community rule (Reddit `/about/rules`). Lemmy has no structured rules
 * concept — instances fold conduct into the community description — so this only
 * populates for sources whose capabilities.supportsRules is true.
 */
export interface CommunityRule {
  /** Short rule name/heading. */
  name: string;
  /** Optional longer explanation. */
  description?: RichText;
}

/**
 * A community wiki page (Reddit `/wiki/{page}`). Source-agnostic shape, but only
 * fetched where capabilities.supportsWiki is true (Reddit). `path` is the page
 * slug ("index", "config/sidebar", …); content is the rendered body.
 */
export interface WikiPage {
  path: string;
  content: RichText;
  /** Epoch ms of the last revision, if known. */
  revisedAt?: number;
  /** Username of the last reviser, if known. */
  revisedBy?: string;
}

export type InteractionStatus = "locked" | "archived" | null;

// ---------------------------------------------------------------------------
// Navigation
// ---------------------------------------------------------------------------

export type RouteKind =
  | "feed"
  | "community"
  | "post"
  | "user"
  | "inbox"
  | "message"
  | "search"
  | "wiki"
  | "sidebar"
  | "gallery"
  | "multireddit"
  | "settings"
  | "accounts"
  | "webview";

/**
 * The canonical cross-source page descriptor that replaces Hydra's
 * reddit.com-URL-string-as-route contract. Internal app screens
 * (settings/accounts) omit the source dimension entirely.
 */
export interface Route {
  source?: SourceKind;
  instance?: string;
  kind: RouteKind;
  params: Record<string, string>;
}

// ---------------------------------------------------------------------------
// Load-more (deep comment paging) — a discriminated union, because the three
// sources express continuation in fundamentally different ways:
//  - Reddit "more" nodes carry a list of child fullname ids.
//  - Lemmy continues a thread by re-fetching a parent_id subtree.
//  - Reddit's own web pages carry a form to POST instead (see below).
//  - Reddit's app GraphQL carries an opaque cursor (see below).
//  - Either may only know a missing COUNT (child_count − present).
// ---------------------------------------------------------------------------

export type LoadMoreRef =
  | {
      kind: "reddit";
      childIds: string[];
      depth: number;
      /**
       * The parent's fullname (`t1_…`/`t3_…`), so the app API route can load
       * the same replies with a cursor it builds from it.
       */
      parentId?: string;
      /**
       * Every comment behind the stub, the replies under `childIds`
       * included. Absent when that's `childIds` themselves. An empty
       * `childIds` is Reddit's "continue this thread": the parent's replies
       * past the depth limit.
       */
      missingCount?: number;
      /** The sort the thread was read under, so more of it comes in order. */
      sort?: string;
      /**
       * On the stub for a thread's further roots: the roots already shown
       * (ids without `t1_`), so the app API can be asked for the others.
       */
      shownRoots?: string[];
    }
  /** A Lemmy comment's replies: everything under `parentId` is read again. */
  | {
      kind: "lemmy-subtree";
      parentId: number;
      depth: number;
      /** How many of them the server counted but didn't send. */
      missingCount?: number;
    }
  /**
   * More of a Lemmy thread's root comments: Lemmy sends 300 comments of a
   * thread at most, but its flat, paged list goes on. `page` is the next one
   * to ask for; `shown` the native ids of the roots already loaded.
   */
  | {
      kind: "lemmy-roots";
      page: number;
      shown: number[];
      sort?: string;
      depth: number;
    }
  /**
   * Hacker News comments that weren't read with the rest: each with its
   * replies, in the site's order. `depth` is where they belong.
   */
  | { kind: "hn"; ids: number[]; depth: number }
  | { kind: "count-only"; missingCount: number; depth: number }
  /**
   * A "N more replies" / "more comments" stub read off Reddit's web pages
   * (sources/reddit/shredditPage.ts): the site POSTs `cursor` to `src`, a
   * `/svc/shreddit/more-comments/…` path on www.reddit.com, and gets the
   * missing comments back as HTML. `missingCount` is the stub's own count (0
   * when it shows none). `depth` is where the loaded comments start.
   * `topLevel` marks the "more comments" stub after a thread's last root
   * comment: further root comments, not replies to one comment.
   */
  | {
      kind: "reddit-page";
      src: string;
      cursor: string;
      missingCount: number;
      depth: number;
      topLevel?: boolean;
    }
  /**
   * A "more" stub from Reddit's app GraphQL (PostComments): the thread is
   * read again with `after: cursor` and `sortType: sort`, the sort the stub
   * was made under. `parentId` is the parent's fullname, so a cursor Reddit
   * no longer takes can be rebuilt from it. `topLevel` marks further root
   * comments; `tooDeep` a "continue this thread" stub past the depth limit.
   */
  | {
      kind: "reddit-gql";
      cursor: string;
      missingCount: number;
      depth: number;
      parentId?: string;
      sort?: string;
      topLevel?: boolean;
      tooDeep?: boolean;
    };

// ---------------------------------------------------------------------------
// Source-specific extras (genuinely one-sided concepts)
// ---------------------------------------------------------------------------

export interface RedditExt {
  source: "reddit";
  /** Reddit crossposts are first-class nested posts. */
  crossPost?: Post;
  distinguished?: "moderator" | "admin" | null;
  /**
   * Recovered from a public archive (Arctic Shift / PullPush) rather than served
   * live by Reddit — set when a profile's history is hidden or a comment was
   * removed/deleted and we filled the gap from the archive. The UI surfaces this
   * as provenance so an archived item is never mistaken for live data.
   */
  archived?: ArchiveProvenance;
  /**
   * Built from Reddit's search page rather than the API (sources/reddit/
   * searchPage.ts): title, counts and a small thumbnail, but no body or
   * media. Open it through `getPost` for the full post.
   */
  partial?: boolean;
  /**
   * Read off a reddit.com page, which doesn't show how you voted or whether
   * you saved the post: `userVote` and `saved` are blanks here, not answers.
   */
  viewerUnknown?: true;
  /**
   * The same for a comment, which does show your vote there but not whether
   * you saved it.
   */
  savedUnknown?: true;
  /**
   * False on an inbox row Reddit has no way to mark unread: one the app API
   * or the notifications page listed (they only mark read).
   */
  markUnread?: false;
}

/** Why an item is archive-sourced, and where it came from. */
export interface ArchiveProvenance {
  /** Which public archive served it. */
  source: "arctic-shift" | "pullpush";
  /**
   * For recovered removed/deleted content, who took it down — derived from the
   * LIVE item's state (a `[removed]` body means a mod/admin/automod removal; a
   * `[deleted]` body with a `[deleted]` author means the user removed it). For a
   * whole hidden-profile reconstruction there's no per-item removal, so "hidden".
   */
  reason: "moderator-removed" | "user-deleted" | "hidden" | "unknown";
}

export interface LemmyExt {
  source: "lemmy";
  /** Federation actor id; also the dedupKey source. */
  apId: string;
  local: boolean;
  featuredLocal?: boolean;
  featuredCommunity?: boolean;
  /** Lemmy tracks server-side read state on posts. */
  read?: boolean;
}

export interface HnExt {
  source: "hn";
  /**
   * What the site files a post under. A job takes no comments and shows no
   * points; an ask or a poll has text of its own. Absent on comments, people
   * and sections.
   */
  story?: "link" | "ask" | "show" | "poll" | "job";
}

export type SourceExt = RedditExt | LemmyExt | HnExt;

// ---------------------------------------------------------------------------
// Core entities
// ---------------------------------------------------------------------------

interface EntityBase {
  id: JanusId;
  /** Federation-stable cross-instance key (Lemmy ap_id; Reddit fullname). */
  dedupKey: DedupKey;
  source: SourceKind;
  instance: string;
}

export interface PollOption {
  id: string;
  text: string;
  /** Absent while the poll is open and you haven't voted (Reddit hides tallies). */
  voteCount?: number;
}

export interface PollData {
  options: PollOption[];
  /** Absent when unknown: Reddit's app API hides it with the tallies. */
  totalVotes?: number;
  /** Epoch ms the poll closes; undefined if unknown. */
  endsAt?: number;
  closed: boolean;
  /** The option id the signed-in user picked, if any. */
  userSelection?: string;
}

export interface Post extends EntityBase {
  title: string;
  author: AuthorRef;
  community: CommunityRef;
  createdAt: number;
  editedAt?: number;
  score: number;
  /** Reddit's score_hidden, and a Hacker News job; always false on Lemmy. */
  scoreHidden: boolean;
  /** How much of the voting is upvotes, 0–1; absent when nobody said. */
  upvoteRatio?: number;
  userVote: Vote;
  commentCount: number;
  saved: boolean;
  isNSFW: boolean;
  isSpoiler: boolean;
  isStickied: boolean;
  /** True when the signed-in user moderates this post's community. */
  canModerate: boolean;
  /** True when a mod has removed this post (shown with a removed banner). */
  isRemoved: boolean;
  interactionStatus: InteractionStatus;
  body: RichText;
  media: MediaItem[];
  externalLink?: string;
  openGraph?: OpenGraphData;
  thumbnail?: MediaItem;
  /** Reddit poll_data (read-only display); absent on non-poll posts. */
  poll?: PollData;
  permalinkRoute: Route;
  flair?: Flair;
  ext: SourceExt;
}

/**
 * Where a comment lives, for listings that show it out of its thread (a user's
 * profile, saved items). Absent on in-thread comments, where the surrounding
 * post already supplies this. Populated by each source's user-content mapping.
 */
export interface CommentContext {
  community: CommunityRef;
  /** Title of the post the comment is on, when the listing provides it. */
  postTitle?: string;
  /**
   * Whether that post is marked NSFW, when the listing says. Also true when
   * it may well be and the source couldn't find out, so Hide NSFW holds.
   */
  postNSFW?: boolean;
}

export interface Comment extends EntityBase {
  postId: JanusId;
  parentId?: JanusId;
  /** Out-of-thread context (community + post), for profile/saved listings. */
  context?: CommentContext;
  author: AuthorRef;
  body: RichText;
  createdAt: number;
  editedAt?: number;
  score: number;
  scoreHidden: boolean;
  userVote: Vote;
  saved: boolean;
  isOP: boolean;
  isStickied: boolean;
  /** Reddit moderator/admin distinguished; null on Lemmy. */
  distinguished: "moderator" | "admin" | null;
  depth: number;
  childCount: number;
  /** This comment's replies the server didn't send. */
  loadMore?: LoadMoreRef;
  /**
   * More comments at this comment's own level, after it: further roots
   * when it is the last root on the page, else further replies to its
   * parent. Set on the last comment of its level only, so the thread shows
   * one "more comments" row where the level ends.
   */
  continuation?: LoadMoreRef;
  permalinkRoute: Route;
  flair?: Flair;
  ext: SourceExt;
}

export interface Community extends EntityBase {
  name: string;
  /** Always instance-qualified for remote Lemmy actors. */
  handle: string;
  title?: string;
  description?: RichText;
  icon?: string;
  banner?: string;
  subscriberCount: number;
  /**
   * Lemmy: how many of them are on the instance this was read through. With
   * none, that instance isn't sent the community's posts.
   */
  localSubscriberCount?: number;
  subscription: import("./capabilities").SubscribedState;
  isNSFW: boolean;
  isModerator: boolean;
  postingRestrictedToMods: boolean;
  rules?: RichText;
  permalinkRoute: Route;
  ext: SourceExt;
}

export interface User extends EntityBase {
  username: string;
  /** Instance-qualified for remote Lemmy actors. */
  handle: string;
  displayName?: string;
  avatar?: string;
  banner?: string;
  bio?: RichText;
  createdAt: number;
  isBot: boolean;
  isAdmin: boolean;
  /** Reddit link_karma; Lemmy post_count (not karma); HN's one karma. */
  postScore?: number;
  /** Reddit comment_karma; Lemmy comment_count. */
  commentScore?: number;
  /** True when the source says you've blocked them (Lemmy never does). */
  blocked?: boolean;
  ext: SourceExt;
}

export type NotificationKind =
  | "commentReply"
  | "postReply"
  | "mention"
  | "privateMessage"
  | "modAction"
  | "subscribed";

export interface Notification extends EntityBase {
  kind: NotificationKind;
  read: boolean;
  createdAt: number;
  author?: AuthorRef;
  subject?: string;
  body: RichText;
  contextRoute?: Route;
  ext: SourceExt;
}

/**
 * A single direct/private message inside a {@link Conversation}. Unlike a
 * Notification (one-directional inbox item), a DirectMessage carries both
 * endpoints and a `fromMe` flag so the thread view can left/right-align bubbles.
 */
export interface DirectMessage extends EntityBase {
  read: boolean;
  createdAt: number;
  from: AuthorRef;
  to: AuthorRef;
  body: RichText;
  /** True when the signed-in account authored it (right-aligned bubble). */
  fromMe: boolean;
}

/**
 * A DM thread grouped by correspondent. `id` is the correspondent's user id, so
 * the thread view can fetch the full exchange via getMessageThread(id).
 */
export interface Conversation {
  id: JanusId;
  source: SourceKind;
  instance: string;
  correspondent: AuthorRef;
  lastMessage: DirectMessage;
  unreadCount: number;
}

/** Reddit-only; gated behind capabilities.supportsMultireddits. */
export interface Multireddit extends EntityBase {
  source: "reddit";
  name: string;
  communities: CommunityRef[];
  permalinkRoute: Route;
}

/** An instance custom emoji (Lemmy/Hexbear). `markdown` is the insertable text. */
export interface CustomEmoji {
  shortcode: string;
  url: string;
  category?: string;
  altText?: string;
  keywords: string[];
  /** Canonical markdown to insert: `![shortcode](url "emoji shortcode")`. */
  markdown: string;
}
