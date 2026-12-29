/**
 * Parse an incoming share URL (Reddit, Lemmy or Hacker News) into a navigable
 * target. Pure
 * and source-aware so the shell can route a link tapped in another app — or the
 * app's own "open in Janus" — to the right screen across both networks.
 */

import { parseHnUrl, type HnLink } from "../sources/hn/links";

export type DeepLinkTarget =
  | {
      kind: "community";
      source: "reddit";
      name: string;
      /** The link is to its rules or sidebar (`/about/rules`), not its feed. */
      about?: boolean;
    }
  | {
      kind: "community";
      source: "lemmy";
      instance: string;
      name: string;
      handle: string;
    }
  | {
      kind: "post";
      source: "reddit";
      postId: string;
      community?: string;
      /** The comment a permalink points at (base36, no `t1_`). */
      commentId?: string;
    }
  | { kind: "post"; source: "lemmy"; instance: string; postId: string }
  /** Lemmy comment links don't name their post: it has to be looked up. */
  | { kind: "comment"; source: "lemmy"; instance: string; commentId: string }
  /**
   * `/r/<sub>/s/<id>` or `/u/<name>/s/<id>`, what Reddit's own Share button
   * makes, and `/r/<sub>/about/sticky`, a sidebar's "Daily thread". Only
   * Reddit knows which post (or comment) they stand for.
   */
  | { kind: "share"; source: "reddit"; url: string }
  | { kind: "wiki"; source: "reddit"; community: string; page?: string }
  /** `/r/<sub>/search?q=…`, common in stickies and rules. */
  | { kind: "search"; source: "reddit"; community: string; query?: string }
  | { kind: "user"; source: "reddit"; name: string }
  | { kind: "user"; source: "lemmy"; instance: string; name: string }
  /** A news.ycombinator.com page: `link` says which. */
  | { kind: "hn"; source: "hn"; link: HnLink };

const REDDIT_HOSTS = /(^|\.)reddit\.com$/i;
const REDDIT_SHORT_HOST = /^(www\.)?redd\.it$/i;
/**
 * Big sites whose own `/c/`, `/u/` or `/post/` addresses look like Lemmy's.
 * Without this a YouTube channel link waits on a federation lookup before
 * it opens.
 */
const NOT_LEMMY = /(^|\.)(youtube\.com|patreon\.com|medium\.com|tumblr\.com)$/i;
const BASE36 = /^[a-z0-9]+$/i;
const DIGITS = /^\d+$/;

