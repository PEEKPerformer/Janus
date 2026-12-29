import { useMemo } from "react";

import { communityMuteIdsFor, filterPosts, isFiltered } from "./postFilters";
import { useSettings } from "./SettingsContext";
import type { SavedSearch } from "../app/savedSearches";
import type { JanusSettings } from "../app/settingsStore";
import type { JanusId } from "../core/ids";
import type { Comment, Community, Post } from "../core/model";

export interface PostHits {
  posts: Post[];
  /** How many your settings left out. */
  hidden: number;
  /** All of those only for being NSFW. */
  nsfwOnly: boolean;
}

/**
 * Found posts under the same rules as the feeds: mutes, filtered words and
 * Hide NSFW hold "everywhere, including here". Looking inside a community you
 * muted is asking for it, so that mute sits out.
 */
export function postHits(
  found: Post[],
  { filters, hideNsfw }: Pick<JanusSettings, "filters" | "hideNsfw">,
  within?: Pick<Community, "id" | "handle"> | null,
): PostHits {
  const own = communityMuteIdsFor(filters, within);
  const rules = own.length
    ? {
        ...filters,
        mutedCommunities: filters.mutedCommunities.filter(
          (id) => !own.includes(id),
        ),
      }
    : filters;
  const clean = filterPosts(found, { filters: rules, hideNsfw: false });
  const posts = hideNsfw ? clean.filter((p) => !p.isNSFW) : clean;
  return {
    posts,
    hidden: found.length - posts.length,
    nsfwOnly: clean.length === found.length,
  };
}

export function usePostHits(
  found: Post[],
  within?: Pick<Community, "id" | "handle"> | null,
): PostHits {
  const { settings } = useSettings();
  return useMemo(
    () => postHits(found, settings, within),
    [found, settings.filters, settings.hideNsfw, within?.id, within?.handle],
  );
}

export interface CommentHits extends Omit<PostHits, "posts"> {
  comments: Comment[];
}

/**
 * Found comments under the same rules: a muted person or community, or a
 * filtered word in what was said or in the title it was said under. One is as
 * NSFW as its thread, so this hides the threads a post search hides.
 */
export function commentHits(
  found: Comment[],
  { filters, hideNsfw }: Pick<JanusSettings, "filters" | "hideNsfw">,
): CommentHits {
  const clean = found.filter(
    (c) =>
      !c.context ||
      !isFiltered(
        {
          title: c.context.postTitle ?? "",
          body: c.body,
          author: c.author,
          community: c.context.community,
          isNSFW: false,
        },
        { filters, hideNsfw: false },
      ),
  );
  const comments = hideNsfw
    ? clean.filter((c) => !c.context?.postNSFW && !c.context?.community.nsfw)
    : clean;
  return {
    comments,
    hidden: found.length - comments.length,
    nsfwOnly: clean.length === found.length,
  };
}

export function useCommentHits(found: Comment[]): CommentHits {
  const { settings } = useSettings();
  return useMemo(
    () => commentHits(found, settings),
    [found, settings.filters, settings.hideNsfw],
  );
}

/** The community a watch looks inside, if it's bound to one. */
export function watchPlace(
  watch: Pick<SavedSearch, "communityId" | "communityHandle"> | undefined,
): Pick<Community, "id" | "handle"> | null {
  return watch?.communityId
    ? {
        id: watch.communityId as JanusId,
        handle: watch.communityHandle ?? "",
      }
    : null;
}
