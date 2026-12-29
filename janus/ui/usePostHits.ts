import { useMemo } from "react";

import { filterPosts, matchingMuteIds } from "./postFilters";
import { useSettings } from "./SettingsContext";
import type { SavedSearch } from "../app/savedSearches";
import type { JanusSettings } from "../app/settingsStore";
import type { JanusId } from "../core/ids";
import type { Community, Post } from "../core/model";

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
  const own = within
    ? matchingMuteIds(filters, "community", within.id, within.handle)
    : [];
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
