import { createMMKV } from "react-native-mmkv";

/**
 * Today's AI Lens tally for the settings status card: how many texts were
 * actually judged by the model (cache hits don't count — they cost nothing)
 * and the running mean forward-pass time, so "how fast is it on MY phone"
 * is answered by real use, not only by the one-off speed test.
 *
 * Day boundaries are local-time; a new day starts a fresh tally.
 */

export interface AiLensDayStats {
  /** Local date, YYYY-MM-DD. */
  day: string;
  judged: number;
  /** Mean milliseconds per 512-token window (forward pass), 0 when none. */
  meanWindowMs: number;
  windows: number;
}

const store = createMMKV({ id: "janus.aiLensStats.v1" });
const KEY = "today";

export function localDay(now: number): string {
  const d = new Date(now);
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

const empty = (day: string): AiLensDayStats => ({
  day,
  judged: 0,
  meanWindowMs: 0,
  windows: 0,
});

export function todayStats(now = Date.now()): AiLensDayStats {
  const day = localDay(now);
  try {
    const raw = store.getString(KEY);
    if (!raw) return empty(day);
    const parsed = JSON.parse(raw) as AiLensDayStats;
    return parsed.day === day ? parsed : empty(day);
  } catch {
    return empty(day);
  }
}

/**
 * Record one real judgement: `windows` forward passes that took `ms` in
 * total. Called by the detector after the engine returns (never for cache
 * hits or too-short refusals).
 */
export function noteJudged(
  ms: number,
  windows: number,
  now = Date.now(),
): void {
  const cur = todayStats(now);
  const w = Math.max(1, windows);
  const totalWindows = cur.windows + w;
  const next: AiLensDayStats = {
    day: cur.day,
    judged: cur.judged + 1,
    windows: totalWindows,
    meanWindowMs:
      (cur.meanWindowMs * cur.windows + Math.max(0, ms)) / totalWindows,
  };
  try {
    store.set(KEY, JSON.stringify(next));
  } catch {
    /* best-effort */
  }
}
