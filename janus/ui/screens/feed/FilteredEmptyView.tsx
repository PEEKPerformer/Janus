import React from "react";

import { EmptyView } from "../../components/StateViews";
import { useAnnounce } from "../../a11y";
import type { HiddenBy } from "./useVisibleEntries";

/** What the "everything is hidden" state can do about it. */
export interface HiddenPosts {
  /** Which filter emptied the feed; null when posts are showing. */
  by: HiddenBy | null;
  /** The active flair chip, for `by: "flair"`. */
  flair: string | null;
  showRead: () => void;
  clearFlair: () => void;
  editFilters: () => void;
  editNsfw: () => void;
}

/** Pure: the copy and the way out for each filter. */
export function filteredEmptyCopy(
  hidden: HiddenPosts & { by: HiddenBy },
  /** No more pages: "here", not "loaded so far". */
  atEnd: boolean,
): {
  title: string;
  detail: string;
  icon: "checkmark-done-outline" | "pricetag-outline" | "eye-off-outline";
  action: { label: string; onPress: () => void };
} {
  const scope = atEnd ? "here" : "loaded so far";
  switch (hidden.by) {
    case "read":
      return {
        icon: "checkmark-done-outline",
        title: `You've read everything ${scope}`,
        detail: "Hide read posts is on.",
        action: { label: "Show read posts", onPress: hidden.showRead },
      };
    case "flair":
      return {
        icon: "pricetag-outline",
        title: `No ${hidden.flair} posts ${scope}`,
        detail: "This feed is filtered to one flair.",
        action: { label: "Clear flair", onPress: hidden.clearFlair },
      };
    case "nsfw":
      return {
        icon: "eye-off-outline",
        title: `Everything ${scope} is NSFW`,
        detail: "Hide NSFW posts is on.",
        action: { label: "Open setting", onPress: hidden.editNsfw },
      };
    case "filters":
      return {
        icon: "eye-off-outline",
        title: `Your filters hide everything ${scope}`,
        detail: "Muted communities, muted people and keywords stay hidden.",
        action: { label: "Edit filters", onPress: hidden.editFilters },
      };
  }
}

/**
 * Posts loaded, but a filter hid them all. Says which one and offers to undo
 * it; the footer under it offers the next page.
 */
export function FilteredEmptyView({
  hidden,
  atEnd,
}: {
  hidden: HiddenPosts & { by: HiddenBy };
  atEnd: boolean;
}) {
  const copy = filteredEmptyCopy(hidden, atEnd);
  // The skeleton turning into this is otherwise silent for VoiceOver.
  useAnnounce(`${copy.title}. ${copy.detail}`);
  return <EmptyView {...copy} />;
}
