import { useEffect, useMemo, useState } from "react";

import { topFlairs, type FlairChip } from "../../flairFilter";
import type { Community, Post } from "../../../core/model";

/**
 * Flair browsing — chips appear on community feeds whose posts carry flair
 * (data-driven: Lemmy has none, so the row never shows there). The active
 * flair resets when the community changes. Per instance.
 */
export function useFlairFilter(
  community: Community | null,
  items: Post[],
): {
  activeFlair: string | null;
  setActiveFlair: (flair: string | null) => void;
  flairChips: FlairChip[];
} {
  const [activeFlair, setActiveFlair] = useState<string | null>(null);
  useEffect(() => setActiveFlair(null), [community?.id]);
  const flairChips = useMemo(
    () => (community ? topFlairs(items) : []),
    [community?.id, items],
  );
  return { activeFlair, setActiveFlair, flairChips };
}
