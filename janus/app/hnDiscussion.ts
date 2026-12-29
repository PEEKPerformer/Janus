import type { SourceAdapter } from "../core/adapter";
import type { Post } from "../core/model";
import { atPriority } from "../core/requestBudget";
import { createIndexedCache } from "./accountCaches";
import { normalizeContentUrl } from "./crosspostCollapse";
import { parseShareUrl } from "./deepLinks";

/**
 * "Discussed on Hacker News": whether the link a Reddit or Lemmy post is about
 * has a thread there. One background request per link, when its post is opened,
 * and the answer is kept: someone reopening the same thread all day asks once.
 */

const HOUR = 60 * 60_000;
/** A thread found stays found; only its comment count ages. */
const FOUND_TTL_MS = 12 * HOUR;
/** News reaches Hacker News within hours, so a miss is asked about again. */
const NONE_TTL_MS = 2 * HOUR;
/** Algolia refuses longer queries. Counted without tracking and the like. */
const MAX_URL = 400;

/** By the address asked about, so it's also a list of links you opened. */
export const HN_DISCUSSION_CACHE = createIndexedCache("janus.hnDiscussion.v1", {
  maxEntries: 200,
  maxAgeMs: 7 * 24 * HOUR,
});

/** Pictures and clips: what's posted here itself, and nobody there links to. */
const MEDIA =
  /\.(?:jpe?g|png|gifv?|webp|avif|mp4|mov|webm|m3u8)(?:[?#]|$)|^https?:\/\/(?:[^/]+\.)?(?:redd\.it|imgur\.com|redgifs\.com|giphy\.com|streamable\.com|catbox\.moe)\//i;

/** The address to ask about, or null for a post that isn't about a link. */
export function discussableUrl(post: Post): string | null {
  // An address marked NSFW is nobody else's business, and never on there.
  if (post.source === "hn" || post.isNSFW) return null;
  const url = (
    post.externalLink ?? post.media.find((m) => m.kind === "link")?.url
  )?.trim();
  const address = url && normalizeContentUrl(url);
  if (!address || address.length > MAX_URL) return null;
  // A link into Reddit, Lemmy or Hacker News is its own discussion.
  if (MEDIA.test(url) || parseShareUrl(url)) return null;
  return url;
}

const asked = new Map<string, Promise<Post | null>>();

interface Answer {
  post: Post | null;
}

function kept(key: string, now: number): Answer | null {
  const hit = HN_DISCUSSION_CACHE.read<Answer>(key, now, FOUND_TTL_MS);
  if (!hit?.fresh) return null;
  return hit.value.post || hit.ageMs <= NONE_TTL_MS ? hit.value : null;
}

/**
 * What an earlier look-up found: the thread, null when there was none, and
 * undefined when it has to be asked (again).
 */
export function knownHnDiscussion(
  post: Post,
  now: number = Date.now(),
): Post | null | undefined {
  const url = discussableUrl(post);
  const key = url && normalizeContentUrl(url);
  return key ? kept(key, now)?.post : null;
}

/**
 * The most-discussed Hacker News thread about `post`'s link, or null. Never
 * throws: a look-up that fails is just not shown, and is tried again the next
 * time the post is opened. `offline`: only what's already known.
 */
export async function findHnDiscussion(
  hn: SourceAdapter,
  post: Post,
  {
    offline = false,
    now = Date.now,
  }: { offline?: boolean; now?: () => number } = {},
): Promise<Post | null> {
  const url = discussableUrl(post);
  const key = url && normalizeContentUrl(url);
  if (!key || !hn.findByUrl) return null;
  const known = kept(key, now());
  if (known || offline) return known?.post ?? null;
  const running = asked.get(key);
  if (running) return running;
  // By the cleaned address: a "utm_source" or an "https" the story was posted
  // without finds nothing, and what's in a share link is nobody's business.
  const ask = atPriority(hn, "background").findByUrl!(key)
    .then((posts) => {
      const same = posts.filter(
        (p) =>
          p.commentCount > 0 &&
          !!p.externalLink &&
          normalizeContentUrl(p.externalLink) === key,
      );
      const best = same.sort((a, b) => b.commentCount - a.commentCount)[0];
      HN_DISCUSSION_CACHE.write<Answer>(key, { post: best ?? null }, now());
      return best ?? null;
    })
    .catch(() => null)
    .finally(() => asked.delete(key));
  asked.set(key, ask);
  return ask;
}
