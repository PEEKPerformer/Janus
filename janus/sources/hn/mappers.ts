/**
 * Pure mappers: Hacker News items → the Janus domain model. The two APIs
 * describe the same story in different words, so each is first read into one
 * {@link Story} or {@link Reply}, and only those become entities.
 */
import type {
  AuthorRef,
  Comment,
  Community,
  CommunityRef,
  HnExt,
  Post,
  RichText,
  Route,
  User,
} from "../../core/model";
import { dedupKey, type JanusId } from "../../core/ids";
import { Vote } from "../../core/vote";
import type {
  AlgoliaHit,
  AlgoliaItem,
  FirebaseItem,
  FirebaseUser,
} from "./api";
import { hnHtmlToMarkdown } from "./html";
import {
  HN_HOME,
  HN_INSTANCE,
  HN_SECTIONS,
  hnId,
  hnItemUrl,
  hnSectionUrl,
  hnUserUrl,
  type HnSection,
} from "./ids";

export interface Story {
  id: number;
  type?: string;
  author?: string | null;
  title: string;
  url?: string | null;
  html?: string | null;
  points?: number | null;
  comments?: number | null;
  /** Seconds. */
  at?: number;
  dead?: boolean;
}

export interface Reply {
  id: number;
  author?: string | null;
  html?: string | null;
  at?: number;
  /** The comment it answers; absent on a comment on the post itself. */
  parent?: number;
  depth: number;
  /** Comments under it, at any depth. */
  below: number;
}

/** `text` alone: `markdown` is for editing, and would store it all twice. */
function body(html?: string | null): RichText {
  const text = html ? hnHtmlToMarkdown(html) : "";
  return text ? { text } : {};
}

function author(name?: string | null): AuthorRef {
  const username = name || "[deleted]";
  return { id: hnId("user", username), username, handle: username };
}

function route(kind: Route["kind"], id: string): Route {
  return { source: "hn", instance: HN_INSTANCE, kind, params: { id } };
}

/** Every post lives on the front page: it can be on several lists at once. */
const HOME: CommunityRef = { ...HN_HOME, nsfw: false };

// --- Stories ------------------------------------------------------------------

export function storyOfHit(hit: AlgoliaHit): Story | null {
  const id = Number(hit.objectID);
  if (!id || !hit.title) return null;
  return {
    id,
    type: hit._tags?.find((t) => t === "job" || t === "poll"),
    author: hit.author,
    title: hit.title,
    url: hit.url,
    html: hit.story_text,
    points: hit.points,
    comments: hit.num_comments,
    at: hit.created_at_i,
  };
}

export function storyOfItem(item: FirebaseItem | null): Story | null {
  if (!item?.title || item.deleted) return null;
  return {
    id: item.id,
    type: item.type,
    author: item.by,
    title: item.title,
    url: item.url,
    html: item.text,
    points: item.score,
    comments: item.descendants,
    at: item.time,
    dead: item.dead,
  };
}

function kindOf(s: Story): NonNullable<HnExt["story"]> {
  if (s.type === "job" || s.type === "poll") return s.type;
  if (/^Show HN\b/i.test(s.title)) return "show";
  return s.url ? "link" : "ask";
}

export function toPost(s: Story): Post {
  const id = hnId("post", s.id);
  const story = kindOf(s);
  const url = s.url || undefined;
  return {
    id,
    dedupKey: dedupKey(hnItemUrl(s.id)),
    source: "hn",
    instance: HN_INSTANCE,
    title: s.title,
    author: author(s.author),
    community: HOME,
    createdAt: (s.at ?? 0) * 1000,
    score: s.points ?? 0,
    // Job ads can't be voted on; the 1 the API gives them means nothing.
    scoreHidden: story === "job",
    userVote: Vote.None,
    commentCount: s.comments ?? 0,
    saved: false,
    isNSFW: false,
    isSpoiler: false,
    isStickied: false,
    canModerate: false,
    isRemoved: !!s.dead,
    interactionStatus: null,
    body: body(s.html),
    media: url ? [{ kind: "link", url, isNSFW: false }] : [],
    externalLink: url,
    permalinkRoute: route("post", String(s.id)),
    ...(story === "job" ? { flair: { text: "Job" } } : null),
    ext: { source: "hn", story },
  };
}

// --- Comments -----------------------------------------------------------------

