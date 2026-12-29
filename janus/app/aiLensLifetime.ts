import { createMMKV } from "react-native-mmkv";

import { DEFAULT_AUTO_MUTE } from "./aiLensPolicy";
import { localDay } from "./aiLensStats";
import { federatedAddress } from "./federatedAddress";

/**
 * AI Lens all-time stats — "how much of what I read was judged AI?".
 *
 * The verdict cache can't answer this (it's capped at 20k entries / 60 days
 * and purged on a model change), so these are their own small counters:
 *
 *  - judged (real model runs only — cache hits and the speed test's scratch
 *    texts never reach here), split by verdict level (human / lightly /
 *    moderately / fully AI) and "confidently AI" (top level at ≥ the
 *    auto-mute confidence, 0.9);
 *  - too-short refusals;
 *  - a rolling 30-day series of per-level counts (local days);
 *  - posts vs comments, Reddit vs Lemmy, and per-community counts — these
 *    need to know WHAT was judged, which the detector doesn't (it sees only
 *    text). A fresh verdict is parked in a small in-memory "pending" map;
 *    when the UI next sees that text attached to its post/comment
 *    ({@link attributeLensItem}), the item's kind/source/community are
 *    counted and the entry is dropped. Shares are computed over attributed
 *    verdicts only, so a missed attribution never skews a percentage.
 *
 * Dedupe: every text counts once, keyed by its model-independent content hash
 * (`textKey(text, "")` — the same id the auto-mute ledger uses). The seen-set
 * lives in its own MMKV store (`hash → time`), bounded at {@link SEEN_CAP}, so
 * a re-judge after cache eviction or a model upgrade doesn't inflate the
 * count. No content is stored anywhere — hashes, counts, community handles.
 *
 * Backfill: the first time the stats are read, the current verdict cache is
 * folded in once (its entries carry their judge time, so recent ones even
 * land in the trend); the card says "includes N earlier verdicts".
 *
 * Storage (`janus.aiLensLifetime.v1`): `stats` (one small JSON blob, `v: 1`,
 * every field coerced on read so older/partial blobs load) and `communities`
 * (`key → [handle, judged, ai]`, capped at {@link COMMUNITY_CAP}).
 */

/** Top AI level at this confidence or above = "confidently AI" (auto-mute's bar). */
export const CONFIDENT_AI = DEFAULT_AUTO_MUTE.minConfidence;
/** Days in the trend. */
export const TREND_DAYS = 30;
/** A community needs this many judged texts before it can rank. */
export const COMMUNITY_MIN_SAMPLE = 20;
/** Most communities tracked (smallest samples evicted first). */
export const COMMUNITY_CAP = 400;
/** Most text hashes remembered for dedupe (oldest evicted first). */
export const SEEN_CAP = 60_000;
/** Fresh verdicts waiting for their post/comment context (in memory). */
const PENDING_CAP = 2_000;
/** Writes between seen-set cap checks. */
const SEEN_CHECK_EVERY = 500;

/** Level counts: [human, lightly AI, moderately AI, fully AI]. */
export type LevelCounts = [number, number, number, number];

/** "Likely AI" = moderately AI-assisted or fully AI-generated. "Lightly
 * AI-assisted" reads as edited human writing (grammar fixes, translation) and
 * is shown on its own, never folded into the AI share. */
export const isLikelyAi = (level: number) => level >= 2;

interface StoredStats {
  v: 1;
  /** When counting started (first use, or the last reset). */
  since: number;
  /** Earliest judge time counted (a backfilled verdict can predate `since`). */
  first: number | null;
  /** Backfill from the verdict cache has run (true even when it found none). */
  backfillDone: boolean;
  /** Verdicts seeded by the backfill. */
  backfilled: number;
  levels: LevelCounts;
  confident: number;
  tooShort: number;
  kinds: { post: number; comment: number };
  sources: { reddit: number; lemmy: number };
  /** Local day (YYYY-MM-DD) → level counts, last {@link TREND_DAYS} only. */
  days: Record<string, LevelCounts>;
}

export interface LifetimeDay {
  day: string;
  judged: number;
  ai: number;
  levels: LevelCounts;
}

