import * as SecureStore from "expo-secure-store";
import { createMMKV } from "react-native-mmkv";
import {
  isAccountSource,
  type AccountSource,
  type SourceKind,
} from "../core/ids";

/**
 * "Your Janus" — private, on-device, all-time usage tallies: distance
 * scrolled, posts seen, threads opened, votes, time in app, streaks… Never
 * content (no ids, titles or communities), never uploaded, opt-out-able
 * ({@link setUsageTracking}) and resettable. Source-agnostic: a vote is a vote
 * whether it landed on Reddit or Lemmy; only the Reddit/Lemmy reading share
 * keeps the network.
 *
 * Cost model (scroll handlers call in here ~15×/s): every `note*` call only
 * adds numbers to an in-memory pending delta — no setState, no disk. The
 * delta is folded into the MMKV blob by {@link flushUsage}, which runs at most
 * every {@link FLUSH_MS} while something is pending, on every session tick and
 * when the app backgrounds ({@link usageSessionEnd}).
 *
 * Storage: one JSON blob in MMKV (`janus.usageStats.v2`). Builds ≤0.7 kept
 * four counters in the Keychain (`janus.usageStats.v1`); {@link
 * migrateLegacyUsage} folds them in once.
 */

const LEGACY_KEY = "janus.usageStats.v1";
const store = createMMKV({ id: "janus.usageStats.v2" });
const STATS_KEY = "stats";
const ENABLED_KEY = "enabled";
const MIGRATED_KEY = "migratedLegacy";

/** Pending deltas reach disk at most this often (and on background). */
export const FLUSH_MS = 5000;
/** One foreground session counts at most this long (an app left open on a stand). */
export const SESSION_CAP_MS = 3 * 60 * 60 * 1000;
/**
 * The most one tick may add. Ticks come every ~30 s while active; a longer
 * gap means JS was suspended without an AppState event — don't count it.
 */
export const MAX_TICK_GAP_MS = 90 * 1000;
/** Per-day time is kept this long (the weekly chart needs 8 weeks). */
export const DAY_KEEP = 120;

export const USAGE_COUNTERS = [
  "postsOpened",
  "postsSeen",
  "commentsRead",
  "imagesViewed",
  "videosPlayed",
  "votesCast",
  "upvotes",
  "downvotes",
  "commentsPosted",
  "postsCreated",
  "saves",
  "packsBuilt",
] as const;
export type UsageCounter = (typeof USAGE_COUNTERS)[number];

export type ScrollSurface =
  | "feed"
  | "gallery"
  | "thread"
  | "reel"
  | "profile"
  | "inbox"
  | "search";
/** The two the "Reddit and Lemmy" share is between; others only add up. */
export type UsageSource = AccountSource;

export type UsageStats = Record<UsageCounter, number> & {
  /** Epoch ms of the first recorded activity, for "Since …" (0 = none yet). */
  since: number;
  /** Total |Δ| scrolled, in points (converted to distance at display time). */
  scrollPoints: number;
  scrollBySurface: Partial<Record<ScrollSurface, number>>;
  /** Foreground time (capped per session). */
  foregroundMs: number;
  /** Foreground time while offline — reading from a Plane Mode pack. */
  offlineMs: number;
  seenBySource: Record<UsageSource, number>;
  openedBySource: Record<UsageSource, number>;
  /** Foreground ms per local hour of day (24 bins). */
  hourMs: number[];
  /** Foreground ms per local day ("YYYY-MM-DD"), last {@link DAY_KEEP} days. */
  dayMs: Record<string, number>;
  activeDays: number;
  /** Local day key of the latest active day ("" = never). */
  lastActiveDay: string;
  /** Streak ending on `lastActiveDay` (see {@link displayStreak}). */
  currentStreak: number;
  longestStreak: number;
};

/** What one batch adds. Every field optional; all amounts ≥ 0. */
export interface UsageDelta {
  counters?: Partial<Record<UsageCounter, number>>;
  scroll?: Partial<Record<ScrollSurface, number>>;
  seen?: Partial<Record<UsageSource, number>>;
  opened?: Partial<Record<UsageSource, number>>;
  foregroundMs?: number;
  offlineMs?: number;
  /** Count today as an active day. */
  active?: boolean;
}

export function emptyUsageStats(): UsageStats {
  const counters = Object.fromEntries(
    USAGE_COUNTERS.map((c) => [c, 0]),
  ) as Record<UsageCounter, number>;
  return {
    ...counters,
    since: 0,
    scrollPoints: 0,
    scrollBySurface: {},
    foregroundMs: 0,
    offlineMs: 0,
    seenBySource: { reddit: 0, lemmy: 0 },
    openedBySource: { reddit: 0, lemmy: 0 },
    hourMs: new Array<number>(24).fill(0),
    dayMs: {},
    activeDays: 0,
    lastActiveDay: "",
    currentStreak: 0,
    longestStreak: 0,
  };
}

