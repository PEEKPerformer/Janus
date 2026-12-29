import * as SecureStore from "expo-secure-store";
import { createMMKV } from "react-native-mmkv";
import type { Post } from "../core/model";
import { postAddress } from "./federatedAddress";
import { createPostIdStore } from "./postIdStore";

/**
 * Read posts: the ids of posts you've opened (or whose image, video or link
 * you have), on this device only. Feeds dim them, and "Hide read posts"
 * leaves them out. Source-agnostic (JanusIds) and synchronous, so a list can
 * ask {@link isSeen} while it renders.
 */

const STORE_ID = "janus.seenPosts.v2";
/** Roomy, because "Mark read as you scroll" adds everything you pass. */
const CAP = 10_000;
/** Builds up to 0.7.17 kept the ids as one Keychain blob. */
const LEGACY_KEY = "janus.seenPosts.v1";
const MIGRATED_KEY = "migratedFromKeychain";

const seen = createPostIdStore(STORE_ID, CAP);
const meta = createMMKV({ id: STORE_ID });

let migrating: Promise<void> | null = null;

/**
 * Bring over what an older build kept in the Keychain, once. Everything read
 * since is already here, so nothing marked meanwhile is lost. Safe to call
 * repeatedly; a failed Keychain read is tried again next time.
 */
export function initSeenPosts(): Promise<void> {
  migrating ??= migrate().finally(() => {
    migrating = null;
  });
  return migrating;
}

async function migrate(): Promise<void> {
  try {
    if (meta.getString(MIGRATED_KEY) === "1") return;
    const raw = await SecureStore.getItemAsync(LEGACY_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed))
        seen.add(parsed.filter((x): x is string => typeof x === "string"));
    }
    meta.set(MIGRATED_KEY, "1");
    if (raw) await SecureStore.deleteItemAsync(LEGACY_KEY);
  } catch {
    /* Keychain locked or a corrupt blob: feeds just show those as unread */
  }
}

export function isSeen(id: string): boolean {
  return seen.has(id);
}

export function markSeen(id: string): void {
  seen.add([id]);
}

/** Several at once, as one change (the posts a scroll went past). */
export function markAllSeen(ids: readonly string[]): void {
  seen.add(ids);
}

export function markUnseen(id: string): void {
  seen.remove([id]);
}

type Named = Pick<Post, "id" | "source" | "dedupKey">;

/** Its id, and a Lemmy post's address, which other instances' copies share. */
const namesOf = (posts: readonly Named[]): string[] =>
  posts.flatMap((p) => [...new Set([p.id, postAddress(p)])]);

/** Have you read this post, or another instance's copy of it? */
export function isPostSeen(post: Named): boolean {
  return seen.has(post.id) || seen.has(postAddress(post));
}

/** Read, as one change: a post, and the copies folded into its card. */
export function markPostsSeen(posts: readonly Named[]): void {
  seen.add(namesOf(posts));
}

export function markPostsUnseen(posts: readonly Named[]): void {
  seen.remove(namesOf(posts));
}

/** Told whenever a post becomes read or unread. Returns the unsubscribe. */
export const subscribeSeen = seen.subscribe;

/** How many posts are currently remembered as read. */
export function seenCount(): number {
  return seen.count();
}

/**
 * Forget every read post (Settings → "Clear read posts"): they show up in
 * feeds again on the next refresh.
 */
export async function clearSeenPosts(): Promise<void> {
  seen.clear();
  try {
    await SecureStore.deleteItemAsync(LEGACY_KEY);
  } catch {
    /* non-fatal */
  }
}

/** Test-only: drop in-memory state so each test starts clean. */
export const __resetSeenPosts = seen.__reset;
