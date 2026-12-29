import type { Post } from "../core/model";
import type { PostFilters } from "../app/settingsStore";
import { parseId, type JanusId, type SourceKind } from "../core/ids";
import { federatedAddress } from "../app/federatedAddress";
import { HN_HOME } from "../sources/hn/ids";

/**
 * Client-side, source-agnostic feed filtering. Muting a community or user and
 * keyword filters all live here as ONE pure function applied to the merged
 * Reddit+Lemmy pool — so a muted community hides its posts whether they
 * surfaced from Reddit or any Lemmy instance, with identical semantics. This is
 * the unification payoff: no per-source filter forks.
 *
 * Server-side blocks (where an adapter supports them) are a separate concern;
 * this layer guarantees the post never reaches the list regardless.
 */

export interface FilterOptions {
  filters: PostFilters;
  hideNsfw: boolean;
  /**
   * The posts are from a community the user asked for by name, so its own
   * mute doesn't hide them. Every other filter still applies.
   */
  inCommunity?: boolean;
}

/** What the filters look at: a post, or anything that can say as much. */
export type Filterable = Pick<
  Post,
  "title" | "body" | "author" | "community" | "isNSFW"
>;

/** Text a keyword filter is matched against: title + plain body. */
function postText(post: Filterable): string {
  return `${post.title}\n${post.body.text ?? post.body.markdown ?? ""}`.toLowerCase();
}

/**
 * Word characters: any Unicode letter, digit or combining mark, plus `_`.
 * Punctuation is a boundary, including the typographic kind iOS smart
 * punctuation types (’ “ ” — … and CJK punctuation), which a code-unit range
 * like `\u00c0-\uffff` wrongly counted as letters.
 */
const WORD_CHAR = /^[\p{L}\p{N}\p{M}_]$/u;

/**
 * Whole-word containment: `needle` occurs in `haystack` with a non-word
 * character (or the text edge) on both sides. Multi-word needles work —
 * only their outer edges are checked. Avoids \b, which treats every
 * non-ASCII letter as a boundary.
 */
export function containsWord(haystack: string, needle: string): boolean {
  if (!needle) return false;
  let from = 0;
  for (;;) {
    const i = haystack.indexOf(needle, from);
    if (i < 0) return false;
    const before = codePointBefore(haystack, i);
    const after = codePointAt(haystack, i + needle.length);
    const edgeL = !before || !WORD_CHAR.test(before);
    const edgeR = !after || !WORD_CHAR.test(after);
    if (edgeL && edgeR) return true;
    from = i + 1;
  }
}

/** The whole code point starting at `i` ("" past the end). */
function codePointAt(s: string, i: number): string {
  const cp = s.codePointAt(i);
  return cp === undefined ? "" : String.fromCodePoint(cp);
}

/** The whole code point ending just before `i` ("" at the start). */
function codePointBefore(s: string, i: number): string {
  if (i <= 0) return "";
  const lo = s.charCodeAt(i - 1);
  const start =
    i >= 2 && lo >= 0xdc00 && lo <= 0xdfff && /[\ud800-\udbff]/.test(s[i - 2])
      ? i - 2
      : i - 1;
  return codePointAt(s, start);
}

type MuteKind = "community" | "user";

// Moved to the app layer (the AI Lens auto-mute ledger keys people the same
// way); re-exported so existing imports keep working.
export { federatedAddress };

interface MuteIndex {
  communities: Set<string>;
  users: Set<string>;
  communityAddrs: Set<string>;
  userAddrs: Set<string>;
}

// One index per filters object (settings are immutable snapshots), so a feed
// of hundreds of posts doesn't rebuild the sets per post.
const muteIndexCache = new WeakMap<PostFilters, MuteIndex>();

function muteIndex(filters: PostFilters): MuteIndex {
  const hit = muteIndexCache.get(filters);
  if (hit) return hit;
  const labels = filters.mutedLabels ?? {};
  const addrs = (ids: readonly string[], kind: MuteKind) =>
    new Set(
      ids
        .map((id) => federatedAddress(id, labels[id], kind))
        .filter((a): a is string => !!a),
    );
  const idx: MuteIndex = {
    communities: new Set(filters.mutedCommunities),
    users: new Set(filters.mutedUsers),
    communityAddrs: addrs(filters.mutedCommunities, "community"),
    userAddrs: addrs(filters.mutedUsers, "user"),
  };
  muteIndexCache.set(filters, idx);
  return idx;
}

/**
 * The stored mute ids that hide this community/user — its own id, plus any
 * mute of the same federated address made through another instance (S29).
 * Empty = not muted. Lets a screen offer Unmute instead of a second Mute.
 */
