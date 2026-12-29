import { parseShareUrl } from "./deepLinks";
import { parseCommunityAddress } from "./feedGroups";

/**
 * Something typed or pasted into a search field that already says exactly
 * where to go: r/name, u/name, !name@host, @name@host, or a link. Opening it
 * needs no search to find it first, which matters most when Reddit is
 * refusing searches.
 */
export type JumpTarget =
  | { kind: "community"; source: "reddit"; name: string }
  | { kind: "community"; source: "lemmy"; name: string; host: string }
  | { kind: "user"; source: "reddit"; name: string }
  | { kind: "user"; source: "lemmy"; name: string; host: string }
  /** A pasted link we can't name: to a post (or a comment), or another site. */
  | { kind: "link"; url: string; post: boolean };

const SUBREDDIT = /^[A-Za-z0-9]\w{1,20}$/;
const REDDITOR = /^[\w-]{3,20}$/;
/** A pasted link often arrives without its scheme. */
const SCHEMELESS =
  /^((\w+\.)?reddit\.com|redd\.it|news\.ycombinator\.com)\/\S/i;
const USER = /^(?:\/?u(?:ser)?\/|@)([^/\s@]+)(?:@([^/\s@]+\.[^/\s@]+))?$/i;

/** Parse text that names one destination; null for anything to search for. */
export function parseJump(
  raw: string,
  defaultLemmyInstance?: string,
): JumpTarget | null {
  const text = raw.trim();
  if (!text || /\s/.test(text)) return null;

  if (/^https?:\/\/[^/]+/i.test(text) || SCHEMELESS.test(text)) {
    const url = /^https?:/i.test(text) ? text : `https://${text}`;
    const t = parseShareUrl(url);
    // Reddit's share links (/r/pics/s/…) name a community but mean a post.
    if (
      t?.source === "reddit" &&
      (t.kind === "community" || t.kind === "user") &&
      !/\/s\/\w/.test(url)
    )
      return { kind: t.kind, source: "reddit", name: t.name };
    // A share link stands for a post, and a Lemmy comment opens in one.
    const post =
      t?.kind === "post" ||
      t?.kind === "share" ||
      t?.kind === "comment" ||
      (t?.kind === "hn" && t.link.kind === "item") ||
      /^https?:\/\/redd\.it\//i.test(url);
    return { kind: "link", url, post };
  }

  const user = USER.exec(text);
  if (user) {
    const [, name, host] = user;
    if (host)
      return { kind: "user", source: "lemmy", name, host: host.toLowerCase() };
    return !text.startsWith("@") && REDDITOR.test(name)
      ? { kind: "user", source: "reddit", name }
      : null;
  }

  const address = parseCommunityAddress(
    text.replace(/^!/, ""),
    defaultLemmyInstance,
  );
  if (!address) return null;
  if (address.source === "reddit")
    return SUBREDDIT.test(address.name)
      ? { kind: "community", source: "reddit", name: address.name }
      : null;
  return address.instance?.includes(".")
    ? {
        kind: "community",
        source: "lemmy",
        name: address.name,
        host: address.instance,
      }
    : null;
}

/** A plain word read as a subreddit or a Reddit user, when it could be one. */
export function redditJump(
  word: string,
  kind: "community" | "user",
): JumpTarget | null {
  const name = word.trim();
  return (kind === "user" ? REDDITOR : SUBREDDIT).test(name)
    ? { kind, source: "reddit", name }
    : null;
}

/** "r/pics", "u/spez", "linux@lemmy.ml", "@alice@lemmy.ml". */
export function jumpName(t: Exclude<JumpTarget, { kind: "link" }>): string {
  if (t.source === "reddit")
    return `${t.kind === "user" ? "u" : "r"}/${t.name}`;
  return `${t.kind === "user" ? "@" : ""}${t.name}@${t.host}`;
}

/** What the row that goes there says. */
export function jumpLabel(t: JumpTarget): string {
  if (t.kind === "link") return t.post ? "Open this post" : "Open this link";
  return `Go to ${jumpName(t)}`;
}
