import { createMMKV } from "react-native-mmkv";
import * as SecureStore from "expo-secure-store";
import type { SubmitKind } from "../core/adapter";
import type { Community } from "../core/model";

/**
 * Compose drafts — so a half-written post or reply survives navigating away, an
 * accidental dismiss, or a crash. One post draft (the composer is single-target)
 * plus a map of comment/DM drafts keyed by target. Source-agnostic.
 *
 * Storage (W10): MMKV (`janus.drafts.v2`), not the Keychain — drafts aren't
 * secrets, and SecureStore was slow on a cold start, size-limited, and rewrote
 * the whole blob on every keystroke-debounce. The v1 SecureStore blob is moved
 * across once, on first access ({@link ensureDraftsMigrated}).
 *
 * Comment-draft keys (W1): `reply:${targetId}`, `edit:${targetId}`,
 * `dm:${source}:${instance}:${userId}` — build them with {@link draftKeys}.
 */

const LEGACY_KEY = "janus.drafts.v1";
const POST_KEY = "post";
const COMMENTS_KEY = "comments";
const MIGRATED_KEY = "migratedV1";
/** Comment drafts untouched this long are pruned on write. */
const COMMENT_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const store = createMMKV({ id: "janus.drafts.v2" });

export interface PostDraft {
  /** Snapshot of the target community, so the draft restores into it (W10). */
  community?: Community;
  /** Legacy (v1) field — the community id only. */
  communityId?: string;
  title: string;
  body: string;
  kind?: SubmitKind;
  url?: string;
  nsfw?: boolean;
  spoiler?: boolean;
  flairId?: string;
  /** Uploaded image (kind "image"), so a restored draft keeps its upload. */
  imageDeleteToken?: string;
  /** Epoch ms, so the composer can show "restored draft from…". */
  ts: number;
}

interface CommentEntry {
  text: string;
  ts: number;
}

/** Canonical comment-draft keys (W1). */
export const draftKeys = {
  reply: (targetId: string) => `reply:${targetId}`,
  edit: (targetId: string) => `edit:${targetId}`,
  dm: (source: string, instance: string, userId: string) =>
    `dm:${source}:${instance}:${userId}`,
};

function readJson<T>(key: string): T | undefined {
  try {
    const raw = store.getString(key);
    return raw ? (JSON.parse(raw) as T) : undefined;
  } catch {
    return undefined;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    if (value === undefined) store.remove(key);
    else store.set(key, JSON.stringify(value));
  } catch {
    /* non-fatal */
  }
}

let migration: Promise<void> | null = null;

/**
 * One-time move of the v1 SecureStore blob into MMKV. Idempotent and memoised;
 * every async accessor awaits it, so a draft written before the upgrade is
 * never shadowed by an empty v2 store. MMKV wins if both have a value.
 */
export function ensureDraftsMigrated(): Promise<void> {
  if (migration) return migration;
  migration = (async () => {
    if (store.getString(MIGRATED_KEY)) return;
    try {
      const raw = await SecureStore.getItemAsync(LEGACY_KEY);
      if (raw) {
        const legacy = JSON.parse(raw) as {
          post?: PostDraft;
          comments?: Record<string, string>;
        };
        if (legacy?.post && !readJson(POST_KEY))
          writeJson(POST_KEY, legacy.post);
        if (legacy?.comments) {
          const now = Date.now();
          const current = readJson<Record<string, CommentEntry>>(COMMENTS_KEY);
          const merged: Record<string, CommentEntry> = { ...current };
          for (const [k, text] of Object.entries(legacy.comments)) {
            if (typeof text === "string" && text.trim() && !merged[k])
              merged[k] = { text, ts: now };
          }
          writeJson(COMMENTS_KEY, merged);
        }
      }
      await SecureStore.deleteItemAsync(LEGACY_KEY);
    } catch {
      /* unreadable legacy blob — drop it, never block the composer */
    }
    store.set(MIGRATED_KEY, "1");
  })();
  return migration;
}

/** Test hook: forget the memoised migration so a suite can re-run it. */
export function __resetDraftsMigration(): void {
  migration = null;
}

// --- Post draft --------------------------------------------------------------

function isEmptyPost(d: PostDraft): boolean {
  return !d.title.trim() && !d.body.trim() && !(d.url ?? "").trim();
}

export async function getPostDraft(): Promise<PostDraft | undefined> {
  await ensureDraftsMigrated();
  return readJson<PostDraft>(POST_KEY);
}

export async function savePostDraft(draft: PostDraft): Promise<void> {
  await ensureDraftsMigrated();
  // An empty draft is the same as no draft — don't persist whitespace.
  if (isEmptyPost(draft)) return clearPostDraft();
  writeJson(POST_KEY, draft);
}

export async function clearPostDraft(): Promise<void> {
  await ensureDraftsMigrated();
  writeJson(POST_KEY, undefined);
}

// --- Comment / DM drafts ----------------------------------------------------

function readComments(): Record<string, CommentEntry> {
  const raw = readJson<Record<string, CommentEntry | string>>(COMMENTS_KEY);
  const out: Record<string, CommentEntry> = {};
  for (const [k, v] of Object.entries(raw ?? {})) {
    if (typeof v === "string") out[k] = { text: v, ts: Date.now() };
    else if (v && typeof v.text === "string") out[k] = v;
  }
  return out;
}

/**
 * Synchronous read (MMKV) for a composer's first render. Returns undefined
 * until {@link ensureDraftsMigrated} has run once — use the async getter when
 * a pre-upgrade draft must be found.
 */
export function peekCommentDraft(key: string): string | undefined {
  return readComments()[key]?.text;
}

export async function getCommentDraft(
  targetId: string,
): Promise<string | undefined> {
  await ensureDraftsMigrated();
  return peekCommentDraft(targetId);
}

/** Synchronous write; an empty/whitespace text deletes the draft. */
export function writeCommentDraft(key: string, text: string): void {
  const comments = readComments();
  const now = Date.now();
  if (text.trim()) comments[key] = { text, ts: now };
  else delete comments[key];
  for (const [k, v] of Object.entries(comments)) {
    if (now - v.ts > COMMENT_TTL_MS) delete comments[k];
  }
  writeJson(COMMENTS_KEY, comments);
}

export async function saveCommentDraft(
  targetId: string,
  text: string,
): Promise<void> {
  await ensureDraftsMigrated();
  writeCommentDraft(targetId, text);
}

export async function clearCommentDraft(targetId: string): Promise<void> {
  return saveCommentDraft(targetId, "");
}
