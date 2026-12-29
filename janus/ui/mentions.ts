/**
 * @user / !community autocomplete (W30) — the pure half. Follows Voyager's
 * `modes/autocomplete/*`: find the handle being typed at the caret, search the
 * OWNING adapter for it, and replace the token with the source's syntax.
 *
 *  - Lemmy: `@name` / `/u/name` (users), `!name` / `/c/name` (communities),
 *    optionally `@instance`-qualified. Users insert as a link
 *    `[@name@host](actor url)` — Lemmy's mention scraper still sees
 *    `@name@host` (so they're notified) and every renderer, ours included,
 *    shows a tappable link. Communities insert as `!name@host`.
 *  - Reddit: `u/name` / `/u/name` / `@name` (users) and `r/name` / `/r/name`
 *    (communities) insert as `u/name` / `r/name`, which Reddit links itself.
 *
 * A token only counts at a word boundary (start of line, after whitespace or
 * opening punctuation) — never inside a word, an email, a URL path, inline
 * code or a fenced code block. Kept free of React so it's unit-tested.
 */

import type { SourceAdapter } from "../core/adapter";
import type { Community, User } from "../core/model";
import type { EditResult, Selection } from "./markdownEditor";
import { compactNumber, compactQuantity } from "./format";

export type MentionKind = "user" | "community";
type Source = "reddit" | "lemmy";

export interface MentionToken {
  kind: MentionKind;
  /** The prefix as typed: "@", "!", "/u/", "/c/", "u/", "r/", "/r/". */
  prefix: string;
  /** The name typed so far (before the caret), without prefix or instance. */
  query: string;
  /** Lemmy: the instance typed after a second "@" ("" while just typed "@"). */
  host?: string;
  /** Index of the prefix's first character. */
  start: number;
  /** End of the whole token (the caret, extended over the rest of the word). */
  end: number;
}

export interface MentionSuggestion {
  key: string;
  kind: MentionKind;
  /** The handle the strip shows: "u/name", "r/pics", "name@host", "!c@host". */
  label: string;
  /** Display name / community title, when it differs from the name. */
  title?: string;
  /** "12k members", "3.4k karma". */
  detail?: string;
  avatar?: string;
  /** Exactly what replaces the token. */
  insert: string;
  /** VoiceOver label for the suggestion button. */
  accessibilityLabel: string;
}

/** Fetch nothing until this many name characters are typed. */
export const MENTION_MIN_QUERY = 2;
export const MENTION_DEBOUNCE_MS = 200;

// Characters that may precede a prefix: start, whitespace, opening punctuation.
const BOUNDARY = `(^|[\\s(\\[{"'“‘,;])`;
const LEMMY_PREFIX = `(@|!|/u/|/c/)`;
const REDDIT_PREFIX = `(/?u/|/?r/|@)`;
const LEMMY_NAME = "[A-Za-z0-9_]";
const REDDIT_NAME = "[A-Za-z0-9_-]";
const HOST = "[A-Za-z0-9.-]";

const LEMMY_RE = new RegExp(
  `${BOUNDARY}${LEMMY_PREFIX}(${LEMMY_NAME}*)(?:@(${HOST}*))?$`,
);
const REDDIT_RE = new RegExp(`${BOUNDARY}${REDDIT_PREFIX}(${REDDIT_NAME}*)$`);

function kindOf(prefix: string): MentionKind {
  return prefix === "!" || prefix.includes("c/") || prefix.includes("r/")
    ? "community"
    : "user";
}

