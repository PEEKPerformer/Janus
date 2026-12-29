import { createMMKV } from "react-native-mmkv";
import * as SecureStore from "expo-secure-store";
import type { JanusFile, SubmitKind, UploadedImage } from "../core/adapter";
import type { SourceKind } from "../core/ids";
import type { Community } from "../core/model";

/**
 * Compose drafts — so a half-written post or reply survives navigating away, an
 * accidental dismiss, or a crash. One post draft per community plus a map of
 * comment/DM drafts keyed by target. Source-agnostic.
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

/** One attached picture of a draft: the picked file, its upload, or both. */
export interface DraftImage {
  /**
   * The picker's copy, to show and to upload again. It sits in the app's
   * cache, so iOS (or an update) may have removed it since.
   */
  file?: JanusFile & { width?: number; height?: number };
  /** The uploaded copy, with where it is: a delete must go there. */
  upload?: UploadedImage & { source: SourceKind; instance: string };
  /** Its caption or alt text. */
  text?: string;
}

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
  /** The attached pictures, in order, whatever `kind` is now. */
  images?: DraftImage[];
  /**
   * Before `images`: a draft had one uploaded picture, its address in `url`
   * (kind "image"). Read from old drafts, never written.
   */
  imageDeleteToken?: string;
  /** The instance that hosts the uploaded image — where a delete must go. */
  imageInstance?: string;
  /** Alt text for the uploaded image (Lemmy `alt_text`). */
  imageAlt?: string;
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
    let raw: string | null;
    try {
      raw = await SecureStore.getItemAsync(LEGACY_KEY);
    } catch {
      // Keychain unreadable right now (e.g. a background launch before first
      // unlock): DON'T mark migrated — forget the memo so the next access
      // retries, or the legacy draft would never be read.
      migration = null;
      return;
    }
    try {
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

// --- Post drafts ---------------------------------------------------------------
//
// One draft PER COMMUNITY (slot = community id, "" for "no community chosen"):
// typing a post for c/B must never overwrite the parked draft for c/A. The
// pre-slot single draft (`post`) is folded in on first read.

const POSTS_KEY = "posts";

/** The storage slot for a community id ("" = no community chosen yet). */
export function postDraftSlot(communityId: string | undefined | null): string {
  return communityId ?? "";
}

function slotOf(d: PostDraft): string {
  return postDraftSlot(d.community?.id ?? d.communityId);
}

/** Nothing in it worth keeping: saving it clears its slot instead. */
export function isEmptyPost(d: PostDraft): boolean {
  return (
    !d.title.trim() &&
    !d.body.trim() &&
    !(d.url ?? "").trim() &&
    !d.images?.length
  );
}

function readPosts(): Record<string, PostDraft> {
  const map = readJson<Record<string, PostDraft>>(POSTS_KEY) ?? {};
  const legacy = readJson<PostDraft>(POST_KEY);
  if (legacy) {
    const slot = slotOf(legacy);
    if (!map[slot] && !isEmptyPost(legacy)) map[slot] = legacy;
    writeJson(POSTS_KEY, map);
    writeJson(POST_KEY, undefined);
  }
  return map;
}

/** Every saved post draft, newest first. */
export async function listPostDrafts(): Promise<PostDraft[]> {
  await ensureDraftsMigrated();
  return Object.values(readPosts()).sort((a, b) => (b.ts ?? 0) - (a.ts ?? 0));
}

/**
 * The draft for one community (pass its id; "" = no community), or — with no
 * argument — the newest draft of any community.
 */
export async function getPostDraft(
  communityId?: string,
): Promise<PostDraft | undefined> {
  if (communityId === undefined) return (await listPostDrafts())[0];
  await ensureDraftsMigrated();
  return readPosts()[postDraftSlot(communityId)];
}

/** Save into the draft's own community slot; an empty draft clears it. */
export async function savePostDraft(draft: PostDraft): Promise<void> {
  await ensureDraftsMigrated();
  const posts = readPosts();
  const slot = slotOf(draft);
  // An empty draft is the same as no draft — don't persist whitespace.
  if (isEmptyPost(draft)) delete posts[slot];
  else posts[slot] = draft;
  writeJson(POSTS_KEY, posts);
}

/** Clear one community's draft (its slot), or every post draft (no arg). */
export async function clearPostDraft(slot?: string): Promise<void> {
  await ensureDraftsMigrated();
  if (slot === undefined) {
    writeJson(POSTS_KEY, undefined);
    writeJson(POST_KEY, undefined);
    return;
  }
  const posts = readPosts();
  delete posts[slot];
  writeJson(POSTS_KEY, posts);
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

// --- Undelivered DMs ---------------------------------------------------------

const FAILED_DMS_KEY = "failedDms";

/** An outgoing DM that failed to send — kept until retried or discarded. */
export interface FailedMessage {
  id: string;
  text: string;
  ts: number;
  /** No answer came back: it may have been sent, so it isn't just retried. */
  maybeSent?: boolean;
}

function readFailed(): Record<string, FailedMessage[]> {
  return readJson<Record<string, FailedMessage[]>>(FAILED_DMS_KEY) ?? {};
}

/**
 * Undelivered messages for a conversation (key: `draftKeys.dm(...)`), oldest
 * first. A failed send otherwise only lives in component state, so leaving
 * the thread would throw the text away.
 */
export function getFailedMessages(key: string): FailedMessage[] {
  const list = readFailed()[key];
  return Array.isArray(list)
    ? list.filter((m) => m && typeof m.text === "string")
    : [];
}

export function addFailedMessage(key: string, msg: FailedMessage): void {
  const all = readFailed();
  const list = (all[key] ?? []).filter((m) => m.id !== msg.id);
  all[key] = [...list, msg];
  writeJson(FAILED_DMS_KEY, all);
}

export function removeFailedMessage(key: string, id: string): void {
  const all = readFailed();
  const list = (all[key] ?? []).filter((m) => m.id !== id);
  if (list.length) all[key] = list;
  else delete all[key];
  writeJson(FAILED_DMS_KEY, all);
}