export interface CommunityAiShare {
  key: string;
  handle: string;
  judged: number;
  ai: number;
  share: number;
}

export interface LifetimeStats {
  judged: number;
  levels: LevelCounts;
  /** Moderately + fully AI. */
  likelyAi: number;
  confident: number;
  tooShort: number;
  kinds: { post: number; comment: number };
  sources: { reddit: number; lemmy: number };
  /** Earliest judgement counted (null = nothing yet). */
  first: number | null;
  since: number;
  backfilled: number;
  /** Oldest → newest, exactly {@link TREND_DAYS} entries ending today. */
  days: LifetimeDay[];
}

const store = createMMKV({ id: "janus.aiLensLifetime.v1" });
const seen = createMMKV({ id: "janus.aiLensSeen.v1" });
const STATS_KEY = "stats";
const COMMUNITIES_KEY = "communities";

const zero = (): LevelCounts => [0, 0, 0, 0];
const num = (v: unknown) =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0;
const levelsOf = (v: unknown): LevelCounts => {
  const a = Array.isArray(v) ? v : [];
  return [num(a[0]), num(a[1]), num(a[2]), num(a[3])];
};
const sumOf = (l: LevelCounts) => l[0] + l[1] + l[2] + l[3];
/** Any model's level index onto the 4-level scale. */
const clampLevel = (index: number) =>
  Math.max(0, Math.min(3, Math.round(index) || 0));

function fresh(now: number): StoredStats {
  return {
    v: 1,
    since: now,
    first: null,
    backfillDone: false,
    backfilled: 0,
    levels: zero(),
    confident: 0,
    tooShort: 0,
    kinds: { post: 0, comment: 0 },
    sources: { reddit: 0, lemmy: 0 },
    days: {},
  };
}

/** Coerce a stored blob: anything missing/corrupt falls back to zero. */
function coerce(raw: unknown, now: number): StoredStats {
  if (!raw || typeof raw !== "object") return fresh(now);
  const o = raw as Record<string, unknown>;
  const kinds = (o.kinds ?? {}) as Record<string, unknown>;
  const sources = (o.sources ?? {}) as Record<string, unknown>;
  const days: Record<string, LevelCounts> = {};
  if (o.days && typeof o.days === "object")
    for (const [d, l] of Object.entries(o.days as Record<string, unknown>))
      if (/^\d{4}-\d{2}-\d{2}$/.test(d)) days[d] = levelsOf(l);
  return {
    v: 1,
    since: num(o.since) || now,
    first: num(o.first) || null,
    backfillDone: o.backfillDone === true,
    backfilled: num(o.backfilled),
    levels: levelsOf(o.levels),
    confident: num(o.confident),
    tooShort: num(o.tooShort),
    kinds: { post: num(kinds.post), comment: num(kinds.comment) },
    sources: { reddit: num(sources.reddit), lemmy: num(sources.lemmy) },
    days,
  };
}

function read(now: number): StoredStats {
  try {
    const raw = store.getString(STATS_KEY);
    return raw ? coerce(JSON.parse(raw), now) : fresh(now);
  } catch {
    return fresh(now);
  }
}

function write(s: StoredStats): void {
  try {
    store.set(STATS_KEY, JSON.stringify(s));
  } catch {
    /* best-effort */
  }
}

/** Local day `back` days before `now`'s (calendar arithmetic, DST-safe). */
function dayBack(now: number, back: number): string {
  const d = new Date(now);
  return localDay(
    new Date(d.getFullYear(), d.getMonth(), d.getDate() - back, 12).getTime(),
  );
}

/** Keep only the trend window's days. */
function pruneDays(s: StoredStats, now: number): void {
  const oldest = dayBack(now, TREND_DAYS - 1);
  for (const d of Object.keys(s.days)) if (d < oldest) delete s.days[d];
}

// --- dedupe -------------------------------------------------------------------

let seenWrites = 0;

function wasSeen(id: string): boolean {
  try {
    return seen.getString(id) !== undefined;
  } catch {
    return false;
  }
}