/** True when `pos` sits inside a fenced code block or an inline code span. */
function inCode(text: string, lineStart: number, pos: number): boolean {
  let fenced = false;
  for (const line of text.slice(0, lineStart).split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
  }
  if (fenced) return true;
  const ticks = text.slice(lineStart, pos).match(/`/g)?.length ?? 0;
  return ticks % 2 === 1;
}

/**
 * The mention token at the caret, or null. Only for a collapsed selection.
 * `source` decides the prefixes and the name alphabet.
 */
export function detectMentionToken(
  text: string,
  selection: Selection,
  source: Source | undefined,
): MentionToken | null {
  if (!source || selection.start !== selection.end) return null;
  const caret = Math.max(0, Math.min(selection.start, text.length));
  const lineStart = text.lastIndexOf("\n", caret - 1) + 1;
  const before = text.slice(lineStart, caret);
  const m = (source === "lemmy" ? LEMMY_RE : REDDIT_RE).exec(before);
  if (!m) return null;
  const [, lead, prefix, name, host] = m;
  const start = lineStart + m.index + lead.length;
  // Not a markdown link target `](@…` and not part of a URL-ish word.
  if (text.slice(Math.max(0, start - 2), start) === "](") return null;
  const word = /\S*$/.exec(text.slice(lineStart, start))?.[0] ?? "";
  if (word.includes("://") || /^www\./i.test(word)) return null;
  if (inCode(text, lineStart, start)) return null;
  // Extend over the rest of the word after the caret so a mid-word pick
  // replaces the whole handle, not just the typed half.
  const after = text.slice(caret);
  let tail: string;
  if (source === "reddit")
    tail = new RegExp(`^${REDDIT_NAME}*`).exec(after)![0];
  else if (host !== undefined) tail = new RegExp(`^${HOST}*`).exec(after)![0];
  else tail = new RegExp(`^${LEMMY_NAME}*(?:@${HOST}*)?`).exec(after)![0];
  return {
    kind: kindOf(prefix),
    prefix,
    query: name,
    host,
    start,
    end: caret + tail.length,
  };
}

/**
 * Replace the token with `insert` plus a separating space (reusing a space
 * that's already there), caret after it.
 */
export function insertMention(
  text: string,
  token: Pick<MentionToken, "start" | "end">,
  insert: string,
): EditResult {
  const rest = text.slice(token.end);
  const spaced = /^\s/.test(rest) ? insert : `${insert} `;
  const next = text.slice(0, token.start) + spaced + rest;
  const caret = token.start + insert.length + 1;
  return { text: next, selection: { start: caret, end: caret } };
}

function hostOfUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  const m = /^https?:\/\/([^/]+)/i.exec(url);
  return m ? m[1].toLowerCase() : undefined;
}

/** The actor's home instance: from "name@host", its ActivityPub id, or local. */
export function lemmyHome(
  handle: string,
  apId: string | undefined,
  local: string,
): string {
  const at = handle.lastIndexOf("@");
  if (at > 0) return handle.slice(at + 1).toLowerCase();
  return hostOfUrl(apId) ?? local.toLowerCase();
}

function apIdOf(e: { ext: unknown }): string | undefined {
  const ext = e.ext as { apId?: string } | undefined;
  return typeof ext?.apId === "string" ? ext.apId : undefined;
}

export function userSuggestion(
  u: User,
  source: Source,
  localInstance: string,
): MentionSuggestion {
  if (source === "reddit") {
    const karma =
      u.postScore != null || u.commentScore != null
        ? (u.postScore ?? 0) + (u.commentScore ?? 0)
        : undefined;
    const detail = karma != null ? `${compactNumber(karma)} karma` : undefined;
    const label = `u/${u.username}`;
    return {
      key: `u:${u.id}`,
      kind: "user",
      label,
      title:
        u.displayName && u.displayName !== u.username
          ? u.displayName
          : undefined,
      detail,
      avatar: u.avatar,
      insert: label,
      accessibilityLabel: `Mention ${label}${detail ? `, ${detail}` : ""}`,
    };
  }
  const host = lemmyHome(u.handle, apIdOf(u), localInstance);
  const full = `${u.username}@${host}`;
  const url = apIdOf(u) ?? `https://${host}/u/${u.username}`;
  return {
    key: `u:${full}`,
    kind: "user",
    label: full,
    title:
      u.displayName && u.displayName !== u.username ? u.displayName : undefined,
    avatar: u.avatar,
    insert: `[@${full}](${url})`,
    accessibilityLabel: `Mention ${u.displayName ? `${u.displayName}, ` : ""}${u.username} at ${host}`,
  };
}

export function communitySuggestion(
  c: Community,
  source: Source,
  localInstance: string,
): MentionSuggestion {
  const detail = compactQuantity(c.subscriberCount ?? 0, "member");
  if (source === "reddit") {
    const label = `r/${c.name}`;
    return {
      key: `c:${c.id}`,
      kind: "community",
      label,
      title: c.title && c.title !== c.name ? c.title : undefined,
      detail,
      avatar: c.icon,
      insert: label,
      accessibilityLabel: `Link ${label}, ${detail}`,
    };
  }
  const host = lemmyHome(c.handle, apIdOf(c), localInstance);
  const full = `${c.name}@${host}`;
  return {
    key: `c:${full}`,
    kind: "community",
    label: `!${full}`,
    title: c.title && c.title !== c.name ? c.title : undefined,
    detail,
    avatar: c.icon,
    insert: `!${full}`,
    accessibilityLabel: `Link community ${c.title ?? c.name} at ${host}, ${detail}`,
  };
}

function isUser(x: unknown): x is User {
  return !!x && typeof (x as User).username === "string";
}

/**
 * Search the owning adapter for the token: communities via
 * `searchCommunities`, users via `search(q, "users")`. A typed Lemmy instance
 * narrows the results to actors whose home host starts with it.
 */
export async function searchMentions(
  adapter: SourceAdapter,
  token: MentionToken,
  signal?: AbortSignal,
  limit = 8,
): Promise<MentionSuggestion[]> {
  const source = adapter.source as Source;
  const opts = { limit, signal };
  let out: MentionSuggestion[];
  if (token.kind === "community") {
    const page = await adapter.searchCommunities(token.query, opts);
    out = page.items.map((c) =>
      communitySuggestion(c, source, adapter.instance),
    );
  } else {
    const page = await adapter.search(token.query, "users", opts);
    out = page.items
      .filter(isUser)
      .filter((u) => !!u.username)
      .map((u) => userSuggestion(u, source, adapter.instance));
  }
  const host = token.host?.toLowerCase();
  if (source === "lemmy" && host) {
    out = out.filter((s) => {
      const h = s.label.slice(s.label.lastIndexOf("@") + 1);
      return h.startsWith(host);
    });
  }
  const seen = new Set<string>();
  return out
    .filter((s) => (seen.has(s.insert) ? false : (seen.add(s.insert), true)))
    .slice(0, limit);
}
