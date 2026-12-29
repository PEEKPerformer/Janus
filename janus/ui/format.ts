/** Small pure formatters. `relativeTime` takes `now` for deterministic tests. */

export function compactNumber(n: number): string {
  if (!Number.isFinite(n)) return "0";
  const abs = Math.abs(n);
  if (abs < 1000) return String(Math.round(n));
  // Use the "m" unit once we'd otherwise round up to 1000k (e.g. 999,999 -> "1m").
  if (abs < 999_500) {
    const v = n / 1000;
    return `${v.toFixed(Math.abs(v) < 10 ? 1 : 0).replace(/\.0$/, "")}k`;
  }
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}m`;
}

export function relativeTime(
  timestampMs: number,
  now: number = Date.now(),
): string {
  if (!timestampMs) return "";
  const secs = Math.max(0, Math.floor((now - timestampMs) / 1000));
  if (secs < 45) return "now";
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  const weeks = Math.floor(days / 7);
  if (weeks < 52) return `${weeks}w`;
  // Never emit "0y": anything past the weeks range is at least a year.
  return `${Math.max(1, Math.floor(days / 365))}y`;
}

/**
 * VoiceOver form of {@link compactNumber}: "1.2 thousand", "3 million", "42".
 * Use it in accessibility labels/values; VoiceOver reads "1.2k" as "1.2 k".
 */
export function spokenCount(n: number): string {
  if (!Number.isFinite(n)) return "0";
  const abs = Math.abs(n);
  if (abs < 1000) return String(Math.round(n));
  if (abs < 999_500) {
    const v = n / 1000;
    return `${v.toFixed(Math.abs(v) < 10 ? 1 : 0).replace(/\.0$/, "")} thousand`;
  }
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")} million`;
}

/** "1 point" / "1.2k points": the same, as it's shown. */
export function compactQuantity(
  n: number,
  singular: string,
  plural = `${singular}s`,
): string {
  return `${compactNumber(n)} ${Math.round(n) === 1 ? singular : plural}`;
}

/** "1 point" / "1.2 thousand points": a spoken count with a pluralised noun. */
export function spokenQuantity(
  n: number,
  singular: string,
  plural = `${singular}s`,
): string {
  return `${spokenCount(n)} ${Math.round(n) === 1 ? singular : plural}`;
}

/**
 * VoiceOver form of {@link relativeTime}: "just now", "5 minutes ago",
 * "1 hour ago", "3 weeks ago", "2 years ago". Same buckets as the compact
 * form, so the label and the visible "5m" always agree. VoiceOver reads "5m"
 * as "5 meters", so labels must use this.
 */
export function spokenRelativeTime(
  timestampMs: number,
  now: number = Date.now(),
): string {
  if (!timestampMs) return "";
  const secs = Math.max(0, Math.floor((now - timestampMs) / 1000));
  if (secs < 45) return "just now";
  const mins = Math.floor(secs / 60);
  const ago = (v: number, unit: string) =>
    `${v} ${unit}${v === 1 ? "" : "s"} ago`;
  if (mins < 60) return ago(Math.max(1, mins), "minute");
  const hours = Math.floor(mins / 60);
  if (hours < 24) return ago(hours, "hour");
  const days = Math.floor(hours / 24);
  if (days < 7) return ago(days, "day");
  const weeks = Math.floor(days / 7);
  if (weeks < 52) return ago(weeks, "week");
  return ago(Math.max(1, Math.floor(days / 365)), "year");
}