export function matchingMuteIds(
  filters: PostFilters,
  kind: MuteKind,
  id: string,
  handle: string | undefined,
): PostFilters["mutedCommunities"] {
  const ids =
    kind === "community" ? filters.mutedCommunities : filters.mutedUsers;
  if (!ids.length) return [];
  const labels = filters.mutedLabels ?? {};
  const addr = federatedAddress(id, handle, kind);
  return ids.filter(
    (m) =>
      m === id || (!!addr && federatedAddress(m, labels[m], kind) === addr),
  );
}

/**
 * Every stored mute that hides `community` when you're in it. Hacker News is
 * muted as one: its posts all say they're from the front page, whichever
 * section you read them in.
 */
export function communityMuteIdsFor(
  filters: PostFilters,
  community: { id: string; handle: string } | null | undefined,
): JanusId[] {
  if (!community) return [];
  const { id, handle } = community.id.startsWith("hn:") ? HN_HOME : community;
  return matchingMuteIds(filters, "community", id, handle);
}

/**
 * Is this person muted (by id, or the same federated address muted through
 * another instance)? Index-backed, so a thread can ask once per comment row.
 */
export function isUserMuted(
  filters: PostFilters,
  id: string,
  handle: string | undefined,
): boolean {
  if (!filters.mutedUsers.length) return false;
  const mutes = muteIndex(filters);
  if (mutes.users.has(id as JanusId)) return true;
  if (!mutes.userAddrs.size) return false;
  const a = federatedAddress(id, handle, "user");
  return !!a && mutes.userAddrs.has(a);
}

/** True if the post should be HIDDEN under the given filters. */
export function isFiltered(post: Filterable, opts: FilterOptions): boolean {
  const { filters, hideNsfw, inCommunity } = opts;
  if (hideNsfw && post.isNSFW) return true;
  const mutes = muteIndex(filters);
  if (!inCommunity && mutes.communities.has(post.community.id)) return true;
  if (mutes.users.has(post.author.id)) return true;
  if (!inCommunity && mutes.communityAddrs.size) {
    const a = federatedAddress(
      post.community.id,
      post.community.handle,
      "community",
    );
    if (a && mutes.communityAddrs.has(a)) return true;
  }
  if (mutes.userAddrs.size) {
    const a = federatedAddress(post.author.id, post.author.handle, "user");
    if (a && mutes.userAddrs.has(a)) return true;
  }
  if (filters.keywords.length) {
    const haystack = postText(post);
    const needles = filters.keywords
      .map((k) => k.trim().toLowerCase())
      .filter(Boolean);
    const hit = filters.wholeWords
      ? needles.some((n) => containsWord(haystack, n))
      : needles.some((n) => haystack.includes(n));
    if (hit) return true;
  }
  return false;
}

export interface MuteDescription {
  /** "r/privacy", "asklemmy@lemmy.ml", "u/spez", or a fallback. */
  title: string;
  source: SourceKind | null;
  /** Origin host, for the fallback subtitle. */
  instance?: string;
}

/**
 * How Settings names a mute. Prefers the handle captured at mute time
 * (`mutedLabels`); without one, Reddit ids still carry the name, while Lemmy
 * ids are numeric — so those read "Community on lemmy.world".
 */
export function describeMute(
  id: string,
  label: string | undefined,
  kind: MuteKind,
): MuteDescription {
  let parts: ReturnType<typeof parseId> | null = null;
  try {
    parts = parseId(id as JanusId);
  } catch {
    parts = null;
  }
  if (!parts) return { title: label || id, source: null };
  const { source, instance, nativeId } = parts;
  const prefix = kind === "community" ? "r/" : "u/";
  if (source === "reddit") {
    const bare = (label || nativeId).replace(/^\/?(r|u)\//i, "");
    return { title: `${prefix}${bare}`, source, instance };
  }
  // One site, so a bare name says it all; the id carries it too.
  if (source === "hn") return { title: label || nativeId, source, instance };
  if (label) {
    const bare = label.replace(/^[!@]/, "").replace(/^\/?(c|u)\//i, "");
    return {
      title: bare.includes("@") ? bare : `${bare}@${instance}`,
      source,
      instance,
    };
  }
  return {
    title: `${kind === "community" ? "Community" : "User"} on ${instance}`,
    source,
    instance,
  };
}

/** Drop every filtered post from a list, preserving order. */
export function filterPosts(posts: Post[], opts: FilterOptions): Post[] {
  return posts.filter((p) => !isFiltered(p, opts));
}
