/**
 * Pure mappers: Lemmy v3 API views (PostView / CommentView / CommunityView /
 * PersonView) -> Janus unified domain model. No network — fully unit-testable.
 *
 * Federation notes:
 *  - canonical JanusId is keyed on the HOME instance we fetched from; the
 *    federation-stable dedupKey is the object's `ap_id`.
 *  - handles are instance-qualified for remote actors (Voyager's rule):
 *    local ? name : `name@<host-of-ap_id>`.
 *  - the comment tree comes from the dotted `path` ("0.parent.id"): depth =
 *    segments - 2, parent = the second-to-last segment (none => top-level).
 */

import {
  buildId,
  dedupKey,
  type JanusId,
  type EntityKind,
} from "../../core/ids";
import { isPictrsUrl, pictrsSized } from "../../core/mediaRenditions";
import { toVote } from "../../core/vote";
import type {
  Post,
  Comment,
  Community,
  User,
  RichText,
  AuthorRef,
  CommunityRef,
  MediaItem,
  OpenGraphData,
  Route,
} from "../../core/model";
import type { SubscribedState } from "../../core/capabilities";

export const LEMMY_SOURCE = "lemmy" as const;

export function lid(
  instance: string,
  kind: EntityKind,
  nativeId: string | number,
): JanusId {
  return buildId({
    source: LEMMY_SOURCE,
    instance,
    kind,
    nativeId: String(nativeId),
  });
}

/** Host portion of an ActivityPub actor/object id ("https://lemmy.ml/c/x" -> "lemmy.ml"). */
export function hostOf(apId: string): string {
  try {
    return new URL(apId).host;
  } catch {
    return "";
  }
}

/** local ? name : name@host (Voyager's Handle rule for federated actors). */
export function handle(name: string, local: boolean, apId: string): string {
  if (local) return name;
  const host = hostOf(apId);
  return host ? `${name}@${host}` : name;
}