// ---------------------------------------------------------------------------
// Local-day math (timezone-safe: built from local Date fields, never by
// adding 86 400 000 ms, so DST days are still one day).

/** Local calendar day as "YYYY-MM-DD" (zero-padded, so keys sort as strings). */
export function dayKey(ms: number): string {
  const d = new Date(ms);
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

/** The day key `n` local days after `key` (negative = before). */
export function shiftDayKey(key: string, n: number): string {
  const [y, m, d] = key.split("-").map(Number);
  // Noon avoids any DST-midnight ambiguity.
  return dayKey(new Date(y, m - 1, d + n, 12).getTime());
}

/** Mark `today` active: extends, restarts or keeps the streak. Pure. */
export function markActiveDay(s: UsageStats, today: string): UsageStats {
  // Same day, or the clock went backwards: nothing new.
  if (s.lastActiveDay && today <= s.lastActiveDay) return s;
  const streak =
    s.lastActiveDay && shiftDayKey(s.lastActiveDay, 1) === today
      ? s.currentStreak + 1
      : 1;
  return {
    ...s,
    activeDays: s.activeDays + 1,
    lastActiveDay: today,
    currentStreak: streak,
    longestStreak: Math.max(s.longestStreak, streak),
  };
}

/**
 * The streak to show at `now`: still alive if you were here today or
 * yesterday (today isn't over yet), otherwise 0.
 */
export function displayStreak(s: UsageStats, now: number): number {
  if (!s.lastActiveDay) return 0;
  const today = dayKey(now);
  return s.lastActiveDay === today || s.lastActiveDay === shiftDayKey(today, -1)
    ? s.currentStreak
    : 0;
}

// ---------------------------------------------------------------------------
// The reducer.

const pos = (v: unknown): number =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;

function addInto<K extends string>(
  base: Partial<Record<K, number>>,
  add: Partial<Record<K, number>> | undefined,
): Partial<Record<K, number>> {
  if (!add) return base;
  const out = { ...base };
  for (const k of Object.keys(add) as K[]) {
    const v = pos(add[k]);
    if (v) out[k] = (out[k] ?? 0) + v;
  }
  return out;
}

/** Fold `d` into `s` at `now`. Pure; time lands on `now`'s local day/hour. */
export function applyUsage(
  s: UsageStats,
  d: UsageDelta,
  now: number,
): UsageStats {
  let next: UsageStats = { ...s };
  let touched = false;
  if (d.counters) {
    for (const c of USAGE_COUNTERS) {
      const v = pos(d.counters[c]);
      if (v) {
        next[c] += v;
        touched = true;
      }
    }
  }
  if (d.scroll) {
    let total = 0;
    for (const v of Object.values(d.scroll)) total += pos(v);
    if (total) {
      next.scrollPoints += total;
      next.scrollBySurface = addInto(next.scrollBySurface, d.scroll);
      touched = true;
    }
  }
  if (d.seen) {
    next.seenBySource = addInto(next.seenBySource, d.seen) as Record<
      UsageSource,
      number
    >;
    touched = true;
  }
  if (d.opened) {
    next.openedBySource = addInto(next.openedBySource, d.opened) as Record<
      UsageSource,
      number
    >;
    touched = true;
  }
  const fg = pos(d.foregroundMs);
  if (fg) {
    const day = dayKey(now);
    const hour = new Date(now).getHours();
    next.foregroundMs += fg;
    next.offlineMs += Math.min(fg, pos(d.offlineMs));
    next.hourMs = next.hourMs.slice();
    next.hourMs[hour] = (next.hourMs[hour] ?? 0) + fg;
    next.dayMs = { ...next.dayMs, [day]: (next.dayMs[day] ?? 0) + fg };
    const keys = Object.keys(next.dayMs);
    if (keys.length > DAY_KEEP) {
      const cutoff = shiftDayKey(day, -DAY_KEEP);
      for (const k of keys) if (k < cutoff) delete next.dayMs[k];
    }
    touched = true;
  }
  if (d.active) {
    next = markActiveDay(next, dayKey(now));
    touched = true;
  }
  if (touched && !next.since) next.since = now;
  return next;
}

/** Normalize any stored blob (older or partial shapes) to a full UsageStats. */
export function coerceUsageStats(raw: unknown): UsageStats {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<
    string,
    unknown
  >;
  const base = emptyUsageStats();
  const rec = (v: unknown): Record<string, number> => {
    const out: Record<string, number> = {};
    if (v && typeof v === "object")
      for (const [k, n] of Object.entries(v)) if (pos(n)) out[k] = pos(n);
    return out;
  };
  for (const c of USAGE_COUNTERS) base[c] = pos(o[c]);
  base.since = pos(o.since);
  base.scrollPoints = pos(o.scrollPoints);
  base.scrollBySurface = rec(o.scrollBySurface);
  base.foregroundMs = pos(o.foregroundMs);
  base.offlineMs = pos(o.offlineMs);
  const seen = rec(o.seenBySource);
  base.seenBySource = { reddit: seen.reddit ?? 0, lemmy: seen.lemmy ?? 0 };
  const opened = rec(o.openedBySource);
  base.openedBySource = {
    reddit: opened.reddit ?? 0,
    lemmy: opened.lemmy ?? 0,
  };
  if (Array.isArray(o.hourMs) && o.hourMs.length === 24)
    base.hourMs = o.hourMs.map(pos);
  base.dayMs = rec(o.dayMs);
  base.activeDays = pos(o.activeDays);
  base.lastActiveDay =
    typeof o.lastActiveDay === "string" ? o.lastActiveDay : "";
  base.currentStreak = pos(o.currentStreak);
  base.longestStreak = Math.max(pos(o.longestStreak), base.currentStreak);
  return base;
}

// ---------------------------------------------------------------------------
// Opt-out.

let enabledCache: boolean | null = null;

/** "Track my activity stats" (default on). Cached; cheap enough per event. */
export function isUsageTracking(): boolean {
  if (enabledCache === null) {
    try {
      enabledCache = store.getString(ENABLED_KEY) !== "0";
    } catch {
      enabledCache = true;
    }
  }
  return enabledCache;
}

export function setUsageTracking(on: boolean): void {
  enabledCache = on;
  if (!on) {
    // Off means off: whatever was pending is dropped, not written.
    pending = {};
    clearFlushTimer();
  }
  try {
    store.set(ENABLED_KEY, on ? "1" : "0");
  } catch {
    /* best-effort */
  }
}

// ---------------------------------------------------------------------------
// Pending batch.

let pending: UsageDelta = {};
let pendingAny = false;
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function clearFlushTimer(): void {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = null;
  pendingAny = false;
}

function scheduleFlush(): void {
  pendingAny = true;
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flushUsage();
  }, FLUSH_MS);
  // A batching timer must never hold a process open (Node/Jest only).
  (flushTimer as { unref?: () => void }).unref?.();
}

