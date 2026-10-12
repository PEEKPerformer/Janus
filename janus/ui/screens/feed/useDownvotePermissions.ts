import { useEffect, useState } from "react";

import type { SourceAdapter } from "../../../core/adapter";
import type { Post } from "../../../core/model";

/**
 * Per-instance downvote permission (Hexbear disables them); default allow.
 * Probes each pooled adapter once — the effect re-runs only when `poolKey`
 * changes (deps `[poolKey]`; `activePool` and the probed map are read
 * through the closure on purpose).
 *
 * Returns a fresh `allowDownvote(post)` closure every render.
 */
export function useDownvotePermissions(
  activePool: SourceAdapter[],
  poolKey: string,
): (p: Post) => boolean {
  const [downvotesByKey, setDownvotesByKey] = useState<Record<string, boolean>>(
    {},
  );

  // Probe each pooled adapter once for whether downvotes are enabled there.
  useEffect(() => {
    let cancelled = false;
    for (const a of activePool) {
      const key = `${a.source}:${a.instance}`;
      if (key in downvotesByKey) continue;
      if (a.getDownvotesEnabled) {
        a.getDownvotesEnabled()
          .then((v) => {
            if (!cancelled) setDownvotesByKey((d) => ({ ...d, [key]: v }));
          })
          .catch(() => {});
      } else {
        setDownvotesByKey((d) => ({ ...d, [key]: true }));
      }
    }
    return () => {
      cancelled = true;
    };
  }, [poolKey]);

  return (p: Post) => downvotesByKey[`${p.source}:${p.instance}`] ?? true;
}
