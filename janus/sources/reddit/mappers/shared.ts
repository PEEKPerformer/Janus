/**
 * Shared, pure helpers for mapping raw Reddit `.json` Thing data into the Janus
 * unified domain model. No network, no React Native — so the mappers built on
 * top are fully unit-testable. The media-extraction logic is ported from
 * Hydra's formatImages/formatVideos (minus the network-dependent OpenGraph /
 * RedGifs resolution, which the prototype defers).
 */

import { decode } from "html-entities";

import {
  buildId,
  dedupKey,
  type JanusId,
  type DedupKey,
  type EntityKind,
} from "../../../core/ids";
import { Vote } from "../../../core/vote";
import type {
  RichText,
  AuthorRef,
  CommunityRef,
  Flair,
  MediaItem,
  Route,
} from "../../../core/model";

export const REDDIT_SOURCE = "reddit" as const;
export const REDDIT_INSTANCE = "www.reddit.com";

export function rid(kind: EntityKind, nativeId: string): JanusId {
  return buildId({
    source: REDDIT_SOURCE,
    instance: REDDIT_INSTANCE,
    kind,
    nativeId,
  });
}

/** Reddit has no federation, so the dedup key is just the native fullname. */
export function rkey(fullname: string): DedupKey {
  return dedupKey(fullname);
}

export function richText(
  markdown?: string | null,
  html?: string | null,
): RichText {
  const out: RichText = {};
  if (markdown) {
    out.markdown = markdown;
    out.text = markdown;
  }
  if (html) out.html = decode(html);
  return out;
}

export function authorRef(author: string, flair?: Flair): AuthorRef {
  return {
    id: rid("user", author),
    username: author,
    handle: `u/${author}`,
    ...(flair && { flair }),
  };
}

/** A flair as Reddit sends it, whichever route: a post's or an author's. */
export interface RawFlair {
  text?: string | null;
  /** JSON's list of parts, or the app API's, which is that list as JSON text. */
  richtext?: unknown;
  background?: string | null;
  /** "light" or "dark", in either case. */
  color?: string | null;
}

/**
 * A flair in words. Reddit writes a community's emoji into the text as
 * `:mug:`, beside a list saying which parts are emoji. Janus draws none, so
 * they're left out, unless the flair is nothing else (a team's badge),
 * when their names say it best. Undefined for no flair.
 */
export function flairOf(raw: RawFlair): Flair | undefined {
  if (!raw.text) return undefined;
  // JSON's strings are entity-encoded; the app API's aren't.
  const encoded = typeof raw.richtext !== "string";
  const said = (s: string) => (encoded ? decode(s) : s);
  let parts: any[] = [];
  try {
    const list = encoded ? raw.richtext : JSON.parse(raw.richtext as string);
    if (Array.isArray(list)) parts = list;
  } catch {
    /* the plain text will do */
  }
  const words = (kind: string, key: string) =>
    parts
      .filter((p) => p?.e === kind && typeof p[key] === "string")
      .map((p) => said(p[key]));
  const text =
    words("text", "t").join("").replace(/\s+/g, " ").trim() ||
    words("emoji", "a")
      .map((name) => name.replace(/^:|:$/g, ""))
      .join(" ") ||
    said(raw.text).trim();
  if (!text) return undefined;
  const background = raw.background;
  return {
    text,
    backgroundColor:
      background && background !== "transparent" ? background : undefined,
    textColor: /^light$/i.test(raw.color ?? "") ? "#ffffff" : undefined,
  };
}

export function communityRef(
  subreddit: string,
  icon?: string,
  nsfw?: boolean,
): CommunityRef {
  return {
    id: rid("community", subreddit),
    name: subreddit,
    handle: `r/${subreddit}`,
    icon: icon || undefined,
    ...(nsfw !== undefined && { nsfw }),
  };
}

export function voteFromLikes(likes: boolean | null | undefined): Vote {
  if (likes === true) return Vote.Up;
  if (likes === false) return Vote.Down;
  return Vote.None;
}

