import { useEffect, useMemo, useState } from "react";

import { cachedVerdict, noteVerdictItem, type AiVerdict } from "../app/aiLens";
import { aiQueue } from "../app/aiLensQueue";
import { getAiLensPolicy } from "../app/aiLensPolicy";
import { noteAiVerdict, type AiStrikeSubject } from "../app/aiLensAutoMute";
import { aiLensStatus } from "../app/aiLensService";
import { getPangramState } from "../app/pangramModel";
import { MIN_BODY_CHARS } from "./aiPrefetch";

/**
 * AI Lens verdicts for any list of posts/comments shown outside the feed and
 * thread (a profile's posts + comments, inbox replies): read from the verdict
 * cache, and — in "Everywhere" mode — anything unjudged is queued at prefetch
 * priority, owned by the calling screen (unmount cancels it). The queue's
 * guardrails (Low Power, thermal, background) apply as everywhere else.
 *
 *   const ai = useAiLensVerdicts(items.map((p) => ({ id: p.id, text: p.body?.text })));
 *   <PostCard aiVerdict={ai.verdicts.get(p.id)} showHumanChip={ai.showHuman} … />
 *
 * Returns an empty map (and queues nothing) until AI Lens is installed.
 */
export function useAiLensVerdicts(
  items: {
    id: string;
    text?: string | null;
    /** Who wrote it — lets a strike-grade verdict count toward auto-mute. */
    strike?: AiStrikeSubject | null;
  }[],
): { verdicts: Map<string, AiVerdict>; showHuman: boolean; on: boolean } {
  const on = aiLensStatus() === "ready";
  const policy = getAiLensPolicy();
  const sha = getPangramState().sha;
  const [owner] = useState(() => ({}));
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!on) return undefined;
    return aiQueue.subscribe(() => setTick((n) => n + 1));
  }, [on]);
  useEffect(() => () => aiQueue.cancel(owner), [owner]);

  // A stable key so a re-render with the same rows doesn't re-scan.
  const key = items.map((i) => i.id).join("|");
  const verdicts = useMemo(() => {
    const map = new Map<string, AiVerdict>();
    if (!on) return map;
    void tick;
    for (const i of items) {
      const text = i.text?.trim();
      if (!text) continue;
      const hit = cachedVerdict(text, sha);
      if (hit) map.set(i.id, hit);
    }
    return map;
    // `key` stands in for `items` (a fresh array each render).
  }, [on, tick, key, sha]);

  // Auto-mute strikes (opt-in; idempotent, non-strike-grade dropped first).
  const autoMuteOn = on && policy.autoMute.enabled;
  useEffect(() => {
    if (!autoMuteOn) return;
    for (const i of items) {
      const v = i.strike ? verdicts.get(i.id) : undefined;
      if (v) noteAiVerdict(i.strike, v);
    }
    // `key` stands in for `items`; `verdicts` changes when one lands.
  }, [autoMuteOn, verdicts, key]);

  // All-time stats: attribute this session's fresh verdicts to their item.
  useEffect(() => {
    for (const i of items)
      if (verdicts.has(i.id))
        noteVerdictItem(i.text, {
          id: i.id,
          community: i.strike?.community,
        });
    // `key` stands in for `items`; `verdicts` changes when one lands.
  }, [verdicts, key]);

  const everywhere = on && policy.auto === "ahead";
  useEffect(() => {
    if (!everywhere) return;
    for (const i of items) {
      const text = i.text?.trim() ?? "";
      if (text.length < MIN_BODY_CHARS || cachedVerdict(text, sha)) continue;
      // Speculative: a cancelled (unmounted) or failed check costs nothing.
      aiQueue.run(text, 2, owner).catch(() => {});
    }
  }, [everywhere, key, sha, owner]);

  return { verdicts, showHuman: policy.showHuman, on };
}
