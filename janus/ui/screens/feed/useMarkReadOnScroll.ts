import { useCallback, useRef } from "react";
import type { ViewToken } from "@shopify/flash-list";

import { markPostsSeen } from "../../../app/seenPosts";
import type { FeedEntry } from "../../../app/crosspostCollapse";

const indexOf = (v: ViewToken<FeedEntry>) => v.index ?? Infinity;

/**
 * "Mark read as you scroll" (Settings → Feed, off by default): a card that
 * was properly on screen and then left past the TOP is read, along with the
 * copies folded into it. One that left past the bottom (you scrolled back
 * up) isn't: you haven't got to it yet.
 *
 * Only the rows' numbers are kept. The list reports a change in which rows are
 * on screen, not in what they hold, so after a refresh at the top the posts it
 * last told us about aren't the ones you then scroll past.
 *
 * Returns a stable callback for each change in what's on screen.
 */
export function useMarkReadOnScroll(
  enabled: boolean,
  entries: readonly FeedEntry[],
): (viewable: ViewToken<FeedEntry>[]) => void {
  const latest = useRef({ enabled, entries });
  latest.current = { enabled, entries };
  const was = useRef<number[]>([]);
  return useCallback((viewable: ViewToken<FeedEntry>[]) => {
    // A fling can leave nothing settled on screen for a moment; what was
    // there waits until it's known which way it went.
    if (viewable.length === 0) return;
    const before = was.current;
    was.current = viewable.map(indexOf);
    if (!latest.current.enabled) return;
    const top = Math.min(...was.current);
    const passed = before.flatMap(
      (row) => (row < top && latest.current.entries[row]) || [],
    );
    if (passed.length)
      markPostsSeen(passed.flatMap((e) => [e.post, ...e.companions]));
  }, []);
}
