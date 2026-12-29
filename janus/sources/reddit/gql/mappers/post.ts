import { encode } from "html-entities";

import type { Post } from "../../../../core/model";
import { mapPost } from "../../mappers/post";
import {
  gqlDistinguished,
  gqlMediaMetadata,
  hasModPermissions,
  isGqlPost,
  parseGqlTimeMs,
} from "./shared";

/**
 * Posts from Reddit's app GraphQL (PostsByIds, a crosspost's root, search
 * and upvoted nodes), as the same Post the JSON route builds.
 *
 * Rather than map Posts a second time, each node is turned back into the
 * raw JSON `t3` data (`preview`, `media.reddit_video`, `gallery_data` +
 * `media_metadata`, `poll_data`, …) and passed through the JSON route's
 * `mapPost`, the same trick shredditPage.ts uses. Media order, thumbnail
 * choice, the external-link rules and flair colours then come from one place
 * and can't drift apart.
 *
 * Verified against the real `mapPost` over the PostsByIds fixtures
 * (spec/feeds.md §5.3). The node fields follow Hydra's formatPost
 * (api/gql/Posts.ts).
 */

/** The still sizes with the JSON preview's widths (108/216/320/640/960/1080). */
const STILL_SIZES = [
  "small",
  "medium",
  "large",
  "xlarge",
  "xxlarge",
  "xxxlarge",
] as const;

/**
 * `mapPost` decode()s titles, poll text and preview and gallery
 * URLs. gql-fed's strings are raw, and decoding a raw URL can mangle it
 * (`&para=` becomes `¶=`), so these are encoded first to come back
 * unchanged. Bodies, `url`, `permalink` and the video URLs aren't decoded,
 * so they stay raw.
 */
const enc = (s: unknown) => (typeof s === "string" ? encode(s) : s);

/** A gql `MediaSource` as a JSON preview size. */
const size = (m: any) =>
  m?.url
    ? {
        url: enc(m.url),
        width: m.dimensions?.width,
        height: m.dimensions?.height,
      }
    : undefined;

/** The JSON timestamp (seconds) of a gql one. */
const seconds = (iso?: string | null) => {
  const ms = parseGqlTimeMs(iso);
  return ms === undefined ? undefined : ms / 1000;
};

/**
 * JSON's `preview.images[0]` from a `still`. A GIF's animation sits in
 * `animated`, which JSON carries as the image's mp4 variant (mapPost then
 * shows a silent looping video).
 */
function preview(media: any): any {
  const still = media?.still;
  const source = size(still?.source);
  if (!source) return undefined;
  const image: any = {
    source,
    // Not in JSON's preview, but the same thing said about the same image.
    alt_text: still.altText ? enc(still.altText) : undefined,
    resolutions: STILL_SIZES.map((k) => size(still[k])).filter(Boolean),
  };
  const mp4 = media?.animated?.mp4_source ?? media?.animated?.mp4_xxxlarge;
  if (mp4?.url) image.variants = { mp4: { source: size(mp4) } };
  return { enabled: true, images: [image] };
}

/** A GIF clip's MP4 is at most this "p" (its shorter side). */
const GIF_MAX_P = 720;

/** A rendition's "p": its shorter side, so a portrait clip isn't held to 720 tall. */
const pOf = (m: any) =>
  Math.min(m?.dimensions?.width ?? 0, m?.dimensions?.height ?? 0);

/**
 * The progressive MP4 for `url`: the largest, as the page route picks it.
 * A GIF clip's is the largest at or below 720p instead (else the
 * smallest): it autoplays muted in a feed cell, where 1080p costs data for
 * nothing. These links expire in hours; the HLS playlist, which lasts
 * about a month, stays in `hlsUrl` either way.
 */
function playbackMp4(media: any, gif: boolean): any {
  const all: any[] = (media.packagedMedia?.playbackMp4s?.permutations ?? [])
    .map((p: any) => p?.source)
    .filter((m: any) => m?.url);
  if (gif) {
    const bySize = [...all].sort((a, b) => pOf(a) - pOf(b));
    return bySize.filter((m) => pOf(m) <= GIF_MAX_P).pop() ?? bySize[0];
  }
  let best: any;
  for (const m of all)
    if (!best || (m.dimensions?.height ?? 0) > (best.dimensions?.height ?? 0))
      best = m;
  return best;
}

/**
 * JSON's `media.reddit_video` from `streaming`: v.redd.it videos, and the
 * copies Reddit transcodes of some redgifs embeds.
 */
