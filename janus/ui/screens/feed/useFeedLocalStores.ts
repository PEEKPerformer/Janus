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
 */
export function useFeedLocalStores(): {
  seenReady: boolean;
} {
  const [seenReady, setSeenReady] = useState(false);
  useEffect(() => {
    void initSeenPosts().then(() => setSeenReady(true));
    void initThreadVisits();
    void initReadLater();
    void initThreadSeries();
  }, []);
  return { seenReady };
}