export function toComment(
  r: Reply,
  postId: JanusId,
  /** Who posted the story, to mark their comments. */
  op?: string | null,
): Comment {
  const id = hnId("comment", r.id);
  return {
    id,
    dedupKey: dedupKey(hnItemUrl(r.id)),
    source: "hn",
    instance: HN_INSTANCE,
    postId,
    parentId: r.parent ? hnId("comment", r.parent) : undefined,
    author: author(r.author),
    body: r.html ? body(r.html) : { text: "[deleted]" },
    createdAt: (r.at ?? 0) * 1000,
    score: 0,
    // Only its author sees a comment's points.
    scoreHidden: true,
    userVote: Vote.None,
    saved: false,
    isOP: !!op && r.author === op,
    isStickied: false,
    distinguished: null,
    depth: r.depth,
    childCount: r.below,
    permalinkRoute: route("post", String(r.id)),
    ext: { source: "hn" },
  };
}

/**
 * A thread, or part of one, as replies in reading order. A deleted comment
 * stays as a stub while something hangs under it; with nothing there it goes.
 */
export function flattenTree(
  children: readonly AlgoliaItem[],
  depth = 0,
  parent?: number,
  /** Order siblings by this, at every level, rather than as they come. */
  order?: (a: AlgoliaItem, b: AlgoliaItem) => number,
): Reply[] {
  const out: Reply[] = [];
  const sorted = (items: readonly AlgoliaItem[]) =>
    order ? [...items].sort(order) : items;
  // Iterative: a long argument can nest deeper than Hermes likes to recurse.
  const stack = sorted(children)
    .map((item) => ({ item, depth, parent }))
    .reverse();
  /** Where each comment on the way down to here sits in `out`. */
  const path: number[] = [];
  while (stack.length) {
    const at = stack.pop()!;
    const { item } = at;
    const kids = sorted(item.children ?? []);
    path.length = at.depth - depth;
    if (item.type && item.type !== "comment") continue;
    if (!item.text && !kids.length) continue;
    for (const i of path) out[i].below += 1;
    path.push(out.length);
    out.push({
      id: item.id,
      author: item.text ? item.author : null,
      html: item.text,
      at: item.created_at_i,
      parent: at.parent,
      depth: at.depth,
      below: 0,
    });
    for (let i = kids.length - 1; i >= 0; i--)
      stack.push({ item: kids[i], depth: at.depth + 1, parent: item.id });
  }
  return out;
}

/** A comment found by search or on a profile, with the story it's on. */
export function commentOfHit(hit: AlgoliaHit): Comment | null {
  const id = Number(hit.objectID);
  if (!id || !hit.comment_text || !hit.story_id) return null;
  const onStory = !hit.parent_id || hit.parent_id === hit.story_id;
  return {
    ...toComment(
      {
        id,
        author: hit.author,
        html: hit.comment_text,
        at: hit.created_at_i,
        parent: onStory ? undefined : hit.parent_id!,
        depth: 0,
        below: 0,
      },
      hnId("post", hit.story_id),
    ),
    context: { community: HOME, postTitle: hit.story_title || undefined },
  };
}

// --- Sections and people --------------------------------------------------------

export function toCommunity(s: HnSection): Community {
  const id = hnId("community", s.id);
  return {
    id,
    dedupKey: dedupKey(hnSectionUrl(s.id)),
    source: "hn",
    instance: HN_INSTANCE,
    name: s.id,
    handle: s.handle,
    title: s.label,
    description: { markdown: s.about, text: s.about },
    subscriberCount: 0,
    subscription: "none",
    isNSFW: false,
    isModerator: false,
    postingRestrictedToMods: false,
    permalinkRoute: route("community", s.id),
    ext: { source: "hn" },
  };
}

/** Every section, in the site's order: they're known without asking. */
export const HN_COMMUNITIES: readonly Community[] =
  HN_SECTIONS.map(toCommunity);

export function toUser(u: FirebaseUser): User {
  return {
    id: hnId("user", u.id),
    dedupKey: dedupKey(hnUserUrl(u.id)),
    source: "hn",
    instance: HN_INSTANCE,
    username: u.id,
    handle: u.id,
    bio: body(u.about),
    createdAt: (u.created ?? 0) * 1000,
    isBot: false,
    isAdmin: false,
    postScore: u.karma,
    ext: { source: "hn" },
  };
}