function redditVideo(media: any): any {
  const s = media?.streaming;
  if (!s?.hlsUrl) return undefined;
  const best = playbackMp4(media, !!s.isGif);
  return {
    hls_url: s.hlsUrl,
    fallback_url: best?.url ?? media.download?.url ?? undefined,
    dash_url: s.dashUrl,
    width: s.dimensions?.width,
    height: s.dimensions?.height,
    duration: s.duration,
    is_gif: !!s.isGif,
  };
}

const POST_HINT: Record<string, string> = {
  IMAGE: "image",
  GIFVIDEO: "image",
  VIDEO: "hosted:video",
  EMBED: "rich:video",
};

/**
 * JSON's `gallery_data` + `media_metadata`. gql gives each item's original
 * (`i.redd.it`) where JSON gives a `preview.redd.it` copy, with the same six
 * sizes, so packs still pick the 1080 rendition. No animated gallery item
 * was ever seen; a gif mimetype is read the way JSON marks one.
 */
function gallery(node: any): { gallery_data?: any; media_metadata?: any } {
  const items = (node.gallery?.items ?? []).filter(
    (it: any) => it?.media?.url || it?.media?.small?.url,
  );
  if (!items.length) return {};
  const meta: Record<string, any> = {};
  for (const it of items) {
    const a = it.media;
    const id = a.id ?? String(it.id);
    const p = STILL_SIZES.map((k) => a[k])
      .filter((m: any) => m?.url)
      .map((m: any) => ({
        u: enc(m.url),
        x: m.dimensions?.width,
        y: m.dimensions?.height,
      }));
    const isGif =
      a.mimetype === "image/gif" || /\.gif(\?|$)/i.test(a.url ?? "");
    meta[id] = {
      id,
      status: "valid",
      e: isGif ? "AnimatedImage" : "Image",
      m: a.mimetype,
      s: isGif
        ? { gif: enc(a.url), x: a.width, y: a.height }
        : a.url
          ? { u: enc(a.url), x: a.width, y: a.height }
          : undefined,
      p,
    };
  }
  return {
    gallery_data: {
      items: items.map((it: any) => ({
        media_id: it.media.id ?? String(it.id),
        id: Number(it.id) || it.id,
        caption: it.caption ? enc(it.caption) : undefined,
        outbound_url: it.outboundUrl ?? undefined,
      })),
    },
    media_metadata: meta,
  };
}

/**
 * JSON's `poll_data`. gql has no total, so it is the counts' sum; while the
 * poll is open and you haven't voted the counts are null, and the total is
 * left out as unknown (JSON would show a running total there, never 0).
 */
function pollData(poll: any): any {
  const counts = poll.options
    .map((o: any) => o?.voteCount)
    .filter((n: unknown): n is number => typeof n === "number");
  return {
    options: poll.options.map((o: any) => ({
      id: o.id,
      text: enc(o.text ?? ""),
      vote_count: typeof o.voteCount === "number" ? o.voteCount : undefined,
    })),
    total_vote_count: counts.length
      ? counts.reduce((t: number, n: number) => t + n, 0)
      : undefined,
    voting_end_timestamp: poll.votingEndsAt
      ? (parseGqlTimeMs(poll.votingEndsAt) ?? 0)
      : undefined,
    user_selection: poll.selectedOptionId ?? null,
  };
}

/**
 * JSON's `link_flair_*` fields from a gql flair (a post's, or a feed's
 * FlairCell, which has the same shape).
 */
export function rawFlair(flair: any): Record<string, unknown> {
  return {
    link_flair_text: flair?.text ?? null,
    // Text, so mapPost doesn't decode what gql never encoded.
    link_flair_richtext: flair?.richtext ?? "[]",
    link_flair_background_color: flair?.template?.backgroundColor ?? "",
    link_flair_text_color: flair?.textColor
      ? String(flair.textColor).toLowerCase()
      : null,
    link_flair_template_id: flair?.template?.id ?? undefined,
  };
}

