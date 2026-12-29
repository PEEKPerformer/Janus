import type { Vote } from "../../../core/vote";
import type { Post } from "../../../core/model";
import type { AdapterForEntity } from "./types";
import { withViewerState } from "../../../app/viewerPosts";
import {
  toggleSavePost,
  useViewerPostsVersion,
  voteOnPost,
} from "../../postState";

/**
 * The feed's side of your votes and saves (app/viewerPosts): the posts with
 * them laid over, and the swipe handlers, each going to the post's own
 * adapter.
 *
 * `version` changes with every vote or save made ANYWHERE — here, in the
 * thread, the Reel, another feed — so it's what the list's memos key on. The
 * handlers are fresh closures each render: stable callers (rows) reach them
 * through a `latest` ref.
 */
export function useVoteOverlay(adapterForEntity: AdapterForEntity): {
  version: number;
  effectivePost: (p: Post) => Post;
  swipeVotePost: (post: Post, target: Vote) => void;
  swipeSavePost: (post: Post) => void;
} {
  return {
    version: useViewerPostsVersion(),
    effectivePost: withViewerState,
    swipeVotePost: (post, target) =>
      void voteOnPost(adapterForEntity(post), post, target),
    swipeSavePost: (post) => void toggleSavePost(adapterForEntity(post), post),
  };
}
