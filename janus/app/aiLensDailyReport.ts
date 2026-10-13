import { createMMKV } from "react-native-mmkv";

import { lifetimeStats, type LifetimeStats } from "./aiLensLifetime";
import { localDay } from "./aiLensStats";
import { isAnalyticsEnabled, track, type EventProps } from "./analytics";

/**
 * `ai_lens_judged` — a once-a-day, counts-only aggregate of what AI Lens
 * judged since the last report (posts vs. comments, the likely-AI share), so
 * PostHog can confirm post bodies are judged at all without a per-verdict
 * stream. Derived from the all-time stats (aiLensLifetime) as a delta against
 * a stored baseline; while analytics are off the baseline just follows along,
 * so the first report after opting in only covers time since consent.
 */

export interface JudgedBaseline {
  /** Local day (YYYY-MM-DD) the baseline was taken. */
  day: string;
  /** The stats' `since` — a "Reset stats" changes it. */
  since: number;
  backfilled: number;
  posts: number;
  comments: number;
  judged: number;
  ai: number;
  tooShort: number;
}

const store = createMMKV({ id: "janus.analyticsDaily.v1" });
const KEY = "aiLensJudged";

export function baselineOf(s: LifetimeStats, day: string): JudgedBaseline {
  return {
    day,
    since: s.since,
    backfilled: s.backfilled,
    posts: s.kinds.post,
    comments: s.kinds.comment,
    judged: s.judged,
    ai: s.likelyAi,
    tooShort: s.tooShort,
  };
}

/**
 * Pure core: what to send (or null) and the baseline to store next. Nothing
 * is sent on the first day seen, the same day twice, after a stats reset or a
 * backfill (those aren't new judgements), or when nothing was judged.
 */
export function judgedReport(
  stats: LifetimeStats,
  base: JudgedBaseline | null,
  today: string,
): { props: EventProps<"ai_lens_judged"> | null; next: JudgedBaseline } {
  const snap = baselineOf(stats, today);
  if (!base || base.since !== snap.since || base.backfilled !== snap.backfilled)
    return { props: null, next: snap };
  if (base.day === today) return { props: null, next: base };
  const d = {
    posts: snap.posts - base.posts,
    comments: snap.comments - base.comments,
    judged: snap.judged - base.judged,
    ai: snap.ai - base.ai,
    tooShort: snap.tooShort - base.tooShort,
  };
  if (Object.values(d).some((v) => v < 0)) return { props: null, next: snap };
  if (d.judged + d.posts + d.comments + d.tooShort === 0)
    return { props: null, next: snap };
  return {
    props: {
      posts: d.posts,
      comments: d.comments,
      judged: d.judged,
      ai_share: d.judged > 0 ? Math.round((d.ai / d.judged) * 100) / 100 : 0,
      too_short: d.tooShort,
    },
    next: snap,
  };
}

function readBaseline(): JudgedBaseline | null {
  try {
    const raw = store.getString(KEY);
    return raw ? (JSON.parse(raw) as JudgedBaseline) : null;
  } catch {
    return null;
  }
}

/** Run on launch/foreground: sends at most one `ai_lens_judged` per day. */
export function maybeReportAiLensJudged(now: number = Date.now()): void {
  try {
    const today = localDay(now);
    const base = isAnalyticsEnabled() ? readBaseline() : null;
    const { props, next } = judgedReport(lifetimeStats(now), base, today);
    if (props) track("ai_lens_judged", props);
    if (next !== base) store.set(KEY, JSON.stringify(next));
  } catch {
    /* analytics must never take the app down */
  }
}
