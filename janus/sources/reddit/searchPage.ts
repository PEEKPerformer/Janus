import { decode } from "html-entities";

import type { Post } from "../../core/model";
import { mapPost } from "./mappers/post";

/**
 * Reddit post search without the JSON API. Since Oct 2026 www.reddit.com
 * answers `/search.json` with 403 "blocked by network security" (even for a
 * logged-in session) and old.reddit.com, which still serves it, is going
 * away. Reddit's own site renders search from an HTML partial,
 * `/svc/shreddit/search/?q=…&type=posts` (`/svc/shreddit/r/<sub>/search/`
 * inside a community). It answers signed in or not, so this module reads
 * that page.
 *
 * Each result carries enough for a search row: id, title, permalink,
 * subreddit (+ icon), author, time, votes, comments, NSFW/spoiler and a
 * ~140px thumbnail. There's no body, gallery or video, so these posts are
 * flagged `ext.partial`. Opening one fetches the full post (`getPost`), and
 * the adapter fills them in from `/api/info` while that still works.
 *
 * Parsing is regex over Reddit's markup, anchored on the stable data hooks
 * (`search-post-title-t3_…`, the `data-faceplate-tracking-context` JSON,
 * `search-counter-row`, `search_post_thumbnail`), not on class names. Pure
 * and fixture-tested. When Reddit changes the markup, the result is fewer or
 * no posts, never a crash.
 */

/** The partial's URL for one page of post search. */
export function searchPartialUrl(args: {
  q: string;
  sort?: string;
  timeWindow?: string;
  subreddit?: string;
  cursor?: string;
}): string {
  const qs = new URLSearchParams();
  qs.set("q", args.q);
  qs.set("type", "posts");
  if (args.sort) qs.set("sort", args.sort);
  if (args.timeWindow) qs.set("t", args.timeWindow);
  if (args.cursor) qs.set("cursor", args.cursor);
  const path = args.subreddit
    ? `/svc/shreddit/r/${encodeURIComponent(args.subreddit)}/search/`
    : "/svc/shreddit/search/";
  return `https://www.reddit.com${path}?${qs.toString()}`;
}

interface TrackingContext {
  post?: { id?: string; title?: string; nsfw?: boolean; spoiler?: boolean };
  profile?: { name?: string };
  subreddit?: { id?: string; name?: string; nsfw?: boolean };
}

function contexts(html: string): Map<string, TrackingContext> {
  const out = new Map<string, TrackingContext>();
  for (const m of html.matchAll(/data-faceplate-tracking-context="([^"]*)"/g)) {
    try {
      const ctx = JSON.parse(decode(m[1])) as TrackingContext;
      const id = ctx.post?.id;
      if (id && !out.has(id)) out.set(id, ctx);
    } catch {
      /* one bad blob shouldn't sink the page */
    }
  }
  return out;
}

const attr = (tag: string, name: string): string | undefined => {
  const m = new RegExp(`${name}="([^"]*)"`).exec(tag);
  return m ? decode(m[1]) : undefined;
};

/** A count from the counter row: `<faceplate-number number="2339" …> votes`. */
function counter(segment: string, label: RegExp): number | undefined {
  for (const m of segment.matchAll(
    /<faceplate-number[^>]*number="(\d+)"[^>]*>\s*<\/faceplate-number>\s*([a-z]+)/gi,
  ))
    if (label.test(m[2])) return Number(m[1]);
  return undefined;
}

/** One page of the search partial: its posts, in order, and the next cursor. */
export function parseSearchPartial(html: string): {
  items: Post[];
  cursor?: string;
} {
  const ctx = contexts(html);
  const anchors = [
    ...html.matchAll(/<a[^>]*id="search-post-title-(t3_[a-z0-9]+)"[^>]*>/gi),
  ];
  const items: Post[] = [];
  const seen = new Set<string>();
  anchors.forEach((a, i) => {
    const fullname = a[1].toLowerCase();
    if (seen.has(fullname)) return;
    seen.add(fullname);
    const start = a.index ?? 0;
    const before = html.slice(
      i > 0 ? (anchors[i - 1].index ?? 0) + anchors[i - 1][0].length : 0,
      start,
    );
    const after = html.slice(
      start,
      i + 1 < anchors.length
        ? (anchors[i + 1].index ?? html.length)
        : undefined,
    );
    const c = ctx.get(fullname);
    const permalink = attr(a[0], "href");
    const sub =
      c?.subreddit?.name ?? /^\/r\/([^/]+)\//.exec(permalink ?? "")?.[1];
    if (!sub || !permalink) return;
    const ts = [
      ...before.matchAll(/<faceplate-timeago[^>]*ts="([^"]+)"/g),
    ].pop()?.[1];
    const created = ts ? Date.parse(ts) : NaN;
    const icon = [
      ...before.matchAll(
        /<img[^>]*src="(https:\/\/styles\.redditmedia\.com\/[^"]+)"/g,
      ),
    ].pop()?.[1];
    const thumbTag =
      /<faceplate-img[^>]*data-testid="search_post_thumbnail"[^>]*>/.exec(
        after,
      )?.[0];
    const thumb = thumbTag ? attr(thumbTag, "src") : undefined;
    const title =
      c?.post?.title ??
      decode(
        (
          /<a[^>]*data-testid="post-title-text"[^>]*>([\s\S]*?)<\/a>/.exec(
            after,
          )?.[1] ?? ""
        )
          .replace(/<[^>]+>/g, "")
          .trim(),
      );
    const nsfw = !!c?.post?.nsfw;
    const post = mapPost({
      kind: "t3",
      data: {
        name: fullname,
        id: fullname.slice(3),
        title,
        subreddit: sub,
        subreddit_id: c?.subreddit?.id,
        author: c?.profile?.name ?? "[unknown]",
        created: Number.isFinite(created) ? created / 1000 : 0,
        ups: counter(after, /^votes?$/i) ?? 0,
        num_comments: counter(after, /^comments?$/i) ?? 0,
        over_18: nsfw,
        spoiler: !!c?.post?.spoiler,
        permalink,
        is_self: true,
        sr_detail: icon
          ? { icon_img: decode(icon), over18: !!c?.subreddit?.nsfw }
          : undefined,
      },
    });
    if (thumb && /^https:\/\//.test(thumb)) {
      const still = {
        kind: "image" as const,
        url: thumb,
        thumbnailUrl: thumb,
        isNSFW: nsfw,
      };
      post.media = [still];
      post.thumbnail = still;
    }
    post.ext = { ...post.ext, source: "reddit", partial: true };
    items.push(post);
  });

  const next = /src="(\/svc\/shreddit\/(?:r\/[^/"]+\/)?search\/\?[^"]*)"/g;
  let cursor: string | undefined;
  for (const m of html.matchAll(next)) {
    const c = new URLSearchParams(decode(m[1]).split("?")[1] ?? "").get(
      "cursor",
    );
    if (c) cursor = c;
  }
  return { items, cursor };
}
