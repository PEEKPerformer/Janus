import * as SecureStore from "expo-secure-store";
import { createMMKV } from "react-native-mmkv";
import type { SourceKind } from "../core/ids";
import { loadSettings, type JanusSettings } from "./settingsStore";
import {
  backfillHistoryNsfw,
  historyIdentity,
  loadHistoryRanking,
  type HistoryCommunity,
} from "./historyAffinity";

/**
 * Favorites — auto-ranked by usage, with manual pin/remove on top.
 *
 * Two layers, both source-agnostic (a favorite is a Reddit subreddit or a Lemmy
 * community on any instance, keyed by JanusId):
 *
 *  1. Auto ("Frequent"): every time you open a community feed or a post, we bump
 *     an on-device counter (frequency) and stamp the time (recency). The drawer
 *     surfaces the top communities automatically, ranked by frequency ×
 *     recency-decay so the list tracks your current habits and lets stale ones
 *     fade.
 *  2. Manual ("Pinned"): you can PIN any community (it sticks to the top
 *     regardless of usage) and HIDE one you don't want (it's dropped from the
 *     auto list).
 *  3. Learned (a prior on Frequent): communities you post, comment and vote
 *     in on your signed-in accounts (app/historyAffinity), so a fresh sign-in
 *     with hundreds of subscriptions starts with a useful Frequent list. It
 *     dominates while you've barely browsed in Janus and fades as visits
 *     accumulate — see {@link blendFrequent}. Off with "Use my post history
 *     for Frequent".
 *
 * Everything is stored as community snapshots so rows render without re-fetching.
 *
 * NSFW: each snapshot remembers whether its community is NSFW (`nsfw`), taken
 * from the community's own flag when the visit carries one, else inferred from
 * an NSFW post (`nsfwInferred`, overridden by the next community-level flag).
 * Frequent leaves NSFW communities out while "Hide NSFW from Frequent" (default
 * on) or the global "Hide NSFW posts" is on; pins always stay — pinning is an
 * explicit choice. Entries recorded before the flag existed are unknown and
 * fill in on their next visit (or from a subscription list, see
 * {@link backfillCommunityNsfw}) — no network lookups.
 *
 * Storage: MMKV (synchronous, no size cap). These lists used to live in the
 * iOS Keychain via SecureStore — slow, and the visit list (up to 200 snapshots)
 * blew through SecureStore's 2 KB guidance on every post open. The first read
 * migrates any Keychain copy across once and deletes it (see `migrate`).
 */

export interface CommunityVisit {
  id: string; // JanusId
  source: SourceKind;
  instance: string;
  name: string;
  handle: string;
  icon?: string;
  /** Community is NSFW; absent = unknown (recorded before the flag existed). */
  nsfw?: boolean;
  /** `nsfw` was inferred from an NSFW post, not the community's own flag. */
  nsfwInferred?: boolean;
  count: number;
  lastTs: number;
}

/** A favorite as shown in the drawer — a visit snapshot plus whether it's pinned. */
export interface FavoriteEntry extends CommunityVisit {
  pinned: boolean;
  /** Surfaced by your post/comment/vote history alone (no visits yet). */
  learned?: boolean;
}

export type VisitInput = Omit<
  CommunityVisit,
  "count" | "lastTs" | "nsfwInferred"
> & {
  /**
   * The opened POST is NSFW. Never stored; only used to infer the community's
   * flag when `nsfw` (the community-level flag) is unknown on both the input
   * and the stored entry.
   */
  postNsfw?: boolean;
};

const KEY = "janus.communityVisits.v1";
const PIN_KEY = "janus.pinnedCommunities.v1"; // manual pins (snapshots, newest first)
const HIDE_KEY = "janus.hiddenFavorites.v1"; // ids removed from the auto list
const MIGRATED_KEY = "janus.affinity.migrated.v1";
const CAP = 200; // keep the store bounded
const HALF_LIFE_MS = 1000 * 60 * 60 * 24 * 7; // a week

const store = createMMKV({ id: "janus.communityAffinity.v1" });

/**
 * One-time move of the three Keychain-backed lists into MMKV. Idempotent: the
 * marker is written last, and ONLY when every key was read (and its Keychain
 * copy removed) — a transient Keychain error (device locked, a hiccup) leaves
 * it unset so the next call retries, instead of visits/pins/hidden communities
 * silently never moving over. A value already in MMKV always wins over the
 * Keychain copy, so a retry never clobbers newer data.
 */
