import { useEffect, useState } from "react";

import { initSeenPosts } from "../../../app/seenPosts";
import { initThreadVisits } from "../../../app/threadVisits";
import { initReadLater } from "../../../app/readLater";
import { initThreadSeries } from "../../../app/threadSeries";

/**
 * Load the on-device "seen" set once, so hide-seen can filter synchronously,
 * and thread visits so cards can badge "+N new comments" synchronously too
 * (plus Read Later and followed thread series). The stores are shared
 * singletons with idempotent init.
 *
 * `seriesVersion` is per instance and bumps when this screen changes a
 * followed series — `threadSeries` has no subscription, so another mounted
 * feed's strip can go stale until it re-renders for another reason
 * (preserved quirk).
 */
export function useFeedLocalStores(): {
  seenReady: boolean;
  seriesVersion: number;
  bumpSeriesVersion: () => void;
} {
  const [seenReady, setSeenReady] = useState(false);
  const [seriesVersion, setSeriesVersion] = useState(0);
  useEffect(() => {
    void initSeenPosts().then(() => setSeenReady(true));
    void initThreadVisits();
    void initReadLater();
    void initThreadSeries().then(() => setSeriesVersion((v) => v + 1));
  }, []);
  return {
    seenReady,
    seriesVersion,
    bumpSeriesVersion: () => setSeriesVersion((v) => v + 1),
  };
}
