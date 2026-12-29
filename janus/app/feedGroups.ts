import * as SecureStore from "expo-secure-store";
import type { SourceKind } from "../core/ids";
import { HN_NAME, hnSection } from "../sources/hn/ids";

/**
 * Feed groups — Janus's cross-source "multireddit". A group is a named set of
 * community addresses that can span Reddit AND any number of Lemmy instances,
 * e.g. Privacy = [r/privacy, lemmy.ml/c/privacy, hexbear.net/c/technology].
 * Viewing a group fans out one getFeed per member (see groupFeed.ts) and merges.
 *
 * Members are stored as ADDRESSES (source + instance + name), not resolved
 * Communities, so a group survives even if an instance is temporarily down or
 * the user isn't browsing it — resolution happens lazily at feed time.
 */

export interface CommunityAddress {
  source: SourceKind;
  /** Lemmy instance host; omitted/derived for Reddit (single host). */
  instance?: string;
  /**
   * Bare community/subreddit name (no r/ or c/ prefix, no @instance); a
   * Hacker News section by its id ("top", "ask").
   */
  name: string;
}

export interface FeedGroup {
  id: string;
  name: string;
  members: CommunityAddress[];
}

const KEY = "janus.feedGroups.v1";

function stripWww(host: string): string {
  return host.replace(/^www\./i, "");
}

/**
 * Parse a community address from the many forms a user might type or paste:
 *   r/privacy · /r/privacy            → Reddit
 *   c/privacy                         → Lemmy on the default instance
 *   privacy@lemmy.ml                  → Lemmy (remote)
 *   https://lemmy.ml/c/privacy        → Lemmy on lemmy.ml
 *   https://hexbear.net/c/technology  → Lemmy on hexbear.net
 *   https://reddit.com/r/privacy      → Reddit
 * Ambiguous bare words ("privacy") return null — the caller should require a
 * recognizable form rather than guess the source.
 */
