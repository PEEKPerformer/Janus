import { encode } from "html-entities";

import type { Post } from "../../../../core/model";
import { mapPost } from "../../mappers/post";
import { rawFlair } from "./post";
import { parseGqlTimeMs } from "./shared";

/**
 * A post built from a feed's SDUI cells alone, for when PostsByIds can't be
 * used (its hash retired, or Reddit changed its variables) while the feed
 * query still works. PostsByIds is the one query every feed, profile and
 * getPost needs, so this keeps feeds readable through its outage.
 *
 * The cells are what Reddit's app draws a feed row from: the title, the
 * author and when, a flair, one image or a gallery's pages, a video's HLS
 * playlist, a link's thumbnail, the counts. There is no permalink, no body
 * past a preview, and a crosspost's parent isn't there. Like the search
 * page's posts (searchPage.ts) the result is marked `ext.partial`, so
 * opening it fetches the whole post. The raw JSON shape is rebuilt and
 * passed through `mapPost`, as mappers/post.ts does.
 */

const enc = (s: unknown) => (typeof s === "string" ? encode(s) : s);

/** A `CellMediaSource` as a JSON preview size. */
const size = (m: any) =>
  m?.path
    ? { url: enc(m.path), width: m.size?.width, height: m.size?.height }
    : undefined;

/** JSON's `preview.images[0]`: one size, which is also its only rendition. */
function previewOf(m: any): any {
  const source = size(m);
  return source
    ? { enabled: true, images: [{ source, resolutions: [source] }] }
    : undefined;
}

/**
 * `feedSub` is the subreddit a subreddit feed is for: there the metadata
 * line names the author, and every post is in that subreddit. On home,
 * popular, all and multis it names the post's community (`r/x`, or `u/x`
 * for a profile post). Undefined for anything that isn't a post's group.
 */
export function partialPostFromCellGroup(
  group: any,
  feedSub?: string,
): Post | undefined {
  const fullname = group?.groupId;
  if (
    group?.__typename !== "CellGroup" ||
    group.adPayload ||
    typeof fullname !== "string" ||
    !/^t3_[0-9a-z]+$/i.test(fullname)
  )
    return undefined;
  const cells: any[] = Array.isArray(group.cells) ? group.cells : [];
  const cell = (type: string) => cells.find((c) => c?.__typename === type);
  if (cell("AdMetadataCell")) return undefined;

  const meta = cell("MetadataCell");
  const details = /^([ru])\/(.+)$/.exec(meta?.detailsString ?? "");
  const sub =
    feedSub ??
    (details ? (details[1] === "r" ? details[2] : `u_${details[2]}`) : "");
  if (!sub) return undefined;
  const id36 = fullname.slice(3);
  const permalink = `/r/${sub}/comments/${id36}/`;
  const status = new Set<string>(meta?.statusIndicators ?? []);

  const titled = cell("TitleWithThumbnailCell");
  const title = cell("TitleCell")?.title ?? titled?.titleCell?.title ?? "";
  const indicators = new Set<string>(
    cell("IndicatorsCell")?.indicators ??
      titled?.indicatorsCell?.indicators ??
      [],
  );
  const previewText: string | undefined = (
    cell("PreviewTextCell") ?? titled?.previewTextCell
  )?.text;
  const actions = cell("ActionCell");
  const createdMs = parseGqlTimeMs(meta?.createdAt);

  const data: any = {
    name: fullname,
    id: id36,
    title: enc(title),
    subreddit: sub,
    // Without feedSub the metadata icon is the community's; with it, the
    // author's avatar.
    sr_detail:
      !feedSub && details?.[1] === "r" && meta?.iconPath
        ? { community_icon: meta.iconPath }
        : undefined,
    author: (meta?.authorName ?? "").replace(/^u\//, "") || "[unknown]",
    created: createdMs === undefined ? 0 : createdMs / 1000,
    ups: actions?.score ?? 0,
    score_hidden: !!actions?.isScoreHidden,
    likes:
      actions?.voteState === "UP"
        ? true
        : actions?.voteState === "DOWN"
          ? false
          : null,
    num_comments: actions?.commentCount ?? 0,
    over_18: indicators.has("NSFW"),
    spoiler: indicators.has("SPOILER"),
    stickied: status.has("PINNED"),
    locked: status.has("LOCKED"),
    distinguished: status.has("ADMIN")
      ? "admin"
      : status.has("MOD")
        ? "moderator"
        : null,
    permalink,
    url: `https://www.reddit.com${permalink}`,
    is_self: true,
    ...rawFlair(cell("FlairCell")?.flair),
  };

  const image = cell("ImageCell")?.media;
  const pages = (cell("GalleryCell")?.pages ?? []).filter(
    (p: any) => p?.image?.path,
  );
  const video = cell("LegacyVideoCell");
  const youtube = cell("YoutubeCell");
  // A link post's thumbnail is a LinkCell with the link's address. A self
  // post's is a bare 140 px image (CellMedia), too small to show as media.
  const link = titled?.thumbnail;
  if (image?.path) {
    data.is_self = false;
    data.post_hint = "image";
    data.preview = previewOf(image);
  } else if (pages.length) {
    data.is_self = false;
    data.is_gallery = true;
    const ids = pages.map((_: any, i: number) => `${id36}-${i}`);
    data.gallery_data = {
      items: ids.map((media_id: string, i: number) => ({
        media_id,
        id: i + 1,
      })),
    };
    data.media_metadata = Object.fromEntries(
      pages.map((p: any, i: number) => {
        const s = size(p.image)!;
        const u = { u: s.url, x: s.width, y: s.height };
        return [
          ids[i],
          { id: ids[i], status: "valid", e: "Image", s: u, p: [u] },
        ];
      }),
    );
  } else if (video?.media?.path) {
    data.is_self = false;
    const poster = size(video.preview);
    if (video.type === "HLS") {
      data.post_hint = "hosted:video";
      data.is_video = true;
      data.media = {
        reddit_video: {
          hls_url: video.media.path,
          width: video.media.size?.width,
          height: video.media.size?.height,
          is_gif: !!video.isGif,
        },
      };
      data.preview = previewOf(video.preview);
    } else {
      // A gif: an MP4 of the animation and a still of its first frame,
      // which JSON carries as the preview's mp4 variant.
      data.post_hint = "image";
      data.preview = {
        enabled: true,
        images: [
          {
            source: poster ?? size(video.media),
            resolutions: poster ? [poster] : [],
            variants: { mp4: { source: size(video.media) } },
          },
        ],
      };
    }
  } else if (youtube?.video?.path) {
    // As PostsByIds gives it: an embed, which mapPost shows as its still.
    data.is_self = false;
    data.post_hint = "rich:video";
    data.url = youtube.video.path;
    data.preview = previewOf(youtube.preview);
  } else if (link?.path) {
    data.is_self = false;
    data.post_hint = "link";
    data.url = link.path;
    data.domain = link.domain;
    data.preview = previewOf(link.media);
  } else if (cell("CrossPostCell")) {
    // Only the cell's id: the parent and its media aren't in the feed.
    data.is_self = false;
  }

  const post = mapPost({ kind: "t3", data });
  // The preview is the body's first ~300 characters as plain text, not
  // markdown, so it stays out of `markdown` (an edit would save it).
  post.body = previewText ? { text: previewText } : {};
  post.ext = { ...post.ext, source: "reddit", partial: true };
  return post;
}