function addPending(
  field: "counters" | "scroll" | "seen" | "opened",
  key: string,
  by: number,
): void {
  const bag = (pending[field] ?? (pending[field] = {})) as Record<
    string,
    number
  >;
  bag[key] = (bag[key] ?? 0) + by;
}

/** Count `by` of `counter`. Sync, allocation-light; no disk until flush. */
export function noteUsage(counter: UsageCounter, by = 1): void {
  if (!(by > 0) || !isUsageTracking()) return;
  addPending("counters", counter, by);
  scheduleFlush();
}

/** Points scrolled on a surface (the odometer's only call). */
export function noteScroll(surface: ScrollSurface, points: number): void {
  if (!(points > 0) || !isUsageTracking()) return;
  addPending("scroll", surface, points);
  scheduleFlush();
}

/** Posts that scrolled into view in a feed, by network. */
export function notePostsSeen(source: SourceKind, by = 1): void {
  if (!(by > 0) || !isUsageTracking()) return;
  addPending("counters", "postsSeen", by);
  if (isAccountSource(source)) addPending("seen", source, by);
  scheduleFlush();
}

/** A thread opened (feed tap, deep link…), by network. */
export function notePostOpened(source: SourceKind): void {
  if (!isUsageTracking()) return;
  addPending("counters", "postsOpened", 1);
  if (isAccountSource(source)) addPending("opened", source, 1);
  scheduleFlush();
}

/** A vote cast (1 = up, -1 = down). Clearing a vote isn't a vote. */
export function noteVote(dir: number): void {
  if (dir === 0 || !isUsageTracking()) return;
  addPending("counters", "votesCast", 1);
  addPending("counters", dir > 0 ? "upvotes" : "downvotes", 1);
  scheduleFlush();
}

/**
 * Legacy entry point (pre-0.8 call sites). Same batching as
 * {@link noteUsage}; `now` is unused — "since" is stamped at flush.
 */
export async function bumpUsage(
  counter: UsageCounter,
  _now?: number,
  by = 1,
): Promise<void> {
  noteUsage(counter, by);
}

