import React from "react";

import type { PostHits } from "../usePostHits";
import { DrawerRow } from "./CommunityRow";

/**
 * Says when your own settings left posts out of what was found (a search for
 * something you muted would otherwise read "No results"), and where to change
 * that.
 */
export function HiddenPostsRow({
  hits: { hidden, nsfwOnly },
  noun = "post",
  onEdit,
}: {
  hits: Pick<PostHits, "hidden" | "nsfwOnly">;
  noun?: "post" | "comment";
  onEdit: (page: "filters" | "sensitive") => void;
}) {
  if (hidden === 0) return null;
  const what = `${nsfwOnly ? "NSFW " : ""}${noun}${hidden === 1 ? "" : "s"}`;
  return (
    <DrawerRow
      title={
        nsfwOnly
          ? `${hidden} ${what} hidden`
          : `${hidden} ${what} hidden by your filters`
      }
      icon="eye-off-outline"
      hint="Opens the settings that hide them"
      onPress={() => onEdit(nsfwOnly ? "sensitive" : "filters")}
      testID="hidden-posts"
    />
  );
}