export function postRoute(permalink: string): Route {
  return {
    source: REDDIT_SOURCE,
    instance: REDDIT_INSTANCE,
    kind: "post",
    params: { permalink },
  };
}

export function communityRoute(subreddit: string): Route {
  return {
    source: REDDIT_SOURCE,
    instance: REDDIT_INSTANCE,
    kind: "community",
    params: { name: subreddit },
  };
}

export function userRoute(username: string): Route {
  return {
    source: REDDIT_SOURCE,
    instance: REDDIT_INSTANCE,
    kind: "user",
    params: { name: username },
  };
}

export function subredditIcon(srDetail: any): string | undefined {
  if (!srDetail) return undefined;
  const community = srDetail.community_icon as string | undefined;
  if (community) return community.split("?")[0];
  return (srDetail.icon_img as string | undefined) || undefined;
}

/**
 * The subreddit's own NSFW flag from an expanded `sr_detail` (`over18`), or
 * undefined when the listing carried no sr_detail (comment rows, archive).
 */
export function subredditNsfw(srDetail: any): boolean | undefined {
  return typeof srDetail?.over18 === "boolean" ? srDetail.over18 : undefined;
}

export interface ExtractedMedia {
  media: MediaItem[];
  thumbnail?: MediaItem;
  externalLink?: string;
}

/**
 * A v.redd.it playlist by a name Reddit's CDN hasn't cached. It sometimes
 * keeps a 403 for `HLSPlaylist.m3u8`, mostly on a post a few hours old and
 * climbing, and the player then says "you do not have permission". With the
 * dot written `%2E` the path misses that cache and the service in front of
 * the bucket, so the playlist itself answers (after Hydra's
 * toRawHLSPlaylist, which found it). It takes no query, and the name still
 * ends in "m3u8", which is how expo-video knows HLS.
 */
export function rawPlaylist<T extends string | undefined>(url: T): T {
  return url?.replace(
    /^(https:\/\/v\.redd\.it\/\w+\/)HLSPlaylist\.m3u8.*$/,
    "$1HLSPlaylist%2Em3u8",
  ) as T;
}

const httpUrl = (url: unknown): string | undefined =>
  typeof url === "string" && /^https?:\/\/\S+$/i.test(url.trim())
    ? url.trim()
    : undefined;

/** Reddit's image hosts, whose URLs may have no file extension. */
const REDDIT_IMAGE_HOST =
  /^https:\/\/(?:cf\.)?(?:i|preview|media)\.redd\.it\//i;

/**
 * Where a link post on reddit.com or redd.it leads, when that's somewhere
 * else on Reddit: another thread, a community, a wiki page, a share link.
 * Not the post itself, which every self post, gallery and poll "links" to,
 * nor a media host.
 */
