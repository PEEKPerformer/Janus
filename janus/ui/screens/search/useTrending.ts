import { useCallback, useEffect, useState } from "react";

import {
  AggregateFeedError,
  sourceFailure,
  type SourceFailure,
} from "../../feedFailures";
import { interleaveN } from "../../unifiedFeed";
import type { SourceAdapter } from "../../../core/adapter";
import type { Community } from "../../../core/model";

const NONE: { communities: Community[]; failures: SourceFailure[] } = {
  communities: [],
  failures: [],
};

/**
 * Popular communities from each source, for the Communities tab before you
 * type. Asked once, the first time the tab shows them. A source that failed is
 * named; when all did there's an error to retry, not an empty tab.
 */
export function useTrending(
  sources: SourceAdapter[],
  wanted: boolean,
): {
  communities: Community[];
  loading: boolean;
  failures: SourceFailure[];
  error?: Error;
  retry: () => void;
} {
  const from = sources.map((s) => `${s.source}:${s.instance}`).join(",");
  const [got, setGot] = useState<{ from: string } & typeof NONE>();
  const [attempt, setAttempt] = useState(0);
  const have = got?.from === from ? got : undefined;
  const need = wanted && !have;

  useEffect(() => {
    if (!need) return;
    let alive = true;
    void Promise.allSettled(
      sources.map((s) =>
        Promise.resolve().then(() => s.getTrendingCommunities?.() ?? []),
      ),
    ).then((settled) => {
      if (!alive) return;
      const seen = new Set<string>();
      setGot({
        from,
        // Popular on two Lemmy instances is one community.
        communities: interleaveN(
          settled.map((r) => (r.status === "fulfilled" ? r.value : [])),
        ).filter((c) => {
          const k = c.dedupKey || c.id;
          return !seen.has(k) && !!seen.add(k);
        }),
        failures: settled.flatMap((r, i) =>
          r.status === "rejected" ? [sourceFailure(sources[i], r.reason)] : [],
        ),
      });
    });
    return () => {
      alive = false;
    };
  }, [need, from, attempt]);

  const retry = useCallback(() => {
    setGot(undefined);
    setAttempt((n) => n + 1);
  }, []);
  const { communities, failures } = have ?? NONE;
  const allFailed = !!have && failures.length === sources.length;
  return {
    communities,
    loading: need,
    failures: allFailed ? [] : failures,
    error: !allFailed
      ? undefined
      : failures.length === 1
        ? failures[0].error
        : new AggregateFeedError(failures),
    retry,
  };
}