function readStats(): UsageStats {
  try {
    const raw = store.getString(STATS_KEY);
    return raw ? coerceUsageStats(JSON.parse(raw)) : emptyUsageStats();
  } catch {
    return emptyUsageStats();
  }
}

function writeStats(s: UsageStats): void {
  try {
    store.set(STATS_KEY, JSON.stringify(s));
  } catch {
    /* best-effort */
  }
}

/** Fold the pending batch into storage now. Cheap no-op when nothing's pending. */
export function flushUsage(now = Date.now()): void {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = null;
  if (!pendingAny) return;
  const d = pending;
  pending = {};
  pendingAny = false;
  if (!isUsageTracking()) return;
  writeStats(applyUsage(readStats(), d, now));
}

/** Current totals, including anything still pending. Synchronous. */
export function getUsageStats(now = Date.now()): UsageStats {
  flushUsage(now);
  return readStats();
}

/** Async form for screens: migrates the old Keychain counters first. */
export async function loadUsageStats(): Promise<UsageStats> {
  await migrateLegacyUsage();
  return getUsageStats();
}

// ---------------------------------------------------------------------------
// Migration (Keychain v1 → MMKV v2).

let migrating: Promise<void> | null = null;

/**
 * Fold the v1 Keychain counters (postsOpened, commentsPosted, postsCreated,
 * votesCast, since) into v2, once. The Keychain blob is left in place — it's
 * first-run evidence for {@link ./priorUse} — and the marker keeps it from
 * being counted twice. Never throws.
 */
export function migrateLegacyUsage(): Promise<void> {
  if (!migrating) {
    migrating = (async () => {
      try {
        if (store.getString(MIGRATED_KEY)) return;
        const raw = await SecureStore.getItemAsync(LEGACY_KEY);
        if (raw) {
          const old = JSON.parse(raw) as Record<string, unknown>;
          const cur = readStats();
          const add = (k: UsageCounter) => {
            cur[k] += pos(old[k]);
          };
          add("postsOpened");
          add("commentsPosted");
          add("postsCreated");
          add("votesCast");
          const since = pos(old.since);
          if (since && (!cur.since || since < cur.since)) cur.since = since;
          writeStats(cur);
        }
        store.set(MIGRATED_KEY, "1");
      } catch {
        /* retried next launch */
      } finally {
        migrating = null;
      }
    })();
  }
  return migrating;
}

/** Clear every tally (keeps the on/off choice). The old Keychain copy goes too. */
export async function resetUsageStats(): Promise<void> {
  pending = {};
  clearFlushTimer();
  try {
    store.remove(STATS_KEY);
    // Nothing left to migrate: a reset must not resurrect the v1 counters.
    store.set(MIGRATED_KEY, "1");
  } catch {
    /* best-effort */
  }
  try {
    await SecureStore.deleteItemAsync(LEGACY_KEY);
  } catch {
    /* non-fatal */
  }
}

// ---------------------------------------------------------------------------
// Foreground session time (driven by UsageStatsService via AppState).

let session: { lastTick: number; counted: number } | null = null;

/** The app came to the foreground: start timing and mark today active. */
export function usageSessionStart(now = Date.now()): void {
  session = { lastTick: now, counted: 0 };
  if (!isUsageTracking()) return;
  pending.active = true;
  pendingAny = true;
  flushUsage(now);
}

/**
 * Count the time since the last tick (≤ {@link MAX_TICK_GAP_MS}, and never
 * past {@link SESSION_CAP_MS} for the session), then flush.
 */
export function usageSessionTick(now = Date.now(), offline = false): void {
  if (!session) return;
  const gap = Math.min(Math.max(0, now - session.lastTick), MAX_TICK_GAP_MS);
  session.lastTick = now;
  const ms = Math.min(gap, Math.max(0, SESSION_CAP_MS - session.counted));
  session.counted += ms;
  if (!isUsageTracking()) return;
  if (ms > 0) {
    pending.foregroundMs = (pending.foregroundMs ?? 0) + ms;
    if (offline) pending.offlineMs = (pending.offlineMs ?? 0) + ms;
    // A session that runs past midnight makes the new day active too.
    pending.active = true;
    pendingAny = true;
  }
  flushUsage(now);
}

/** Backgrounded: count the tail, flush, stop timing. */
export function usageSessionEnd(now = Date.now(), offline = false): void {
  usageSessionTick(now, offline);
  session = null;
  flushUsage(now);
}

/** Tests: forget in-memory state (pending batch, timer, caches, session). */
export function __resetUsageMemory(): void {
  pending = {};
  clearFlushTimer();
  enabledCache = null;
  session = null;
  migrating = null;
}