let migrating: Promise<void> | null = null;
async function migrate(): Promise<void> {
  if (store.getString(MIGRATED_KEY)) return;
  if (!migrating) {
    migrating = (async () => {
      let complete = true;
      for (const k of [KEY, PIN_KEY, HIDE_KEY]) {
        try {
          const legacy = await SecureStore.getItemAsync(k);
          if (legacy && !store.getString(k)) store.set(k, legacy);
          if (legacy) await SecureStore.deleteItemAsync(k);
        } catch {
          // This session runs without that list; the next call retries.
          complete = false;
        }
      }
      if (complete) store.set(MIGRATED_KEY, "1");
    })().finally(() => {
      migrating = null;
    });
  }
  await migrating;
}

function readJson(key: string): unknown {
  try {
    const raw = store.getString(key);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    store.set(key, JSON.stringify(value));
  } catch {
    /* non-fatal */
  }
}

/**
 * Rank visits by frequency decayed toward recency: score = count · 0.5^(age/half-life).
 * Pure (takes `now`) so it's deterministic in tests.
 */
export function rankVisits(
  visits: CommunityVisit[],
  now: number,
  limit = 8,
): CommunityVisit[] {
  return [...visits]
    .map((v) => ({
      v,
      score: v.count * Math.pow(0.5, (now - v.lastTs) / HALF_LIFE_MS),
    }))
    .sort((a, b) => b.score - a.score || b.v.lastTs - a.v.lastTs)
    .slice(0, limit)
    .map((x) => x.v);
}

/**
 * The history prior's weight, α(V), given V = total visits recorded on this
 * device (Σ count):
 *
 *   α(V) = HISTORY_PRIOR_MAX · K / (K + V),   K = HISTORY_PRIOR_HALF_VISITS
 *
 * α(0) = 3 (a top history community outranks three fresh visits), halving
 * by V = 50 visits, ≈0.6 at 200 and ≈0.14 at 1000 — history decides a new
 * sign-in's Frequent and fades as your own browsing takes over.
 */
export const HISTORY_PRIOR_MAX = 3;
export const HISTORY_PRIOR_HALF_VISITS = 50;
/** History entries below this fraction of your top one never surface alone. */
const HISTORY_FLOOR = 0.02;

export function historyPriorWeight(totalVisits: number): number {
  return (
    (HISTORY_PRIOR_MAX * HISTORY_PRIOR_HALF_VISITS) /
    (HISTORY_PRIOR_HALF_VISITS + Math.max(0, totalVisits))
  );
}

/**
 * Frequent's ranking: on-device visits blended with learned history.
 *
 *   score(c) = visitScore(c) + α(V) · h(c)
 *   visitScore = count · 0.5^(age / 1 week)          (as {@link rankVisits})
 *   h(c)       = historyScore(c) / max historyScore   ∈ [0, 1]
 *
 * Visits and history are matched by community identity (federated address),
 * so a Lemmy community visited through one instance and posted in through
 * another is one entry; the visited snapshot (the id you actually open) wins.
 * A community only in history appears as a `learned` entry with `count: 0`.
 * `exclude` drops candidates (hidden, pinned, NSFW) BEFORE ranking. With no
 * history this is exactly {@link rankVisits}. Pure.
 */
export function blendFrequent(
  visits: readonly CommunityVisit[],
  history: readonly HistoryCommunity[],
  now: number,
  limit = 8,
  exclude: (c: CommunityVisit & { key: string }) => boolean = () => false,
): (CommunityVisit & { learned?: boolean })[] {
  const totalVisits = visits.reduce((n, v) => n + Math.max(0, v.count), 0);
  const alpha = historyPriorWeight(totalVisits);
  const maxH = history.reduce((m, h) => Math.max(m, h.score), 0);
  const prior = new Map<string, HistoryCommunity>();
  if (maxH > 0) for (const h of history) prior.set(h.key, h);

  type Cand = { v: CommunityVisit; score: number; learned?: boolean };
  const out: Cand[] = [];
  const claimed = new Set<string>();
  const ranked = visits
    .map((v) => ({
      v,
      key: historyIdentity(v),
      score: v.count * Math.pow(0.5, (now - v.lastTs) / HALF_LIFE_MS),
    }))
    .sort((a, b) => b.score - a.score);
  for (const { v, key, score } of ranked) {
    const h = prior.get(key);
    const merged: CommunityVisit =
      h && typeof v.nsfw !== "boolean" && typeof h.nsfw === "boolean"
        ? { ...v, nsfw: h.nsfw }
        : v;
    if (exclude({ ...merged, key })) continue;
    // One visit entry per identity takes the prior (the busiest one).
    const boost = h && !claimed.has(key) ? alpha * (h.score / maxH) : 0;
    if (h) claimed.add(key);
    out.push({ v: merged, score: score + boost });
  }
  for (const h of prior.values()) {
    if (claimed.has(h.key) || h.score / maxH < HISTORY_FLOOR) continue;
    const v: CommunityVisit = {
      id: h.id,
      source: h.source,
      instance: h.instance,
      name: h.name,
      handle: h.handle,
      ...(h.icon && { icon: h.icon }),
      ...(typeof h.nsfw === "boolean" && { nsfw: h.nsfw }),
      count: 0,
      lastTs: h.lastTs,
    };
    if (exclude({ ...v, key: h.key })) continue;
    out.push({ v, score: alpha * (h.score / maxH), learned: true });
  }
  return out
    .sort((a, b) => b.score - a.score || b.v.lastTs - a.v.lastTs)
    .slice(0, limit)
    .map((x) => (x.learned ? { ...x.v, learned: true } : x.v));
}

