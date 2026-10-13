import { useEffect, useMemo, useRef, useState } from "react";

import { isOffline } from "../../../app/offline";
import { aiLensStatus } from "../../../app/aiLensService";
import { aiQueue } from "../../../app/aiLensQueue";
import {
  aiLensFastPath,
  readConditions,
  throttleFor,
} from "../../../app/aiLensConditions";
import {
  cachedVerdict,
  noteVerdictItem,
  unjudgeableReason,
  type AiVerdict,
} from "../../../app/aiLens";
import { getAiLensPolicy, type AiLensPolicy } from "../../../app/aiLensPolicy";
import { noteAiVerdict, subjectFromPost } from "../../../app/aiLensAutoMute";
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
 *
 * Re-renders are change-driven: a queue tick re-reads the visible verdicts
 * (parsed objects are memoized by key in aiLens.ts, so an unchanged verdict
 * is the same object) and bumps `aiFeedTick` only when one actually landed or
 * the queue's hold flipped. While the screen is unfocused, ticks are ignored.
 */
export function useFeedAiLens({
  feedEntries,
  offline,
  adapterForEntity,
  defaultCommentSort,
  rememberCommunitySort,
  navigation,
}: {
  feedEntries: FeedEntry[];
  offline: boolean;
  adapterForEntity: AdapterForEntity;
  defaultCommentSort: string;
  rememberCommunitySort: boolean;
  /**
   * The screen's navigation (focus state + events). Under a pushed thread the
   * feed stays mounted; while it's unfocused, queue ticks do no work at all
   * and it catches up once on focus.
   */
  navigation?: FocusNav;
}): {
  aiLensOn: boolean;
  aiAuto: AiLensPolicy["auto"];
  aiPolicy: AiLensPolicy;
  aiFeedTick: number;
  aiFeedVerdicts: Map<string, AiVerdict>;
  /** The row's "judging…" chip: ahead mode, activity shown, no verdict yet,
   * the text can still be judged (not too short, didn't fail), and the queue
   * isn't holding feed work (a paused queue isn't "judging"). */
  isPending: (post: Post) => boolean;
} {
  const aiLensOn = aiLensStatus() === "ready";
  const aiPolicy = getAiLensPolicy();
  const aiAuto = aiPolicy.auto;
  const aiSha = getPangramState().sha;
  // Bumped only when the visible verdicts (or the queue's hold) ACTUALLY
  // change — not on every queue tick, which used to re-render the whole feed
  // every ~150 ms while the lane was busy (even under an open thread).
  const [aiFeedTick, setAiFeedTick] = useState(0);
  // Identity token tagging this screen's prefetch jobs in the shared queue.
  const [aiPrefetchOwner] = useState(() => ({}));
  const latest = useRef<Map<string, AiVerdict>>(new Map());
  const aiFeedVerdicts = useMemo(() => {
    void aiFeedTick;
    const next = aiLensOn
      ? buildVerdicts(feedEntries, aiSha)
      : new Map<string, AiVerdict>();
    // Same verdicts (cachedVerdict hands back the same objects) → the same
    // Map, so nothing downstream sees a change.
    const out = sameVerdicts(latest.current, next) ? latest.current : next;
    latest.current = out;
    return out;
  }, [aiLensOn, aiFeedTick, feedEntries, aiSha]);
  // Auto-mute strikes (opt-in): every verdict the feed shows is a candidate.
  // Cheap and idempotent — the ledger drops non-strike-grade verdicts first
  // and remembers what it already counted.
  const autoMuteOn = aiPolicy.autoMute.enabled;
  useEffect(() => {
    if (!autoMuteOn || !aiFeedVerdicts.size) return;
    for (const e of feedEntries) {
      const v = aiFeedVerdicts.get(e.post.id);
      if (v) noteAiVerdict(subjectFromPost(e.post), v);
    }
  }, [autoMuteOn, aiFeedVerdicts, feedEntries]);
  // All-time stats: attribute this session's fresh verdicts to their post
  // (kind, source, community). Free unless one is waiting for its context.
  useEffect(() => {
    for (const e of feedEntries)
      if (aiFeedVerdicts.has(e.post.id))
        noteVerdictItem(e.post.body?.text, {
          id: e.post.id,
          community: e.post.community,
        });
  }, [aiFeedVerdicts, feedEntries]);
  const held = aiLensOn ? feedTierHeld() : false;
  const heldRef = useRef(held);
  heldRef.current = held;
  const navRef = useRef(navigation);
  navRef.current = navigation;
  useEffect(() => {
    if (!aiLensOn) return undefined;
    const check = () => {
      if (navRef.current?.isFocused?.() === false) return;
      const nowHeld = feedTierHeld();
      if (
        nowHeld !== heldRef.current ||
        !sameVerdicts(latest.current, buildVerdicts(feedEntries, aiSha))
      )
        setAiFeedTick((v) => v + 1);
    };
    const offQueue = aiQueue.subscribe(check);
    // Catch up on whatever landed while a thread covered the feed.
    const offFocus = navRef.current?.addListener?.("focus", check);
    return () => {
      offQueue();
      offFocus?.();
    };
  }, [aiLensOn, feedEntries, aiSha]);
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
        isHeld: () =>
          throttleFor(3, readConditions(), aiLensFastPath()).pause !== null,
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
  // Offline too: judging is on-device (the pack's posts get chips); the
  // prefetcher skips its network tier by itself when offline.
  useEffect(() => {
    if (!aiLensOn || aiAuto !== "ahead") return;
    void aiPrefetcher(feedEntries.map((e) => e.post));
  }, [aiLensOn, aiAuto, offline, feedEntries, aiPrefetcher]);
  // Shed only THIS screen's backlog: a pushed Community screen popping must
  // leave the root feed's queued prefetch alone.
  useEffect(
    () => () => aiQueue.shedPrefetch(aiPrefetchOwner),
    [aiPrefetchOwner],
  );

  const isPending = (post: Post) => {
    if (
      !aiLensOn ||
      aiAuto !== "ahead" ||
      !aiPolicy.showActivity ||
      held ||
      aiFeedVerdicts.has(post.id)
    )
      return false;
    const text = post.body?.text?.trim() ?? "";
    return (
      text.length >= MIN_BODY_CHARS && unjudgeableReason(text, aiSha) === null
    );
  };

  return {
    aiLensOn,
    aiAuto,
    aiPolicy,
    aiFeedTick,
    aiFeedVerdicts,
    isPending,
  };
}

/**
 * Is the feed's tier held right now? The queue's own `paused` only reflects
 * its most urgent job — in Low Power Mode an open thread's jobs (which still
 * run) cleared it, and the feed's held rows read "judging…" again.
 */
function feedTierHeld(): boolean {
  return (
    aiQueue.status().paused !== null ||
    throttleFor(2, readConditions(), aiLensFastPath()).pause !== null
  );
}

/** Focus surface of a screen's `navigation` (optional in tests). */
export interface FocusNav {
  isFocused?: () => boolean;
  addListener?: (event: "focus", cb: () => void) => () => void;
}

function buildVerdicts(
  entries: FeedEntry[],
  sha: string | undefined,
): Map<string, AiVerdict> {
  const map = new Map<string, AiVerdict>();
  for (const e of entries) {
    const text = e.post.body?.text?.trim();
    if (!text) continue;
    const hit = cachedVerdict(text, sha);
    if (hit) map.set(e.post.id, hit);
  }
  return map;
}

function sameVerdicts(
  a: Map<string, AiVerdict>,
  b: Map<string, AiVerdict>,
): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of b) if (a.get(k) !== v) return false;
  return true;
}
