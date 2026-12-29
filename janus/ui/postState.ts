import { useCallback, useMemo, useSyncExternalStore } from "react";

import type { SourceAdapter } from "../core/adapter";
import type { Post } from "../core/model";
import type { Vote } from "../core/vote";
import { postAddress } from "../app/federatedAddress";
import { isOffline } from "../app/offline";
import { isPostSeen, subscribeSeen } from "../app/seenPosts";
import {
  castPostVote,
  hiddenPostsVersion,
  hidePosts,
  isPostHidden,
  setPostSaved,
  subscribeHiddenPosts,
  subscribeViewerPosts,
  unhidePosts,
  viewerEntry,
  viewerPostsVersion,
  viewerStateOf,
  withViewerState,
  type WriteOutcome,
} from "../app/viewerPosts";
import { announce, isScreenReaderOn } from "./a11y";
import { showToast } from "./components/Toast";
import { useQueuedVote } from "./outboxPending";
import { nextVote } from "./swipeVote";
import { voteFailedMessage } from "./writeErrors";

/**
 * What you've done with a post, for the screens: hooks that keep a card
 * current, and voting and saving from a list (the feed's swipes and
 * long-press menu, the Reel). The state itself lives in app/viewerPosts and
 * app/seenPosts; the actions here add what the reader is told. (The thread
 * words its own, in usePostActions.)
 *
 * VoiceOver: with the screen reader on, votes and saves come from a card's
 * custom actions (swipes are VoiceOver gestures), so the outcome is announced
 * ("Upvoted", "Saved"). A refusal rolls back AND shows a toast, so it's never
 * silent.
 */

/** `post` with your vote and save laid over it, live. */
export function useViewerPost(post: Post): Post {
  const entry = useCallback(() => viewerEntry(post.id), [post.id]);
  useSyncExternalStore(subscribeViewerPosts, entry, entry);
  useQueuedVote(post.id);
  return withViewerState(post);
}

/** Changes with every vote, save or hide anywhere (a list's memo key). */
export function useViewerPostsVersion(): number {
  return useSyncExternalStore(
    subscribeViewerPosts,
    viewerPostsVersion,
    viewerPostsVersion,
  );
}

/** Have you read this post (opened it, its picture or its link)? Live. */
export function useIsSeen(post: Post): boolean {
  const get = useCallback(() => isPostSeen(post), [post]);
  return useSyncExternalStore(subscribeSeen, get, get);
}

/** What VoiceOver hears after a vote lands optimistically. */
function voteWord(next: Vote, prev: Vote): string {
  if (next > 0) return "Upvoted";
  if (next < 0) return "Downvoted";
  return prev > 0 ? "Upvote removed" : "Downvote removed";
}

const failed = (message: string) =>
  showToast({
    message,
    icon: "alert-circle",
    tone: "danger",
    haptic: "warning",
  });

/** Vote `target`; voting the same way again takes the vote back. */
export async function voteOnPost(
  adapter: SourceAdapter,
  post: Post,
  target: Vote,
): Promise<WriteOutcome | null> {
  if (post.interactionStatus === "archived") {
    failed("Archived — voting is closed");
    return null;
  }
  const prev = viewerStateOf(post).userVote;
  const next = nextVote(prev, target);
  const sending = castPostVote(adapter, post, next);
  if (isScreenReaderOn()) announce(voteWord(next, prev));
  const outcome = await sending;
  if (outcome.status === "failed") failed(voteFailedMessage(outcome.error));
  return outcome;
}

/** Saves aren't queued offline; nothing changed, so say why. */
export const toastSaveNeedsNetwork = () =>
  showToast({
    message: "You're offline. Save this post when you're back online.",
    tone: "warning",
    icon: "cloud-offline-outline",
  });

/** Save the post, or take the save back. */
export async function toggleSavePost(
  adapter: SourceAdapter,
  post: Post,
): Promise<WriteOutcome> {
  if (isOffline()) {
    toastSaveNeedsNetwork();
    return { status: "offline" };
  }
  const next = !viewerStateOf(post).saved;
  const sending = setPostSaved(adapter, post, next);
  if (isScreenReaderOn()) announce(next ? "Saved" : "Unsaved");
  const outcome = await sending;
  if (outcome.status === "failed")
    failed(next ? "Couldn't save — try again" : "Couldn't unsave — try again");
  return outcome;
}

/**
 * Hide a post, and the copies folded into its card, from every feed on this
 * device. Settings → Feed brings hidden posts back. A Lemmy post goes by its
 * address: another instance's copy of it would only take its place.
 */
export function hideFromFeeds(posts: readonly Post[]): void {
  const ids = posts.map(postAddress);
  hidePosts(ids);
  showToast({
    message: "Post hidden",
    icon: "close-circle-outline",
    action: { label: "Undo", onPress: () => unhidePosts(ids) },
  });
}

/** Did you hide this post, or another instance's copy of it? */
export const isHiddenFromFeeds = (p: Post): boolean =>
  isPostHidden(postAddress(p)) || isPostHidden(p.id);

/**
 * `posts` without the ones you hid, live; the same array when none are, and
 * until you hide or bring back another (a vote mustn't rebuild the list).
 */
export function useUnhidden(posts: Post[]): Post[] {
  const version = useSyncExternalStore(
    subscribeHiddenPosts,
    hiddenPostsVersion,
    hiddenPostsVersion,
  );
  return useMemo(
    () =>
      posts.some(isHiddenFromFeeds)
        ? posts.filter((p) => !isHiddenFromFeeds(p))
        : posts,
    [posts, version],
  );
}