export function parseCommunityAddress(
  raw: string,
  defaultLemmyInstance?: string,
): CommunityAddress | null {
  const input = raw.trim();
  if (!input) return null;

  // Full URL.
  if (/^https?:\/\//i.test(input)) {
    try {
      const u = new URL(input);
      const host = stripWww(u.hostname.toLowerCase());
      const m = u.pathname.match(/\/(r|c)\/([^/?#]+)/i);
      if (!m) return null;
      const [, kind, name] = m;
      if (kind.toLowerCase() === "r")
        return { source: "reddit", name: decodeURIComponent(name) };
      return {
        source: "lemmy",
        instance: host,
        name: decodeURIComponent(name),
      };
    } catch {
      return null;
    }
  }

  // r/name (Reddit).
  const r = input.match(/^\/?r\/([^/\s@]+)$/i);
  if (r) return { source: "reddit", name: r[1] };

  // name@instance (Lemmy remote).
  const at = input.match(/^([^/\s@]+)@([^/\s@]+)$/);
  if (at)
    return { source: "lemmy", instance: at[2].toLowerCase(), name: at[1] };

  // c/name (Lemmy, default instance).
  const c = input.match(/^\/?c\/([^/\s@]+)$/i);
  if (c) {
    if (!defaultLemmyInstance) return null;
    return {
      source: "lemmy",
      instance: defaultLemmyInstance.toLowerCase(),
      name: c[1],
    };
  }

  return null; // ambiguous bare word — make the user be explicit
}

/** Human-facing label for a member, e.g. "r/privacy" or "privacy@lemmy.ml". */
export function addressLabel(a: CommunityAddress): string {
  if (a.source === "reddit") return `r/${a.name}`;
  if (a.source === "hn") return hnSection(a.name)?.handle ?? HN_NAME;
  return a.instance ? `${a.name}@${a.instance}` : `c/${a.name}`;
}

function isAddress(v: unknown): v is CommunityAddress {
  if (!v || typeof v !== "object") return false;
  const a = v as Record<string, unknown>;
  return (
    (a.source === "reddit" || a.source === "lemmy" || a.source === "hn") &&
    typeof a.name === "string"
  );
}

function isGroup(v: unknown): v is FeedGroup {
  if (!v || typeof v !== "object") return false;
  const g = v as Record<string, unknown>;
  return (
    typeof g.id === "string" &&
    typeof g.name === "string" &&
    Array.isArray(g.members) &&
    g.members.every(isAddress)
  );
}

/** Whatever was stored (or is in a backup), as groups; anything else is left out. */
export function coerceGroups(raw: unknown): FeedGroup[] {
  return Array.isArray(raw) ? raw.filter(isGroup) : [];
}

function parseGroups(raw: string | null): FeedGroup[] {
  try {
    return coerceGroups(raw ? JSON.parse(raw) : []);
  } catch {
    return []; // a corrupt blob is unrecoverable either way
  }
}

/** Display read: a Keychain error just shows no groups this time. */
export async function loadGroups(): Promise<FeedGroup[]> {
  try {
    return parseGroups(await SecureStore.getItemAsync(KEY));
  } catch {
    return [];
  }
}

/**
 * Like {@link loadGroups}, but a Keychain error THROWS — for callers that act
 * on a group's absence (the starter-picks reconcile) and must not mistake an
 * unreadable store for an empty one.
 */
export async function loadGroupsStrict(): Promise<FeedGroup[]> {
  return parseGroups(await SecureStore.getItemAsync(KEY));
}

/**
 * Write-path read: a Keychain error THROWS. Treating it as "no groups" (as
 * {@link loadGroups} does) would make the following write replace every
 * other group with just the one being saved.
 */
async function readGroupsForWrite(): Promise<FeedGroup[]> {
  return parseGroups(await SecureStore.getItemAsync(KEY));
}

async function writeGroups(groups: FeedGroup[]): Promise<void> {
  await SecureStore.setItemAsync(KEY, JSON.stringify(groups));
}

/**
 * Every read-modify-write runs on one chain, so overlapping edits (a remove
 * and its Undo tapped quickly, a rename mid-save) apply one after another
 * instead of each starting from the same list and the last write winning.
 */
let writeChain: Promise<unknown> = Promise.resolve();
function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const run = writeChain.then(fn);
  writeChain = run.catch(() => undefined);
  return run;
}

/** `list` with `group` replaced in place (by id), or appended when new. */
function upsert(list: FeedGroup[], group: FeedGroup): FeedGroup[] {
  return list.some((g) => g.id === group.id)
    ? list.map((g) => (g.id === group.id ? group : g))
    : [...list, group];
}

/**
 * Add or replace a group (by id), then persist; returns the new list. An
 * edited group keeps its place in the list; a new one goes last.
 */
export function saveGroup(group: FeedGroup): Promise<FeedGroup[]> {
  return serialized(async () => {
    const next = upsert(await readGroupsForWrite(), group);
    await writeGroups(next);
    return next;
  });
}

export type GroupUpdate = "saved" | "unchanged" | "missing";

/**
 * Apply `fn` to the group as currently STORED, inside the write chain, so the
 * read and the write can't interleave with another edit. `fn` returning null
 * means "nothing to change". Throws on a storage error.
 */
export function updateGroup(
  id: string,
  fn: (group: FeedGroup) => FeedGroup | null,
): Promise<GroupUpdate> {
  return serialized(async () => {
    const list = await readGroupsForWrite();
    const current = list.find((g) => g.id === id);
    if (!current) return "missing";
    const next = fn(current);
    if (!next) return "unchanged";
    await writeGroups(upsert(list, { ...next, id }));
    return "saved";
  });
}

export function removeGroup(id: string): Promise<FeedGroup[]> {
  return serialized(async () => {
    const next = (await readGroupsForWrite()).filter((g) => g.id !== id);
    await writeGroups(next);
    return next;
  });
}

/**
 * Rewrite the whole list from what's stored now, inside the write chain (a
 * restored backup). Throws on a storage error, with nothing changed.
 */
export function rewriteGroups(
  fn: (stored: FeedGroup[]) => FeedGroup[],
): Promise<void> {
  return serialized(async () => writeGroups(fn(await readGroupsForWrite())));
}
