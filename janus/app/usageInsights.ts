import { dayKey, shiftDayKey, type UsageStats } from "./usageStats";

/**
 * Read-side derivations for "Your Janus": the weekly chart, favorite hour,
 * Reddit/Lemmy share and durations. Pure — `now` is always injectable.
 */

export interface WeekBucket {
  /** First local day of the window ("YYYY-MM-DD"). */
  start: string;
  /** Last local day of the window (today for the newest). */
  end: string;
  minutes: number;
}

/**
 * Foreground minutes in rolling 7-day windows ending today, oldest first
 * (`weeks` buckets; the newest is "this week" = the last 7 days).
 */
export function weeklyMinutes(
  s: UsageStats,
  now: number,
  weeks = 8,
): WeekBucket[] {
  const today = dayKey(now);
  const out: WeekBucket[] = [];
  for (let w = weeks - 1; w >= 0; w--) {
    const end = shiftDayKey(today, -7 * w);
    const start = shiftDayKey(end, -6);
    let ms = 0;
    for (let d = 0; d < 7; d++) ms += s.dayMs[shiftDayKey(start, d)] ?? 0;
    out.push({ start, end, minutes: Math.round(ms / 60000) });
  }
  return out;
}

/** Below this much tracked time a "favorite hour" is noise. */
export const FAVORITE_HOUR_MIN_MS = 30 * 60 * 1000;

/** The local hour (0–23) you spend the most time in, or null if too little data. */
export function favoriteHour(s: UsageStats): number | null {
  let best = -1;
  let bestMs = 0;
  let total = 0;
  s.hourMs.forEach((ms, h) => {
    total += ms;
    if (ms > bestMs) {
      bestMs = ms;
      best = h;
    }
  });
  return total >= FAVORITE_HOUR_MIN_MS && best >= 0 ? best : null;
}

/** "9 PM" / "21:00", per the device locale. */
export function hourLabel(h: number): string {
  const d = new Date(2020, 0, 1, h, 0, 0);
  try {
    return d.toLocaleTimeString([], { hour: "numeric" });
  } catch {
    return `${h}:00`;
  }
}

export interface ReadingShare {
  reddit: number;
  lemmy: number;
  /** 0..1 */
  redditShare: number;
  total: number;
}

/** Reddit vs Lemmy share of what you read: posts seen + threads opened. */
export function readingShare(s: UsageStats): ReadingShare | null {
  const reddit = s.seenBySource.reddit + s.openedBySource.reddit;
  const lemmy = s.seenBySource.lemmy + s.openedBySource.lemmy;
  const total = reddit + lemmy;
  if (total <= 0) return null;
  return { reddit, lemmy, total, redditShare: reddit / total };
}

/** "3h 20m", "45m", "<1m" for display. */
export function formatDuration(ms: number): string {
  const mins = Math.floor(Math.max(0, ms) / 60000);
  if (mins < 1) return ms > 0 ? "<1m" : "0m";
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h === 0) return `${m}m`;
  if (h >= 100 || m === 0) return `${h.toLocaleString("en-US")}h`;
  return `${h}h ${m}m`;
}

/** VoiceOver: "3 hours 20 minutes" ("3h" reads as "3 h"). */
export function spokenDuration(ms: number): string {
  const mins = Math.floor(Math.max(0, ms) / 60000);
  if (mins < 1) return ms > 0 ? "less than a minute" : "0 minutes";
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  const unit = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  if (h === 0) return unit(m, "minute");
  if (h >= 100 || m === 0) return unit(h, "hour");
  return `${unit(h, "hour")} ${unit(m, "minute")}`;
}

/** Month + day ("Oct 6") for a day key, per the device locale. */
export function shortDay(key: string): string {
  const [y, m, d] = key.split("-").map(Number);
  const date = new Date(y, m - 1, d, 12);
  try {
    return date.toLocaleDateString([], { month: "short", day: "numeric" });
  } catch {
    return `${m}/${d}`;
  }
}

/** "Oct 6, 2026" — for "Since …". */
export function longDate(ms: number): string {
  const date = new Date(ms);
  try {
    return date.toLocaleDateString([], {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  } catch {
    return dayKey(ms);
  }
}
