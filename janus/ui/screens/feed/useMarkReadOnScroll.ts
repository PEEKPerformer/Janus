import { useCallback, useRef } from "react";
import type { ViewToken } from "@shopify/flash-list";

import { markAllSeen } from "../../../app/seenPosts";
import type { FeedEntry } from "../../../app/crosspostCollapse";

const indexOf = (v: ViewToken<FeedEntry>) => v.index ?? Infinity;

/**
 * "Mark read as you scroll" (Settings → Feed, off by default): a card that
 * was properly on screen and then left past the TOP is read, along with the
 * copies folded into it. One that left past the bottom (you scrolled back
 * up) isn't: you haven't got to it yet.
 *
 * Returns a stable callback for each change in what's on screen.
 */
export function useMarkReadOnScroll(
  enabled: boolean,
): (viewable: ViewToken<FeedEntry>[]) => void {
  const on = useRef(enabled);
  on.current = enabled;
  const was = useRef<ViewToken<FeedEntry>[]>([]);
  return useCallback((viewable: ViewToken<FeedEntry>[]) => {
    // A fling can leave nothing settled on screen for a moment; what was
    // there waits until it's known which way it went.
    if (viewable.length === 0) return;
    const before = was.current;
    was.current = viewable;
    if (!on.current) return;
    const top = Math.min(...viewable.map(indexOf));
    const passed = before.filter((v) => v.item && indexOf(v) < top);
    if (passed.length)
      markAllSeen(
        passed.flatMap(({ item }) =>
          [item.post, ...item.companions].map((p) => p.id),
        ),
      );
  }, []);
}