function markSeen(id: string, now: number): void {
  try {
    seen.set(id, String(now));
    if (++seenWrites >= SEEN_CHECK_EVERY) {
      seenWrites = 0;
      trimSeen();
    }
  } catch {
    /* best-effort */
  }
}

/** Over the cap: drop the oldest down to 80% of it. */
function trimSeen(): void {
  const keys = seen.getAllKeys();
  if (keys.length <= SEEN_CAP) return;
  const aged = keys.map((k) => ({ k, at: Number(seen.getString(k)) || 0 }));
  aged.sort((a, b) => a.at - b.at);
  for (const e of aged.slice(0, keys.length - Math.floor(SEEN_CAP * 0.8)))
    seen.remove(e.k);
}

// --- counting -----------------------------------------------------------------

/** Fresh verdicts awaiting their post/comment context: id → level. */
const pending = new Map<string, number>();

function count(
  s: StoredStats,
  level: number,
  confidence: number,
  at: number,
  now: number,
): void {
  s.levels[level]++;
  if (level === 3 && confidence >= CONFIDENT_AI) s.confident++;
  if (s.first === null || at < s.first) s.first = at;
  const day = localDay(at);
  if (day >= dayBack(now, TREND_DAYS - 1) && day <= localDay(now)) {
    const l = (s.days[day] ??= zero());
    l[level]++;
  }
}

/**
 * A real judgement just finished (called by the detector — never for cache
 * hits or scratch texts). `id` is the text's model-independent hash. Returns
 * whether it counted (false = this text was already counted once).
 */
export function noteLifetimeVerdict(
  id: string,
  verdict: { index: number; confidence: number },
  now = Date.now(),
): boolean {
  if (wasSeen(id)) return false;
  markSeen(id, now);
  const s = read(now);
  const level = clampLevel(verdict.index);
  count(s, level, verdict.confidence, now, now);
  pruneDays(s, now);
  write(s);
  pending.delete(id);
  pending.set(id, level);
  if (pending.size > PENDING_CAP) {
    const oldest = pending.keys().next().value;
    if (oldest !== undefined) pending.delete(oldest);
  }
  return true;
}

/** The detector refused a text as too short to judge (each text once). */
export function noteLifetimeTooShort(id: string, now = Date.now()): boolean {
  const key = `s${id}`;
  if (wasSeen(key)) return false;
  markSeen(key, now);
  const s = read(now);
  s.tooShort++;
  write(s);
  return true;
}

/** Is any fresh verdict still waiting for its context? (cheap fast path) */
export function lensAttributionPending(): boolean {
  return pending.size > 0;
}

/**
 * The UI saw this text (by hash) on a post/comment. If it's a verdict judged
 * this session and not yet attributed, count its kind (post/comment), source
 * (Reddit/Lemmy) and community. Returns whether it counted.
 */
export function attributeLensItem(
  id: string,
  item: {
    id: string;
    community?: { id: string; handle: string } | null;
  },
): boolean {
  const level = pending.get(id);
  if (level === undefined) return false;
  const [source, , kind] = item.id.split(":");
  if (kind !== "post" && kind !== "comment") return false;
  if (source !== "reddit" && source !== "lemmy" && source !== "hn")
    return false;
  pending.delete(id);
  const now = Date.now();
  const s = read(now);
  s.kinds[kind]++;
  // The card splits Reddit from Lemmy; a third only counts in the totals.
  if (source !== "hn") s.sources[source]++;
  write(s);
  if (item.community) noteCommunity(item.community, level);
  return true;
}

// --- communities ----------------------------------------------------------------

type CommunityRow = [handle: string, judged: number, ai: number];

function readCommunities(): Record<string, CommunityRow> {
  try {
    const raw = store.getString(COMMUNITIES_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, CommunityRow> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>))
      if (Array.isArray(v) && typeof v[0] === "string")
        out[k] = [v[0], num(v[1]), Math.min(num(v[2]), num(v[1]))];
    return out;
  } catch {
    return {};
  }
}