/** Lemmy publishes ISO timestamps, sometimes WITHOUT a trailing Z (UTC). */
export function lemmyTime(iso?: string | null): number {
  if (!iso) return 0;
  const normalized = /[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : `${iso}Z`;
  const ms = Date.parse(normalized);
  return Number.isNaN(ms) ? 0 : ms;
}

export function subscribedState(s: string | undefined): SubscribedState {
  if (s === "Subscribed") return "subscribed";
  if (s === "Pending") return "pending";
  return "none";
}

/**
 * An icon, avatar or banner at the size it's drawn. Lemmy hands out the file
 * as it was uploaded, up to most of a megabyte for a community icon, and
 * every feed row has one. The largest avatar is 72pt, on a profile.
 */
export function drawnImage(url?: string | null, px = 256): string | undefined {
  if (!url) return undefined;
  return isPictrsUrl(url) ? pictrsSized(url, px) : url;
}

export function markdown(content?: string | null): RichText {
  if (!content) return {};
  return { markdown: content, text: content };
}

/**
 * A comment's text. Lemmy blanks what a moderator removed or the author
 * deleted and says so in a flag; the rest of the app knows the markers
 * Reddit puts in the text itself. An admin still gets the words.
 */
export function commentBody(c: any): RichText {
  if (c.content) return markdown(c.content);
  return markdown(c.removed ? "[removed]" : c.deleted ? "[deleted]" : "");
}

function authorRef(instance: string, person: any): AuthorRef {
  return {
    id: lid(instance, "user", person.id),
    username: person.name,
    handle: handle(person.name, !!person.local, person.actor_id ?? ""),
    avatarUrl: drawnImage(person.avatar),
  };
}

function communityRef(instance: string, community: any): CommunityRef {
  return {
    id: lid(instance, "community", community.id),
    name: community.name,
    handle: handle(community.name, !!community.local, community.actor_id ?? ""),
    icon: drawnImage(community.icon),
    ...(typeof community.nsfw === "boolean" && { nsfw: community.nsfw }),
  };
}

/**
 * `details` is the PostView's `image_details` — it sits beside `post`, not
 * inside it — and describes the image at `details.link`: the thumbnail, which
 * for an image post is the image itself.
 */
function postMedia(
  post: any,
  details?: { link?: string; width?: number; height?: number },
): {
  media: MediaItem[];
  thumbnail?: MediaItem;
  externalLink?: string;
} {
  const url: string | undefined = post.url;
  if (!url) return { media: [] };
  const isNSFW = !!post.nsfw;
  const alt = String(post.alt_text ?? "").trim() || undefined;
  const { width, height } = details ?? {};
  // A thumbnail keeps the original's shape, so the ratio holds either way;
  // the pixel size only when it was measured on the original.
  const aspectRatio = width && height ? width / height : undefined;
  const sized = !!aspectRatio && details?.link === url;
  // Direct video links play natively (webm is excluded: iOS AVPlayer can't
  // decode it, so it stays a click-through link). .gifv is an mp4 in disguise.
  const isVideo =
    (post.url_content_type &&
      String(post.url_content_type).startsWith("video/") &&
      !/webm/i.test(String(post.url_content_type))) ||
    /\.(mp4|mov|m3u8|gifv)(\?|$)/i.test(url);
  if (isVideo) {
    const item: MediaItem = {
      kind: "video",
      url: url.replace(/\.gifv(\?|$)/i, ".mp4$1"),
      hlsUrl: /\.m3u8(\?|$)/i.test(url) ? url : undefined,
      thumbnailUrl: post.thumbnail_url || undefined,
      aspectRatio,
      isGif: /\.gifv(\?|$)/i.test(url) || undefined,
      alt,
      isNSFW,
    };
    return { media: [item], thumbnail: item };
  }
  const isImage =
    (post.url_content_type &&
      String(post.url_content_type).startsWith("image/")) ||
    /\.(jpe?g|png|gif|webp|bmp)$/i.test(url);
  if (isImage) {
    const item: MediaItem = {
      kind: "image",
      url,
      thumbnailUrl: post.thumbnail_url || undefined,
      width: sized ? width : undefined,
      height: sized ? height : undefined,
      aspectRatio,
      alt,
      isNSFW,
    };
    return { media: [item], thumbnail: item };
  }
  const link: MediaItem = {
    kind: "link",
    url,
    thumbnailUrl: post.thumbnail_url || undefined,
    isNSFW,
  };
  return {
    media: [link],
    thumbnail: post.thumbnail_url ? link : undefined,
    externalLink: url,
  };
}

/**
 * Page titles that are a bot check, a login wall or an error: what the site
 * told the instance's crawler instead of what the page is.
 */
const NOT_A_TITLE = new RegExp(
  `^(?:${[
    "[-–|]?\\s*youtube",
    "just a moment\\b.*",
    "attention required.*",
    "access (?:denied|to this page)\\b.*",
    "error(?::? the request .*| ?\\d{3}\\b.*)?",
    "(?:[45]\\d\\d\\b[-:|\\s]*)?(?:forbidden|(?:page )?not found)?",
    "oh noes!?",
    "are you a robot.*",
    "robot check",
    "(?:verify|verifying|making sure) you(?:'re| are)\\b.*",
    "checking your browser.*",
    "(?:vercel )?security check.*",
    "client challenge",
    "(?:please wait|loading|redirecting)\\W*",
    "(?:log|sign)[ -]?in\\b.*",
    "untitled(?: document)?",
  ].join("|")})$`,
  "i",
);

const oneLine = (s: unknown): string =>
  typeof s === "string" ? s.replace(/\s+/g, " ").trim() : "";
/** Letters and digits only, for telling two titles apart by what they say. */
const gist = (s: string): string =>
  s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * Two titles that say the same: equal but for punctuation or a site's name
 * on the end ("… | Fortune"), or one the other cut short.
 */
function sameTitle(a: string, b: string): boolean {
  const bare = (s: string) => gist(s.replace(/\s[|·–—-]\s[^|·–—]{1,40}$/, ""));
  if (gist(a) === gist(b) || bare(a) === gist(b) || gist(a) === bare(b))
    return true;
  const [short, long] = [gist(a), gist(b)].sort((x, y) => x.length - y.length);
  return short.length >= 20 && long.startsWith(short);
}

/**
 * What the linked page says it is, for the article card. The title is left
 * out when the post already says it, which most do. Undefined when the page
 * said nothing usable. No image: Lemmy's is the full-size original, and the
 * link item's thumbnail already draws a small copy.
 */
function linkPreview(post: any): OpenGraphData | undefined {
  const title = oneLine(post.embed_title);
  // The description comes off the same page: junk with a junk title.
  if (title && NOT_A_TITLE.test(title)) return undefined;
  const description = oneLine(post.embed_description);
  const og: OpenGraphData = {};
  if (title && !sameTitle(title, oneLine(post.name))) og.title = title;
  if (
    description &&
    !sameTitle(description, title) &&
    !sameTitle(description, oneLine(post.name))
  )
    og.description = description;
  return og.title || og.description ? og : undefined;
}

function postRoute(instance: string, id: number): Route {
  return {
    source: LEMMY_SOURCE,
    instance,
    kind: "post",
    params: { id: String(id) },
  };
}

export function mapLemmyPost(
  pv: any,
  instance: string,
  canModerate = false,
): Post {
  const post = pv.post;
  const { media, thumbnail, externalLink } = postMedia(post, pv.image_details);
  const ups = pv.counts?.upvotes ?? 0;
  const votes = ups + (pv.counts?.downvotes ?? 0);
  return {
    id: lid(instance, "post", post.id),
    dedupKey: dedupKey(post.ap_id),
    source: "lemmy",
    instance,
    title: post.name,
    author: authorRef(instance, pv.creator),
    community: communityRef(instance, pv.community),
    createdAt: lemmyTime(post.published),
    editedAt: post.updated ? lemmyTime(post.updated) : undefined,
    score: pv.counts?.score ?? 0,
    scoreHidden: false, // Lemmy has no hide-score
    upvoteRatio: votes > 0 ? ups / votes : undefined,
    userVote: toVote(pv.my_vote),
    commentCount: pv.counts?.comments ?? 0,
    saved: !!pv.saved,
    isNSFW: !!post.nsfw,
    isSpoiler: false,
    isStickied: !!post.featured_community || !!post.featured_local,
    canModerate,
    isRemoved: !!post.removed,
    interactionStatus: post.locked ? "locked" : null,
    body: markdown(post.body),
    media,
    externalLink,
    openGraph: externalLink ? linkPreview(post) : undefined,
    thumbnail,
    permalinkRoute: postRoute(instance, post.id),
    ext: {
      source: "lemmy",
      apId: post.ap_id,
      local: !!post.local,
      featuredLocal: !!post.featured_local,
      featuredCommunity: !!post.featured_community,
      read: !!pv.read,
    },
  };
}

/** Parse Lemmy's dotted comment path. path[0] is always "0" (the post root). */
export function parsePath(path: string): {
  depth: number;
  parentNativeId?: string;
} {
  const segs = path.split(".");
  const depth = Math.max(0, segs.length - 2);
  const parentNativeId = segs.length > 2 ? segs[segs.length - 2] : undefined;
  return { depth, parentNativeId };
}

export function mapLemmyComment(
  cv: any,
  postId: JanusId,
  instance: string,
): Comment {
  const c = cv.comment;
  const { depth, parentNativeId } = parsePath(c.path);
  const isOP = cv.post && c.creator_id === cv.post.creator_id;
  return {
    id: lid(instance, "comment", c.id),
    dedupKey: dedupKey(c.ap_id),
    source: "lemmy",
    instance,
    postId,
    parentId: parentNativeId
      ? lid(instance, "comment", parentNativeId)
      : undefined,
    author: authorRef(instance, cv.creator),
    body: commentBody(c),
    createdAt: lemmyTime(c.published),
    editedAt: c.updated ? lemmyTime(c.updated) : undefined,
    score: cv.counts?.score ?? 0,
    scoreHidden: false,
    userVote: toVote(cv.my_vote),
    saved: !!cv.saved,
    isOP: !!isOP,
    isStickied: false,
    distinguished: c.distinguished ? "moderator" : null,
    depth,
    childCount: cv.counts?.child_count ?? 0,
    permalinkRoute: {
      source: LEMMY_SOURCE,
      instance,
      kind: "post",
      params: { id: String(c.post_id) },
    },
    // Out-of-thread context for profile/saved listings; the CommentView from
    // /user carries the post and community alongside each comment.
    context: cv.community
      ? {
          community: communityRef(instance, cv.community),
          postTitle: cv.post?.name || undefined,
          postNSFW: cv.post?.nsfw,
        }
      : undefined,
    ext: { source: "lemmy", apId: c.ap_id, local: !!c.local },
  };
}

/**
 * True for a Lemmy-style community (actor path `/c/name`, also used by
 * PieFed) or an Mbin/Kbin magazine (`/m/name`). Lemmy's search also returns
 * other fediverse "groups" it has seen — PeerTube channels
 * (`/video-channels/…`), Friendica forums (`/profile/…`) — which can't be
 * browsed or posted to like a community, so callers drop them.
 */
export function isThreadiverseCommunity(cv: any): boolean {
  const actor: unknown = (cv?.community ?? cv)?.actor_id;
  if (typeof actor !== "string" || !actor) return true; // nothing to judge by
  // Regex rather than `new URL().pathname` (not implemented on RN's URL).
  return /^https?:\/\/[^/]+\/[cm]\/[^/?#]+\/?(?:[?#].*)?$/i.test(actor);
}

export function mapLemmyCommunity(cv: any, instance: string): Community {
  const c = cv.community ?? cv;
  return {
    id: lid(instance, "community", c.id),
    dedupKey: dedupKey(c.actor_id),
    source: "lemmy",
    instance,
    name: c.name,
    handle: handle(c.name, !!c.local, c.actor_id ?? ""),
    title: c.title || undefined,
    description: markdown(c.description),
    icon: drawnImage(c.icon),
    banner: drawnImage(c.banner, 1080),
    subscriberCount: cv.counts?.subscribers ?? 0,
    localSubscriberCount: cv.counts?.subscribers_local,
    subscription: subscribedState(cv.subscribed),
    isNSFW: !!c.nsfw,
    isModerator: false,
    postingRestrictedToMods: !!c.posting_restricted_to_mods,
    permalinkRoute: {
      source: LEMMY_SOURCE,
      instance,
      kind: "community",
      params: { id: String(c.id) },
    },
    ext: { source: "lemmy", apId: c.actor_id, local: !!c.local },
  };
}

export function mapLemmyPerson(pv: any, instance: string): User {
  const p = pv.person ?? pv;
  return {
    id: lid(instance, "user", p.id),
    dedupKey: dedupKey(p.actor_id),
    source: "lemmy",
    instance,
    username: p.name,
    handle: handle(p.name, !!p.local, p.actor_id ?? ""),
    displayName: p.display_name || undefined,
    avatar: drawnImage(p.avatar),
    banner: drawnImage(p.banner, 1080),
    bio: markdown(p.bio),
    createdAt: lemmyTime(p.published),
    isBot: !!p.bot_account,
    isAdmin: !!pv.is_admin,
    postScore: pv.counts?.post_count,
    commentScore: pv.counts?.comment_count,
    ext: { source: "lemmy", apId: p.actor_id, local: !!p.local },
  };
}