function isVisit(v: unknown): v is CommunityVisit {
  return (
    !!v &&
    typeof (v as CommunityVisit).id === "string" &&
    typeof (v as CommunityVisit).count === "number"
  );
}

async function readVisits(key: string): Promise<CommunityVisit[]> {
  await migrate();
  const parsed = readJson(key);
  return Array.isArray(parsed) ? parsed.filter(isVisit) : [];
}

async function writeVisits(key: string, list: CommunityVisit[]): Promise<void> {
  writeJson(key, list.slice(0, CAP));
}

const loadAll = () => readVisits(KEY);
const loadPins = () => readVisits(PIN_KEY);

async function readHidden(): Promise<string[]> {
  await migrate();
  const parsed = readJson(HIDE_KEY);
  return Array.isArray(parsed)
    ? parsed.filter((x): x is string => typeof x === "string")
    : [];
}

async function writeHidden(ids: string[]): Promise<void> {
  writeJson(HIDE_KEY, ids.slice(0, CAP));
}

/**
 * The NSFW fields after a visit: a community-level flag always wins (and
 * clears an inference); otherwise a known community-level flag is kept; an
 * NSFW post marks an unknown (or already inferred) community as inferred NSFW.
 */
function nsfwFields(
  existing: Pick<CommunityVisit, "nsfw" | "nsfwInferred"> | undefined,
  input: VisitInput,
): Pick<CommunityVisit, "nsfw" | "nsfwInferred"> {
  if (typeof input.nsfw === "boolean") return { nsfw: input.nsfw };
  if (typeof existing?.nsfw === "boolean" && !existing.nsfwInferred)
    return { nsfw: existing.nsfw };
  if (input.postNsfw || existing?.nsfwInferred)
    return { nsfw: true, nsfwInferred: true };
  return {};
}

/** A snapshot from `input`, minus the transient/undefined fields. */
function snapshot(
  base: CommunityVisit | undefined,
  input: VisitInput,
): Omit<CommunityVisit, "count" | "lastTs"> {
  const { postNsfw: _post, nsfw: _nsfw, ...rest } = input;
  const out = { ...base, ...rest };
  delete out.nsfw;
  delete out.nsfwInferred;
  return { ...out, ...nsfwFields(base, input) };
}

/** Record one visit to a community, merging into the existing counter. */
export async function recordCommunityVisit(
  input: VisitInput,
  now: number,
): Promise<void> {
  const all = await loadAll();
  const existing = all.find((v) => v.id === input.id);
  const next: CommunityVisit = {
    ...snapshot(existing, input),
    count: (existing?.count ?? 0) + 1,
    lastTs: now,
  };
  const merged = [next, ...all.filter((v) => v.id !== input.id)];
  // Bound the store: keep the most-recently-touched CAP entries.
  const bounded = merged.sort((a, b) => b.lastTs - a.lastTs);
  await writeVisits(KEY, bounded);
}

/**
 * Manually pin a community to the top of favorites — it stays regardless of how
 * often it's used. Pinning a community you'd previously removed un-hides it.
 */
export async function pinCommunity(
  input: VisitInput,
  now: number,
): Promise<void> {
  const pins = await loadPins();
  const existing = pins.find((p) => p.id === input.id);
  const next: CommunityVisit = {
    ...snapshot(existing, input),
    count: existing?.count ?? 0,
    lastTs: existing?.lastTs ?? now,
  };
  await writeVisits(PIN_KEY, [next, ...pins.filter((p) => p.id !== input.id)]);
  const hidden = await readHidden();
  if (hidden.includes(input.id)) {
    await writeHidden(hidden.filter((id) => id !== input.id));
  }
}

