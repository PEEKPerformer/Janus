import type { Post } from "../core/model";
import { federatedAddress } from "./federatedAddress";

/**
 * Cross-network repost collapse — Janus's headline trick. The same news link or
 * image posted to r/news, lemmy.world and lemmy.ml is one *thing*; showing it
 * five times is noise. We fold same-content posts across communities AND
 * networks into a single lead card that carries its "companions" (the other
 * discussions), so you scroll the story once and can still jump into any side's
 * comments.
 *
 * Matching is by normalized content URL (external link, or a hosted media URL),
 * which reliably catches link posts and identical-URL media — the bulk of real
 * cross-posting, especially news. Text/self posts are never collapsed: two
 * self-posts with the same title are genuinely different conversations.
 * (Perceptual image hashing — catching the same picture re-uploaded to each
 * instance — is a future upgrade; URL matching is the honest v1.)
 */

export interface FeedEntry {
  /** The post shown in the feed (first occurrence, preserving feed order). */
  post: Post;
  /** Other posts of the same content in *different* communities, most-discussed first. */
  companions: Post[];
}

// Query params that are tracking/ephemeral and must not split a match.
const DROP_PARAM = /^(utm_|ref$|ref_|si$|share|context$|feature$|s$|t$)/i;
// Hosts whose query string is a per-fetch signing token, not identity.
const MEDIA_HOST =
  /(redd\.it|redditmedia|imgur\.com|redgifs\.com|gfycat|catbox\.moe|pict-rs|\/pictrs\/|files\.catbox)/i;

function isHttp(u?: string | null): u is string {
  return !!u && /^https?:\/\//i.test(u);
}

/**
 * What a Lemmy instance's image proxy is showing. Each instance puts its own
 * address on the same picture (`https://lemmy.ml/api/v3/image_proxy?url=…`).
 */
function unproxied(url: string): string {
  const inner =
    /\/api\/v\d+\/image(?:_proxy|\/proxy)\?(?:[^#]*&)?url=([^&#]+)/i.exec(
      url,
    )?.[1];
  if (!inner) return url;
  try {
    const out = decodeURIComponent(inner);
    return isHttp(out) ? out : url;
  } catch {
    return url;
  }
}

/** Canonicalize a URL so trivially-different links to the same thing match. */
export function normalizeContentUrl(raw: string): string | null {
  const m = /^https?:\/\/([^/?#]+)([^?#]*)(\?[^#]*)?/i.exec(
    unproxied(raw.trim()),
  );
  if (!m) return null;
  const host = m[1].toLowerCase().replace(/^www\./, "");
  const path = m[2].replace(/\/+$/, "");
  let query = "";
  if (m[3] && !MEDIA_HOST.test(host)) {
    const params = new URLSearchParams(m[3].slice(1));
    const keep: [string, string][] = [];
    for (const [k, v] of params) {
      if (!DROP_PARAM.test(k)) keep.push([k, v]);
    }
    keep.sort((a, b) => a[0].localeCompare(b[0]));
    if (keep.length) {
      query = "?" + keep.map(([k, v]) => `${k}=${v}`).join("&");
    }
  }
  return `${host}${path}${query}`;
}

/** The content identity of a post, or null when it shouldn't be collapsed. */
export function contentKey(post: Post): string | null {
  const ext =
    post.externalLink ?? post.media.find((m) => m.kind === "link")?.url;
  if (isHttp(ext)) return normalizeContentUrl(ext);
  const media = post.media.find(
    (m) => m.kind === "image" || m.kind === "gallery" || m.kind === "video",
  );
  if (media) {
    const u = isHttp(media.url) ? media.url : media.hlsUrl;
    if (isHttp(u)) return normalizeContentUrl(u);
  }
  return null; // self / poll / text → never collapsed
}

/**
 * Read through several Lemmy instances, one post arrives once from each, under
 * an id of that instance's own. Not a repost: the same post, the same thread.
 * Keep one copy, where the first of them stood: the one you can vote on, and
 * of those the post's home instance, which has all of its comments.
 *
 * `shown` remembers the copy that was kept, by the post's address, so a later
 * page bringing a better one doesn't swap a row you're looking at. Pass a new
 * map when the list starts over.
 */
export function foldEchoes(
  posts: Post[],
  /** Instances you have an account on, best first. */
  accounts: readonly string[],
  shown: Map<string, string>,
): Post[] {
  const rank = (p: Post): number => {
    const mine = accounts.indexOf(p.instance);
    const home = p.ext.source === "lemmy" && p.ext.local;
    if (mine < 0) return accounts.length + (home ? 1 : 2);
    return home ? 0 : 1 + mine;
  };
  // Only Lemmy federates; a post without an address can't be told from another.
  const canEcho = (p: Post) => p.source === "lemmy" && !!p.dedupKey;
  const kept = new Map<string, Post>();
  let echoes = false;
  for (const p of posts) {
    if (!canEcho(p)) continue;
    const other = kept.get(p.dedupKey);
    if (!other) {
      kept.set(p.dedupKey, p);
      continue;
    }
    echoes = true;
    const before = shown.get(p.dedupKey);
    if (other.id === before) continue;
    if (p.id === before || rank(p) < rank(other)) kept.set(p.dedupKey, p);
  }
  for (const [key, p] of kept) shown.set(key, p.id);
  if (!echoes) return posts;
  const out: Post[] = [];
  for (const p of posts) {
    const copy = canEcho(p) ? kept.get(p.dedupKey) : p;
    if (!copy) continue; // an earlier copy has its place
    if (canEcho(p)) kept.delete(p.dedupKey);
    out.push(copy);
  }
  return out;
}

/** A community's address, the same through whichever instance it's read. */
const communityOf = ({ community: c }: Post): string =>
  federatedAddress(c.id, c.handle, "community") ?? c.id;

/**
 * Fold same-content posts into lead+companions, preserving the feed's order by
 * each group's first occurrence. Companions are the same content in *other*
 * communities (sorted most-discussed first); exact same-community dupes are
 * de-duplicated away silently.
 */
export function collapseCrossposts(posts: Post[]): FeedEntry[] {
  const groups = new Map<string, Post[]>();
  for (const p of posts) {
    const key = contentKey(p);
    if (!key) continue;
    const arr = groups.get(key);
    if (arr) arr.push(p);
    else groups.set(key, [p]);
  }

  const consumed = new Set<string>();
  const out: FeedEntry[] = [];
  for (const post of posts) {
    if (consumed.has(post.id)) continue;
    const key = contentKey(post);
    const group = key ? groups.get(key) : undefined;
    if (!group || group.length <= 1) {
      out.push({ post, companions: [] });
      continue;
    }
    // `post` is this group's lead (first time we reach it in feed order).
    const companions = group
      .filter((g) => g.id !== post.id && communityOf(g) !== communityOf(post))
      .sort((a, b) => b.commentCount - a.commentCount);
    for (const g of group) if (g.id !== post.id) consumed.add(g.id);
    out.push({ post, companions });
  }
  return out;
}