function noteCommunity(c: { id: string; handle: string }, level: number): void {
  const key = federatedAddress(c.id, c.handle, "community") ?? c.id;
  const all = readCommunities();
  const row = all[key] ?? [c.handle, 0, 0];
  all[key] = [
    c.handle || row[0],
    row[1] + 1,
    row[2] + (isLikelyAi(level) ? 1 : 0),
  ];
  const keys = Object.keys(all);
  if (keys.length > COMMUNITY_CAP) {
    // Evict the smallest samples (never the one just counted).
    keys
      .filter((k) => k !== key)
      .sort((a, b) => all[a][1] - all[b][1])
      .slice(0, keys.length - COMMUNITY_CAP)
      .forEach((k) => delete all[k]);
  }
  try {
    store.set(COMMUNITIES_KEY, JSON.stringify(all));
  } catch {
    /* best-effort */
  }
}

/**
 * The most AI-heavy communities: highest likely-AI share among those with at
 * least `minSample` judged texts (ties → bigger sample). Communities with no
 * AI verdicts never rank.
 */
export function topAiCommunities(
  n = 3,
  minSample = COMMUNITY_MIN_SAMPLE,
): CommunityAiShare[] {
  return Object.entries(readCommunities())
    .filter(([, r]) => r[1] >= minSample && r[2] > 0)
    .map(([key, [handle, judged, ai]]) => ({
      key,
      handle,
      judged,
      ai,
      share: ai / judged,
    }))
    .sort((a, b) => b.share - a.share || b.judged - a.judged)
    .slice(0, n);
}

// --- backfill / read / reset ------------------------------------------------------

export interface BackfillEntry {
  /** Model-independent text hash (see {@link noteLifetimeVerdict}). */
  id: string;
  index: number;
  confidence: number;
  /** When the verdict was written, if known. */
  at?: number;
}

/**
 * Seed the counters from the verdict cache — ONCE per install (a reset
 * doesn't re-run it). Texts already counted are skipped. Returns how many
 * verdicts were added (0 when it had already run).
 */
export function backfillLifetimeStats(
  entries: () => Iterable<BackfillEntry>,
  now = Date.now(),
): number {
  const s = read(now);
  if (s.backfillDone) return 0;
  let added = 0;
  try {
    for (const e of entries()) {
      if (wasSeen(e.id)) continue;
      markSeen(e.id, now);
      const at = e.at && e.at > 0 && e.at <= now ? e.at : now;
      count(s, clampLevel(e.index), e.confidence, at, now);
      added++;
    }
  } catch {
    /* a partial backfill still counts what it read */
  }
  s.backfillDone = true;
  s.backfilled += added;
  pruneDays(s, now);
  write(s);
  return added;
}

/** Whether the one-time backfill still has to run. */
export function lifetimeBackfillDue(): boolean {
  return !read(Date.now()).backfillDone;
}

export function lifetimeStats(now = Date.now()): LifetimeStats {
  const s = read(now);
  const days: LifetimeDay[] = [];
  for (let back = TREND_DAYS - 1; back >= 0; back--) {
    const day = dayBack(now, back);
    const levels = s.days[day] ? [...s.days[day]] : zero();
    days.push({
      day,
      levels: levels as LevelCounts,
      judged: sumOf(levels as LevelCounts),
      ai: levels[2] + levels[3],
    });
  }
  return {
    judged: sumOf(s.levels),
    levels: [...s.levels] as LevelCounts,
    likelyAi: s.levels[2] + s.levels[3],
    confident: s.confident,
    tooShort: s.tooShort,
    kinds: { ...s.kinds },
    sources: { ...s.sources },
    first: s.first,
    since: s.since,
    backfilled: s.backfilled,
    days,
  };
}

/**
 * "Reset stats": counters, trend and communities start over from `now`. The
 * dedupe set is KEPT (a text counted before the reset still doesn't count
 * again) and the backfill never re-runs.
 */
export function resetLifetimeStats(now = Date.now()): void {
  const next = fresh(now);
  next.backfillDone = true;
  write(next);
  try {
    store.remove(COMMUNITIES_KEY);
  } catch {
    /* best-effort */
  }
  pending.clear();
}

/** Test seam: forget the in-memory pending map. */
export function __resetLifetimeMemory(): void {
  pending.clear();
  seenWrites = 0;
}