function splitUrl(
  raw: string,
): { host: string; segments: string[]; query: string } | null {
  const m = /^https?:\/\/([^/?#]+)(\/[^?#]*)?(?:\?([^#]*))?/i.exec(raw.trim());
  if (!m) return null;
  const host = m[1].toLowerCase();
  const path = m[2] ?? "";
  const segments = path.split("/").filter(Boolean);
  return { host, segments, query: m[3] ?? "" };
}

/** `…/comments/<post>[/<slug>[/<comment>]]`, from the post id on. */
function redditPost(
  [postId, , commentId]: string[],
  community?: string,
): DeepLinkTarget | null {
  if (!postId || !BASE36.test(postId)) return null;
  return {
    kind: "post",
    source: "reddit",
    postId,
    ...(community ? { community } : null),
    ...(commentId && BASE36.test(commentId) ? { commentId } : null),
  };
}

const shareLink = (path: string): DeepLinkTarget => ({
  kind: "share",
  source: "reddit",
  url: `https://www.reddit.com/${path}`,
});

function parseRedditUrl(
  segments: string[],
  query: string,
): DeepLinkTarget | null {
  const [head, name, view, ...rest] = segments;
  if (head === "comments") return redditPost(segments.slice(1));
  if (head === "gallery") return redditPost([name]);
  if (head === "r" && name) {
    // A profile post's community is `u_<name>`.
    const profile = /^u_(.+)$/i.exec(name)?.[1];
    // Without an id it's a list of comments: the community (or person) it is.
    if (view === "comments" && rest[0]) return redditPost(rest, name);
    if (view === "s" && rest[0]) return shareLink(`r/${name}/s/${rest[0]}`);
    if (view === "about" && rest[0] === "sticky")
      return shareLink(`r/${name}/about/sticky${query ? `?${query}` : ""}`);
    if (profile) return { kind: "user", source: "reddit", name: profile };
    if (view === "wiki" || view === "w")
      return {
        kind: "wiki",
        source: "reddit",
        community: name,
        ...(rest.length ? { page: rest.join("/") } : null),
      };
    if (view === "search") {
      const q = parseQuery(query).q;
      return {
        kind: "search",
        source: "reddit",
        community: name,
        ...(q ? { query: q } : null),
      };
    }
    // Nothing in Janus for these: let the browser have them.
    if (view === "submit") return null;
    return {
      kind: "community",
      source: "reddit",
      name,
      ...(view === "about" && /^(?:rules|sidebar)?$/.test(rest[0] ?? "")
        ? { about: true }
        : null),
    };
  }
  if ((head === "u" || head === "user") && name && name !== "me") {
    if (view === "comments" && rest[0]) return redditPost(rest);
    if (view === "s" && rest[0]) return shareLink(`u/${name}/s/${rest[0]}`);
    // A custom feed, not a person.
    if (view === "m") return null;
    return { kind: "user", source: "reddit", name };
  }
  return null;
}

export function parseShareUrl(raw: string): DeepLinkTarget | null {
  const parsed = splitUrl(raw);
  if (!parsed) return null;
  const { host, segments, query } = parsed;

  const hn = parseHnUrl(raw);
  if (hn) return { kind: "hn", source: "hn", link: hn };
  if (REDDIT_SHORT_HOST.test(host))
    return segments.length === 1 ? redditPost(segments) : null;
  if (REDDIT_HOSTS.test(host)) return parseRedditUrl(segments, query);
  if (NOT_LEMMY.test(host)) return null;

  // Otherwise treat the host as a Lemmy instance.
  const [head, id, sub, subId] = segments;
  if (head === "c" && id) {
    // PieFed's post links hang under the community: /c/<name>/p/<id>/<slug>.
    if (sub === "p" && DIGITS.test(subId ?? ""))
      return { kind: "post", source: "lemmy", instance: host, postId: subId };
    // Anything deeper is some other site's /c/ (a Discourse category).
    if (sub) return null;
    // community may be bare ("tech") or qualified ("tech@other.world").
    const [name, qualified] = id.split("@");
    const instance = qualified || host;
    const handle = qualified ? `${name}@${qualified}` : name;
    return { kind: "community", source: "lemmy", instance, name, handle };
  }
  if (head === "post" && DIGITS.test(id ?? "")) {
    // Lemmy 0.19's own site: /post/<id>/<comment>; PieFed's puts a word in.
    const commentId = sub === "comment" ? subId : sub;
    if (commentId && DIGITS.test(commentId))
      return { kind: "comment", source: "lemmy", instance: host, commentId };
    return { kind: "post", source: "lemmy", instance: host, postId: id };
  }
  if (head === "comment" && DIGITS.test(id ?? ""))
    return { kind: "comment", source: "lemmy", instance: host, commentId: id };
  if (head === "u" && id && !sub) {
    const [name, qualified] = id.split("@");
    return {
      kind: "user",
      source: "lemmy",
      instance: qualified || host,
      name,
    };
  }
  return null;
}

/** Paths people write bare in Reddit posts: `[rules](/r/pics/wiki/rules)`. */
const REDDIT_PATH =
  /^\/(?:r|u|user|comments|gallery|wiki|message|search|submit|subreddits|settings|prefs|media|poll|live)(?:[/?#]|$)/i;

/**
 * A link's destination as someone typed it, made absolute: Reddit paths
 * (`/r/pics`, `u/name`), a community or person on a named Lemmy instance
 * (`/c/name@host`), and addresses without their `https://`. What it can't
 * place comes back unchanged, and opening that says so.
 */
export function absoluteLinkUrl(raw: string): string {
  const url = raw.trim();
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return url;
  if (url.startsWith("//")) return `https:${url}`;
  const lemmy =
    /^\/?([cu])\/([^/@\s]+)@([a-z0-9-]+(?:\.[a-z0-9-]+)+)\/?$/i.exec(url);
  if (lemmy)
    return `https://${lemmy[3].toLowerCase()}/${lemmy[1].toLowerCase()}/${lemmy[2]}`;
  if (REDDIT_PATH.test(url)) return `https://www.reddit.com${url}`;
  if (/^(?:r|u|user)\/[\w-]/i.test(url)) return `https://www.reddit.com/${url}`;
  if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}(?:[/?#:]|$)/i.test(url))
    return `https://${url}`;
  return url;
}

// --- janus:// app links -------------------------------------------------------

/**
 * Where a `janus://` URL points. These come from home-screen quick actions
 * (plugins/SceneDelegate.swift turns a tap into one), notification taps, the
 * share extension's hand-off (`janus://expo-sharing`) and Shortcuts' "Open
 * URL" action — so `xcrun simctl openurl <udid> janus://inbox` exercises
 * the same route a quick action takes.
 */
export type AppLinkTarget =
  | { kind: "compose"; url?: string; text?: string; title?: string }
  | { kind: "inbox" }
  | { kind: "messages" }
  | { kind: "search"; query?: string }
  | { kind: "plane"; pack: boolean }
  | { kind: "notificationSettings" }
  /** The share extension saved a payload; read it via expo-sharing. */
  | { kind: "shared" }
  /** A Reddit/Lemmy web link to open in Janus. */
  | { kind: "web"; url: string }
  /** A tapped inbox notification. */
  | {
      kind: "notification";
      accountId?: string;
      notificationId?: string;
      postId?: string;
      commentId?: string;
      /** DM correspondent (opens the conversation). */
      correspondentId?: string;
      handle?: string;
    };

function parseQuery(query: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of query.split("&")) {
    if (!part) continue;
    const eq = part.indexOf("=");
    const k = eq < 0 ? part : part.slice(0, eq);
    const v = eq < 0 ? "" : part.slice(eq + 1);
    try {
      out[decodeURIComponent(k)] = decodeURIComponent(v.replace(/\+/g, " "));
    } catch {
      /* malformed escape: skip the pair */
    }
  }
  return out;
}

export function buildQuery(params: Record<string, string | undefined>): string {
  return Object.entries(params)
    .filter(([, v]) => v != null && v !== "")
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v!)}`)
    .join("&");
}

/** Base64 → string (Hermes and node both ship atob), for the LiveContainer wrapper. */
function decodeBase64(b64: string): string | null {
  const decode = (globalThis as { atob?: (s: string) => string }).atob;
  if (!decode) return null;
  try {
    return decode(b64.replace(/-/g, "+").replace(/_/g, "/"));
  } catch {
    return null;
  }
}

/**
 * LiveContainer launches a guest through `livecontainer://open-url?url=<base64
 * of the real URL>` (secondary installs use livecontainer2://…). It unwraps
 * that itself before the guest sees it, but accept the wrapper defensively.
 */
export function unwrapLiveContainerUrl(raw: string): string {
  const m = /^livecontainer\d*:\/\/open-url\?(.*)$/i.exec(raw.trim());
  if (!m) return raw;
  const inner = parseQuery(m[1]).url;
  const decoded = inner ? decodeBase64(inner) : null;
  return decoded ?? raw;
}

/** Parse a `janus://` URL. Null for anything else (http links, OAuth, …). */
export function parseAppUrl(raw: string): AppLinkTarget | null {
  const url = unwrapLiveContainerUrl(raw);
  const m = /^janus:\/\/([^?#]*)(?:\?([^#]*))?/i.exec(url.trim());
  if (!m) return null;
  const path = m[1].split("/").filter(Boolean);
  const q = parseQuery(m[2] ?? "");
  const [head, sub] = [path[0]?.toLowerCase(), path[1]?.toLowerCase()];
  switch (head) {
    case "compose":
      return {
        kind: "compose",
        ...(q.url ? { url: q.url } : null),
        ...(q.text ? { text: q.text } : null),
        ...(q.title ? { title: q.title } : null),
      };
    case "inbox":
      if (sub === "open")
        return {
          kind: "notification",
          accountId: q.account || undefined,
          notificationId: q.id || undefined,
          postId: q.post || undefined,
          commentId: q.comment || undefined,
          correspondentId: q.dm || undefined,
          handle: q.handle || undefined,
        };
      return { kind: "inbox" };
    case "messages":
      return { kind: "messages" };
    case "search":
      return { kind: "search", ...(q.q ? { query: q.q } : null) };
    case "plane":
      return { kind: "plane", pack: q.pack === "1" || sub === "pack" };
    case "settings":
      return sub === "notifications" ? { kind: "notificationSettings" } : null;
    case "expo-sharing":
      return { kind: "shared" };
    case "open":
      return q.url && /^https?:\/\//i.test(q.url)
        ? { kind: "web", url: q.url }
        : null;
    case "shortcut": {
      // Quick actions without a url in their userInfo (see SceneDelegate).
      const type = (path[1] ?? "").split(".").pop()?.toLowerCase();
      if (type === "compose") return { kind: "compose" };
      if (type === "inbox") return { kind: "inbox" };
      if (type === "search") return { kind: "search" };
      if (type === "plane") return { kind: "plane", pack: true };
      return null;
    }
    default:
      return null;
  }
}
