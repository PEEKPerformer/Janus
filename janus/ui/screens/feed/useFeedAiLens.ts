import { useEffect, useMemo, useState } from "react";

import { isOffline } from "../../../app/offline";
import { aiLensStatus } from "../../../app/aiLensService";
import { aiQueue } from "../../../app/aiLensQueue";
import { aiLensFastPath } from "../../../app/aiLensConditions";
import { cachedVerdict, type AiVerdict } from "../../../app/aiLens";
import { getAiLensPolicy, type AiLensPolicy } from "../../../app/aiLensPolicy";
import { getPangramState } from "../../../app/pangramModel";
import { resolveCommentSort } from "../../../app/commentSortResolve";
import type { FeedEntry } from "../../../app/crosspostCollapse";
import { createAiPrefetcher, MIN_BODY_CHARS } from "../../aiPrefetch";
import type { Post } from "../../../core/model";
import type { AdapterForEntity } from "./types";

/**
 * AI Lens in the feed: judged posts wear a chip BEFORE you tap, and in
 * "ahead" (Everywhere) mode each page is judged as it loads — every post
 * body, plus the comments of the threads you're likely to open (all their
 * roots on the Neural Engine, a top slice on CPU engines) — so verdicts greet
 * you from cache. All of it rides the global inference queue below the open
 * thread and taps; the queue holds it in Low Power Mode, when the phone is
 * hot, and in the background. Leaving the feed sheds whatever hasn't run.
 *
 * Per instance: an identity token (`useState(() => ({}))`) tags this
 * screen's prefetch jobs in the shared `aiQueue`, so unmounting sheds ONLY
 * its own backlog (`shedPrefetch(owner)` — never the owner-less global shed),
 * and each instance keeps its own queue-tick subscription. The prefetcher's
 * internal seen-set is rebuilt whenever `adapterForEntity` changes identity.
 *
 * Status, policy and model sha are read on every render (not memoized).
 */
export function useFeedAiLens({
  feedEntries,
  offline,
  adapterForEntity,
  defaultCommentSort,
  rememberCommunitySort,
}: {
  feedEntries: FeedEntry[];
  offline: boolean;
  adapterForEntity: AdapterForEntity;
  defaultCommentSort: string;
  rememberCommunitySort: boolean;
}): {
  aiLensOn: boolean;
  aiAuto: AiLensPolicy["auto"];
  aiPolicy: AiLensPolicy;
  aiFeedTick: number;
  aiFeedVerdicts: Map<string, AiVerdict>;
  /** The row's "judging…" chip: ahead mode, activity shown, no verdict yet,
   * and the queue isn't holding feed work (a paused queue isn't "judging"). */
  isPending: (post: Post) => boolean;
} {
  const aiLensOn = aiLensStatus() === "ready";
  const aiPolicy = getAiLensPolicy();
  const aiAuto = aiPolicy.auto;
  const aiSha = getPangramState().sha;
  const [aiFeedTick, setAiFeedTick] = useState(0);
  // Identity token tagging this screen's prefetch jobs in the shared queue.
  const [aiPrefetchOwner] = useState(() => ({}));
  useEffect(() => {
    if (!aiLensOn) return undefined;
    return aiQueue.subscribe(() => setAiFeedTick((v) => v + 1));
  }, [aiLensOn]);
  const aiFeedVerdicts = useMemo(() => {
    const map = new Map<string, AiVerdict>();
    if (!aiLensOn) return map;
    void aiFeedTick;
    for (const e of feedEntries) {
      const text = e.post.body?.text?.trim();
      if (!text) continue;
      const hit = cachedVerdict(text, aiSha);
      if (hit) map.set(e.post.id, hit);
    }
    return map;
  }, [aiLensOn, aiFeedTick, feedEntries, aiSha]);
  const aiPrefetcher = useMemo(
    () =>
      createAiPrefetcher({
        adapterForEntity,
        resolveSort: (adapter, communityId) =>
          resolveCommentSort({
            sorts: adapter.capabilities.sorts.comment,
            preferred: defaultCommentSort,
            communityId,
            rememberCommunitySort,
          }),
        queue: aiQueue,
        owner: aiPrefetchOwner,
        isOffline: () => isOffline(),
        modelSha: aiSha,
        fast: () => aiLensFastPath(),
      }),
    [
      adapterForEntity,
      defaultCommentSort,
      rememberCommunitySort,
      aiSha,
      aiPrefetchOwner,
    ],
  );
  useEffect(() => {
    if (!aiLensOn || aiAuto !== "ahead" || offline) return;
    void aiPrefetcher(feedEntries.map((e) => e.post));
  }, [aiLensOn, aiAuto, offline, feedEntries, aiPrefetcher]);
  // Shed only THIS screen's backlog: a pushed Community screen popping must
  // leave the root feed's queued prefetch alone.
  useEffect(
    () => () => aiQueue.shedPrefetch(aiPrefetchOwner),
    [aiPrefetchOwner],
  );

  const held = aiLensOn ? aiQueue.status().paused !== null : false;
  const isPending = (post: Post) =>
    aiLensOn &&
    aiAuto === "ahead" &&
    aiPolicy.showActivity &&
    !held &&
    !aiFeedVerdicts.has(post.id) &&
    (post.body?.text?.trim().length ?? 0) >= MIN_BODY_CHARS;

  return {
    aiLensOn,
    aiAuto,
    aiPolicy,
    aiFeedTick,
    aiFeedVerdicts,
    isPending,
  };
}