/** Drop a manual pin (the community may still appear via the auto list). */
export async function unpinCommunity(id: string): Promise<void> {
  const pins = await loadPins();
  if (pins.some((p) => p.id === id)) {
    await writeVisits(
      PIN_KEY,
      pins.filter((p) => p.id !== id),
    );
  }
}

/** Hide a community from the auto-ranked favorites. */
export async function hideFromFavorites(id: string): Promise<void> {
  const hidden = await readHidden();
  if (!hidden.includes(id)) await writeHidden([id, ...hidden]);
}

/** Undo {@link hideFromFavorites}: the community may surface in Frequent again. */
export async function unhideFavorite(id: string): Promise<void> {
  const hidden = await readHidden();
  if (hidden.includes(id)) await writeHidden(hidden.filter((h) => h !== id));
}

/**
 * Remove a community from favorites entirely — drops any manual pin AND hides it
 * from the auto list, so it disappears no matter how it got there. Re-pinning
 * brings it back.
 */
export async function removeFavorite(id: string): Promise<void> {
  await unpinCommunity(id);
  await hideFromFavorites(id);
}

/**
 * Fill in the community-level NSFW flag on stored visits/pins from Community
 * objects the caller already has in hand (e.g. the subscription list) — no
 * network. Only unknown or post-inferred flags are touched. Returns how many
 * entries changed.
 */
export async function backfillCommunityNsfw(
  communities: readonly { id: string; isNSFW: boolean }[],
): Promise<number> {
  const flags = new Map(communities.map((c) => [c.id, c.isNSFW]));
  if (flags.size === 0) return 0;
  let changed = 0;
  for (const key of [KEY, PIN_KEY]) {
    const list = await readVisits(key);
    let touched = false;
    const next = list.map((v) => {
      const flag = flags.get(v.id);
      if (flag === undefined) return v;
      if (typeof v.nsfw === "boolean" && !v.nsfwInferred) return v;
      touched = true;
      changed++;
      const { nsfwInferred: _inferred, ...rest } = v;
      return { ...rest, nsfw: flag };
    });
    if (touched) await writeVisits(key, next);
  }
  return changed + backfillHistoryNsfw(flags);
}

/**
 * Whether Frequent leaves NSFW communities out: "Hide NSFW from Frequent", or
 * the global "Hide NSFW posts" (which wins regardless).
 */
export function frequentHidesNsfw(
  settings: Pick<JanusSettings, "hideNsfw" | "hideNsfwFromFrequent">,
): boolean {
  return settings.hideNsfw || settings.hideNsfwFromFrequent;
}

async function frequentSettings(): Promise<Required<FavoritesOptions>> {
  try {
    const s = await loadSettings();
    return {
      excludeNsfw: frequentHidesNsfw(s),
      useHistory: s.historyFrequent,
      hackerNews: s.hackerNews,
    };
  } catch {
    // Settings unreadable: the safe defaults (NSFW hidden, history on).
    return { excludeNsfw: true, useHistory: true, hackerNews: true };
  }
}

export interface FavoritesOptions {
  /**
   * Leave NSFW communities out of the auto (Frequent) tail. Pins are never
   * filtered. Omitted → read from settings ({@link frequentHidesNsfw}).
   */
  excludeNsfw?: boolean;
  /**
   * Blend learned post/comment/vote history into Frequent
   * ({@link blendFrequent}). Omitted → the "Use my post history for
   * Frequent" setting.
   */
  useHistory?: boolean;
  /**
   * False leaves Hacker News out, pins included: switched off, it's nowhere
   * (and its pins are back when it is). Omitted → the setting.
   */
  hackerNews?: boolean;
}

/** Your own favorites choices: what you pinned, and what you took off Frequent. */
export interface FavoriteChoices {
  pinned: CommunityVisit[];
  /** Community ids. */
  hidden: string[];
}

/** What a backup holds, as pins and hidden ids; anything else is left out. */
export function coerceFavorites(raw: unknown): FavoriteChoices {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<
    string,
    unknown
  >;
  const pinned = (Array.isArray(o.pinned) ? o.pinned : [])
    .filter(
      (v): v is CommunityVisit =>
        isVisit(v) &&
        [v.source, v.instance, v.name, v.handle].every(
          (x) => typeof x === "string",
        ),
    )
    .map((v) => ({
      id: v.id,
      source: v.source,
      instance: v.instance,
      name: v.name,
      handle: v.handle,
      ...(typeof v.icon === "string" && { icon: v.icon }),
      ...(typeof v.nsfw === "boolean" && { nsfw: v.nsfw }),
      ...(v.nsfwInferred === true && { nsfwInferred: true }),
      count: v.count,
      lastTs: typeof v.lastTs === "number" ? v.lastTs : 0,
    }));
  const hidden = (Array.isArray(o.hidden) ? o.hidden : []).filter(
    (x): x is string => typeof x === "string",
  );
  return { pinned, hidden };
}