function redditLink(url: string, postId: unknown): string | undefined {
  const m = /^https?:\/\/(?:(?:[a-z]+\.)?reddit\.com|redd\.it)\/([^?#]+)/i.exec(
    url,
  );
  if (!m) return undefined;
  const own = String(postId ?? "").replace(/^t3_/, "");
  return own && m[1].split("/").includes(own) ? undefined : url;
}

/** Pure subset of Hydra's formatImages/formatVideos producing unified MediaItem[]. */
export function extractMedia(data: any): ExtractedMedia {
  const isNSFW = !!data.over_18;
  const media: MediaItem[] = [];

  // Reddit-hosted video (HLS).
  const redditVideo =
    data.media?.reddit_video ?? data.secure_media?.reddit_video;
  if (redditVideo?.hls_url) {
    media.push({
      kind: "video",
      url: redditVideo.fallback_url ?? rawPlaylist(redditVideo.hls_url),
      hlsUrl: rawPlaylist(redditVideo.hls_url),
      width: redditVideo.width,
      height: redditVideo.height,
      isGif: !!redditVideo.is_gif || undefined,
      isNSFW,
    });
  }

  // GIF / RedGifs / gifv embeds surface a playable rendition here even when
  // media.reddit_video is absent (rich:video links and video crossposts).
  const rvp = data.preview?.reddit_video_preview;
  if (media.length === 0 && (rvp?.hls_url || rvp?.fallback_url)) {
    media.push({
      kind: "video",
      url: rvp.fallback_url ?? rawPlaylist(rvp.hls_url),
      hlsUrl: rawPlaylist(rvp.hls_url),
      width: rvp.width,
      height: rvp.height,
      isGif: !!rvp.is_gif || undefined,
      isNSFW,
    });
  }
  const videoItem = media.find((m) => m.kind === "video");

  // Single preview image.
  const previewImages = data.preview?.images;
  const fromText = data.is_self ? { fromText: true as const } : {};
  if (previewImages?.length) {
    for (const img of previewImages) {
      const variants = (img.resolutions ?? []).map((r: any) => ({
        uri: decode(r.url),
        width: r.width,
        height: r.height,
      }));
      const alt = img.alt_text ? { alt: decode(img.alt_text) } : {};
      const source = img.source
        ? {
            uri: decode(img.source.url),
            width: img.source.width,
            height: img.source.height,
          }
        : variants[variants.length - 1];
      // GIF posts: preview.source is a STILL — the animation lives in the mp4
      // variant. Surface that as a silent looping video so gifs actually move.
      const animatedMp4 = img.variants?.mp4?.source?.url;
      if (animatedMp4 && !videoItem) {
        media.push({
          kind: "video",
          url: decode(animatedMp4),
          width: img.variants.mp4.source.width,
          height: img.variants.mp4.source.height,
          aspectRatio:
            img.variants.mp4.source.width && img.variants.mp4.source.height
              ? img.variants.mp4.source.width / img.variants.mp4.source.height
              : undefined,
          thumbnailUrl: variants[0]?.uri ?? source?.uri,
          // Poster-still renditions, so grids can pick a sharp size.
          variants: variants.length ? variants : undefined,
          isGif: true,
          isNSFW,
          ...alt,
          ...fromText,
        });
        continue;
      }
      if (!source) continue;
      // A video post's preview is its poster, not a second medium — folding it
      // in (instead of pushing an image) keeps the reel from showing a frozen
      // duplicate slide next to every video.
      if (videoItem) {
        if (!videoItem.thumbnailUrl)
          videoItem.thumbnailUrl = variants[0]?.uri ?? source.uri;
        // Poster-still renditions (thumbnailUrl stays the smallest for packs).
        if (!videoItem.variants && variants.length)
          videoItem.variants = variants;
        if (!videoItem.aspectRatio && source.width && source.height)
          videoItem.aspectRatio = source.width / source.height;
        Object.assign(videoItem, alt);
        continue;
      }
      media.push({
        kind: "image",
        url: source.uri,
        width: source.width,
        height: source.height,
        aspectRatio:
          source.width && source.height
            ? source.width / source.height
            : undefined,
        thumbnailUrl: variants[0]?.uri,
        variants,
        isNSFW,
        ...alt,
        ...fromText,
      });
    }
  }

  // Gallery: gallery_data's items, in order, each with its asset in
  // media_metadata (which also lists pictures inside the text). A picture
  // that failed or is still processing has no sizes and no source.
  const galleryItems = data.gallery_data?.items;
  if (galleryItems?.length && data.media_metadata) {
    for (const item of galleryItems) {
      const m = data.media_metadata[item?.media_id];
      if (!m) continue;
      const caption = item.caption ? decode(item.caption).trim() : "";
      const linkUrl = httpUrl(item.outbound_url);
      const said = {
        ...(caption && { caption }),
        ...(linkUrl && { linkUrl }),
      };
      const sizes = (m.p ?? []).map((p: any) => ({
        uri: decode(p.u),
        width: p.x,
        height: p.y,
      }));
      // Animated gallery entries carry s.gif/s.mp4 instead of s.u — use the
      // gif rendition so every image surface (expo-image animates gifs) plays
      // it, rather than degrading to a static thumbnail.
      if (m.s?.gif) {
        media.push({
          kind: "gallery",
          url: decode(m.s.gif),
          width: m.s.x,
          height: m.s.y,
          aspectRatio: m.s.x && m.s.y ? m.s.x / m.s.y : undefined,
          thumbnailUrl: sizes[0]?.uri,
          variants: sizes,
          isGif: true,
          isNSFW,
          ...said,
        });
        continue;
      }
      const src = m.s?.u
        ? { uri: decode(m.s.u), width: m.s.x, height: m.s.y }
        : sizes[sizes.length - 1];
      if (!src) continue;
      media.push({
        kind: "gallery",
        url: src.uri,
        width: src.width,
        height: src.height,
        aspectRatio:
          src.width && src.height ? src.width / src.height : undefined,
        thumbnailUrl: sizes[0]?.uri,
        variants: sizes,
        isNSFW,
        ...said,
      });
    }
  }

  // Direct media link with no preview payload (older posts, some hosts):
  // .gifv is imgur's html wrapper around an mp4 at the same path.
  const directUrl: string | undefined = data.url;
  if (
    media.length === 0 &&
    typeof directUrl === "string" &&
    /^https?:\/\//.test(directUrl)
  ) {
    if (/\.gifv(\?|$)/i.test(directUrl)) {
      media.push({
        kind: "video",
        url: directUrl.replace(/\.gifv/i, ".mp4"),
        isGif: true,
        isNSFW,
      });
    } else if (/\.(mp4|mov)(\?|$)/i.test(directUrl)) {
      media.push({ kind: "video", url: directUrl, isNSFW });
    } else if (/\.m3u8(\?|$)/i.test(directUrl)) {
      media.push({
        kind: "video",
        url: directUrl,
        hlsUrl: rawPlaylist(directUrl),
        isNSFW,
      });
    } else if (
      /\.(gif|jpe?g|png|webp|bmp)(\?|$)/i.test(directUrl) ||
      (data.post_hint === "image" && REDDIT_IMAGE_HOST.test(directUrl))
    ) {
      media.push({ kind: "image", url: directUrl, isNSFW });
    }
  }

  // Crossposted video: the child Thing often has no media of its own — the
  // playable streams live on the parent.
  if (media.length === 0 && data.crosspost_parent_list?.length) {
    const parent = extractMedia(data.crosspost_parent_list[0]);
    media.push(...parent.media.filter((m) => m.kind !== "link"));
  }

  // External link: the page a link post leads to. A link post can ALSO carry
  // a preview image (Reddit attaches one), so this must NOT be gated on "no
  // media": doing so misclassified link-with-preview posts as image posts
  // and hid the link. Direct images, videos, galleries and self posts are
  // excluded so they stay viewable rather than being click-through links.
  // A YouTube or other embed is a link too, whose preview is only a still,
  // unless Reddit made a copy that plays here (some RedGifs).
  let externalLink: string | undefined;
  const url = httpUrl(data.url);
  const isDirectMedia =
    data.post_hint === "image" ||
    data.post_hint === "hosted:video" ||
    (data.post_hint === "rich:video" &&
      media.some((m) => m.kind === "video")) ||
    !!data.is_gallery ||
    (!!url && /\.(jpe?g|png|gif|gifv|webp|bmp|mp4|mov|m3u8)(\?|$)/i.test(url));
  const offSite =
    !!url && !/^https?:\/\/([^/]*\.)?(reddit\.com|redd\.it)\b/i.test(url);
  // Reddit's copy of an embed plays here, but silently: keep the way to the
  // original on the clip itself.
  if (offSite && isDirectMedia && data.post_hint === "rich:video") {
    const copy = media.find((m) => m.kind === "video");
    if (copy) copy.linkUrl = url;
  }
  if (url && !data.is_self && !isDirectMedia) {
    if (offSite) externalLink = url;
    // A crosspost's url is its parent's thread, which it already shows.
    else if (
      !data.crosspost_parent_list?.length &&
      (media.length === 0 || data.post_hint === "link")
    )
      externalLink = redditLink(url, data.name ?? data.id);
    if (externalLink && media.length === 0)
      media.push({ kind: "link", url: externalLink, isNSFW });
  }

  const thumbnail =
    media.find((m) => m.kind === "image" || m.kind === "gallery") ?? media[0];
  return { media, thumbnail, externalLink };
}
