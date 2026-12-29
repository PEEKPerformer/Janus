import { useEffect, useMemo, useRef, useState } from "react";

import { filterByFlair, topFlairs, type FlairChip } from "../../flairFilter";
import type { Community, Post } from "../../../core/model";

/**
 * Flair browsing — chips appear on community feeds whose posts carry flair
 * (data-driven: Lemmy has none, so the row never shows there). The active
 * flair resets when the community changes. Per instance.
 *
 * The active flair always has its chip, even when no loaded post wears it
 * (another sort, a refresh): without it nothing would say why the list is
 * empty or turn it off. Chips keep their places as pages load, so the row
 * doesn't reshuffle under a finger.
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
  const placed = useRef<{ id?: string; order: string[] }>({ order: [] });
  const flairChips = useMemo(() => {
    if (!community) return [];
    const chips = topFlairs(items);
    if (activeFlair && !chips.some((c) => c.text === activeFlair))
      chips.push({
        text: activeFlair,
        count: filterByFlair(items, activeFlair).length,
      });
    if (placed.current.id !== community.id)
      placed.current = { id: community.id, order: [] };
    const { order } = placed.current;
    for (const c of chips) if (!order.includes(c.text)) order.push(c.text);
    return chips.sort((a, b) => order.indexOf(a.text) - order.indexOf(b.text));
  }, [community?.id, items, activeFlair]);
  return { activeFlair, setActiveFlair, flairChips };
}