/** Throws while the Keychain copy of an old install couldn't be moved over. */
export async function favoriteChoices(): Promise<FavoriteChoices> {
  const choices = { pinned: await loadPins(), hidden: await readHidden() };
  if (!store.getString(MIGRATED_KEY))
    throw new Error("Pinned communities couldn't be read");
  return choices;
}

const favoriteListeners = new Set<() => void>();

/** Told when every pin is replaced at once, which no drawer asked for itself. */
export function subscribeFavorites(fn: () => void): () => void {
  favoriteListeners.add(fn);
  return () => {
    favoriteListeners.delete(fn);
  };
}

/** Every pin and hidden community at once (a restored backup). */
export async function replaceFavorites(next: FavoriteChoices): Promise<void> {
  await writeVisits(PIN_KEY, next.pinned);
  await writeHidden(next.hidden);
  for (const l of [...favoriteListeners]) l();
}

/** True when a community is manually pinned. */
export async function isPinned(id: string): Promise<boolean> {
  return (await loadPins()).some((p) => p.id === id);
}

/**
 * The favorites list: manual pins first (in pin order), then the top auto-ranked
 * communities ({@link blendFrequent}: visits + learned history), excluding
 * anything hidden or already pinned (and NSFW ones, per
 * {@link FavoritesOptions.excludeNsfw}). Hidden and pinned match by id AND
 * by community identity, so a learned entry for the same community via
 * another instance stays out too. `limit` bounds the auto tail only — pins
 * always all show.
 */
export async function loadFavorites(
  now: number,
  limit = 8,
  opts: FavoritesOptions = {},
): Promise<FavoriteEntry[]> {
  const needSettings =
    opts.excludeNsfw === undefined ||
    opts.useHistory === undefined ||
    opts.hackerNews === undefined;
  const [visits, pins, hidden, fromSettings] = await Promise.all([
    loadAll(),
    loadPins(),
    readHidden(),
    needSettings ? frequentSettings() : null,
  ]);
  const excludeNsfw = opts.excludeNsfw ?? fromSettings?.excludeNsfw ?? true;
  const useHistory = opts.useHistory ?? fromSettings?.useHistory ?? true;
  const hackerNews = opts.hackerNews ?? fromSettings?.hackerNews ?? true;
  const wanted = (c: CommunityVisit) => hackerNews || c.source !== "hn";
  const history = useHistory ? loadHistoryRanking(now) : [];
  const hiddenSet = new Set(hidden);
  const pinned: FavoriteEntry[] = pins
    .filter((p) => !hiddenSet.has(p.id) && wanted(p))
    .map((p) => ({ ...p, pinned: true }));
  const pinnedIds = new Set(pinned.map((p) => p.id));
  const pinnedKeys = new Set(pinned.map(historyIdentity));
  const hiddenKeys = new Set(
    [...visits, ...pins, ...history]
      .filter((c) => hiddenSet.has(c.id))
      .map(historyIdentity),
  );
  const auto: FavoriteEntry[] = blendFrequent(
    visits,
    history,
    now,
    limit,
    (c) =>
      !wanted(c) ||
      hiddenSet.has(c.id) ||
      hiddenKeys.has(c.key) ||
      pinnedIds.has(c.id) ||
      pinnedKeys.has(c.key) ||
      (excludeNsfw && c.nsfw === true),
  ).map((v) => ({ ...v, pinned: false }));
  return [...pinned, ...auto];
}

/**
 * The drawer's two favorite sections: every manual pin ("Pinned"), and the top
 * `limit` auto-ranked picks that aren't pinned or hidden ("Frequent").
 */
export async function loadPinnedAndFrequent(
  now: number,
  limit = 5,
  opts: FavoritesOptions = {},
): Promise<{ pinned: FavoriteEntry[]; frequent: FavoriteEntry[] }> {
  const all = await loadFavorites(now, limit, opts);
  return {
    pinned: all.filter((f) => f.pinned),
    frequent: all.filter((f) => !f.pinned),
  };
}