/** A post node as the raw JSON `t3` data (the raw_json=1 kind). */
export function gqlPostToRaw(node: any): any {
  const deleted = node.__typename === "DeletedSubredditPost";
  const fullname: string = node.id;
  const id36 = fullname.replace(/^t3_/, "");
  // A profile post's community is the profile (`u_<name>`), as in JSON.
  const community = node.subreddit ?? node.profile;
  const sub: string = community?.name ?? "";
  // A post its author deleted has no permalink.
  const permalink: string = node.permalink ?? `/r/${sub}/comments/${id36}/`;
  const media = node.media;
  const removedBy: string | undefined =
    node.removedByCategory ?? (deleted ? "DELETED" : undefined);
  // JSON fills a removed self post's empty body with "[removed]"; gql sends
  // "" (a content takedown carries Reddit's own text on both).
  let selftext: string = node.content?.markdown ?? "";
  if (deleted) selftext = "[deleted]";
  else if (removedBy && removedBy !== "DELETED" && node.isSelfPost && !selftext)
    selftext = "[removed]";
  const video = redditVideo(media);
  const xRoot = node.crosspostRoot?.post;
  const crossposted = !!xRoot && xRoot.id !== fullname;
  const images = gallery(node);
  const inText = gqlMediaMetadata(node.content?.richtextMedia, id36);

  return {
    name: fullname,
    id: id36,
    title: enc(node.postTitle ?? node.title ?? ""),
    subreddit: sub,
    subreddit_id: community?.id,
    subreddit_name_prefixed: community?.prefixedName,
    sr_detail: community
      ? {
          community_icon: community.styles?.icon ?? "",
          icon_img: community.styles?.legacyIcon?.url ?? "",
          over18:
            typeof community.isNsfw === "boolean"
              ? community.isNsfw
              : undefined,
        }
      : undefined,
    author: deleted ? "[deleted]" : (node.authorInfo?.name ?? "[deleted]"),
    author_fullname: node.authorInfo?.id,
    created: seconds(node.createdAt) ?? 0,
    edited: seconds(node.editedAt) ?? false,
    // Null only on ads.
    ups: node.score ?? 0,
    score: node.score ?? 0,
    upvote_ratio: node.upvoteRatio,
    score_hidden: !!node.isScoreHidden,
    likes:
      node.voteState === "UP" ? true : node.voteState === "DOWN" ? false : null,
    num_comments: node.commentCount ?? 0,
    saved: !!node.isSaved,
    hidden: !!node.isHidden,
    over_18: !!node.isNsfw,
    spoiler: !!node.isSpoiler,
    stickied: !!node.isStickied,
    locked: !!node.isLocked,
    archived: !!node.isArchived,
    // The subreddit's modPermissions only. The post's moderationInfo may be
    // filled in for any signed-in viewer, which would put mod tools on
    // every post.
    can_mod_post: hasModPermissions(node.subreddit?.modPermissions),
    removed_by_category: removedBy ? removedBy.toLowerCase() : null,
    distinguished: gqlDistinguished(node.distinguishedAs),
    is_self: deleted || !!node.isSelfPost,
    // No selftext_html: gql's `content.html` is plain text, and the UI
    // renders the markdown.
    selftext,
    permalink,
    url: node.url ?? `https://www.reddit.com${permalink}`,
    domain: node.domain,
    post_hint: node.gallery?.items?.length
      ? undefined
      : (POST_HINT[media?.typeHint] ??
        (media?.still?.source && !node.isSelfPost ? "link" : undefined)),
    is_gallery: !!node.gallery?.items?.length,
    is_video: media?.typeHint === "VIDEO",
    preview: preview(media),
    media: video ? { reddit_video: video } : undefined,
    ...images,
    ...(inText && {
      media_metadata: { ...inText, ...images.media_metadata },
    }),
    ...rawFlair(node.flair),
    poll_data: node.poll?.options ? pollData(node.poll) : undefined,
    crosspost_parent: crossposted ? xRoot.id : undefined,
    crosspost_parent_list:
      crossposted && isGqlPost(xRoot) ? [gqlPostToRaw(xRoot)] : undefined,
  };
}

export function mapGqlPost(node: any): Post {
  return mapPost({ kind: "t3", data: gqlPostToRaw(node) });
}

/**
 * A post node Janus shows. Ads are ProfilePosts with a `callToAction`
 * ("Shop Now"); every other profile post has the field too, set to null.
 * Feeds drop ads by their cells already; this catches one that slips
 * through to PostsByIds.
 */
export function isShownGqlPost(node: any): boolean {
  return isGqlPost(node) && !node.callToAction;
}

/** The posts in a list of nodes, minus unavailable ones and ads. */
export function mapGqlPostNodes(nodes: unknown[]): Post[] {
  return (nodes ?? []).filter(isShownGqlPost).map(mapGqlPost);
}
