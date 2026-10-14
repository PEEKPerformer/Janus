import { createMMKV } from "react-native-mmkv";

import type { SourceAdapter } from "../core/adapter";
import type { Comment, CommunityRef, Post } from "../core/model";
import { parseId, type JanusId, type SourceKind } from "../core/ids";
import type { PageCursor } from "../core/pagination";
import { atPriority, budgetHealthy, budgetOrigin } from "../core/requestBudget";
import { registerAccountCache } from "./accountCaches";
import { federatedAddress } from "./federatedAddress";

/**
 * Learned history — which communities YOU post, comment and vote in, so a
 * power user who signs in with hundreds of subscriptions gets a useful
 * Frequent list (and Plane Mode auto picks) on day one, before they've
 * browsed anything in Janus.
 *
 * Own accounts only, everything on-device: for each signed-in account we
 * read the account's own listings —
 *   Reddit: `/user/<me>/overview` (posts + comments, 100/page) and the
 *           private `/user/<me>/upvoted` (100/page);
 *   Lemmy:  `/user?person_id=<me>` (posts + comments, 50/page) and
 *           `/post/list?liked_only=true` (0.19+; older servers skipped);
 * capped at {@link OWN_ITEM_CAP} own items and {@link VOTE_ITEM_CAP} votes
 * (Reddit's listings stop at ~1000 anyway) — at most ~10 requests per
 * account. Nothing leaves the device beyond those requests to the account's
 * own server.
 *
 * Scoring, per community identity (the federated address, so the same Lemmy
 * community seen through two instances is one entry — the same rule as the
 * drawer and Plane Mode's packCommunities):
 *
 *   score = Σ weight(kind) · 0.5^(age / 45 days)
 *   weight: post 3 · comment 1 · upvote/like 0.5
 *
 * `age` is measured from the item's creation time (Reddit/Lemmy don't expose
 * WHEN you voted, so a vote is dated by its post). Each account keeps its top
 * {@link KEEP_PER_ACCOUNT} communities with `computedAt`; reads decay the
 * whole record further by the time since (one factor per account, so the
 * order within an account is stable while it fades against fresh browsing).
 *
 * Refresh: on sign-in (no record yet) and then weekly, while the app is
 * open and idle — see {@link historyRefreshDue}. A logout/removal sweeps the
 * account's record ({@link registerAccountCache}).
 */

export const HISTORY_WEIGHTS = { post: 3, comment: 1, vote: 0.5 } as const;
export const HISTORY_HALF_LIFE_MS = 45 * 24 * 60 * 60 * 1000;
/** A record older than this is refreshed (when conditions allow). */
export const HISTORY_REFRESH_MS = 7 * 24 * 60 * 60 * 1000;
/** After a failed attempt, wait this long before trying again. */
export const HISTORY_RETRY_MS = 6 * 60 * 60 * 1000;
/** Own posts + comments read per account. */
export const OWN_ITEM_CAP = 400;
/** Upvoted/liked posts read per account. */
export const VOTE_ITEM_CAP = 200;
/** Communities stored per account. */
export const KEEP_PER_ACCOUNT = 100;
/** Hard stop on pages per listing, whatever the server's page size. */
const MAX_PAGES = 8;

export type ActivityKind = keyof typeof HISTORY_WEIGHTS;

/** One thing you did in a community. */
export interface HistoryActivity {
  kind: ActivityKind;
  community: CommunityRef;
  /** When the item was created (epoch ms). */
  ts: number;
  /** The item (post) is marked NSFW — infers an unknown community flag. */
  postNsfw?: boolean;
}

/** A community you're active in, as stored (and as merged across accounts). */
export interface HistoryCommunity {
  /** Federation-stable identity ({@link historyIdentity}). */
  key: string;
  id: string;
  source: SourceKind;
  instance: string;
  name: string;
  handle: string;
  icon?: string;
  /** Community is NSFW; absent = unknown. */
  nsfw?: boolean;
  /** Decayed score as of the record's `computedAt` (or of the merge's `now`). */
  score: number;
  posts: number;
  comments: number;
  votes: number;
  /** Newest activity seen (epoch ms). */
  lastTs: number;
}

export interface AccountHistory {
  accountId: string;
  computedAt: number;
  communities: HistoryCommunity[];
}

/** Same identity the drawer and packCommunities de-dupe by. */
export function historyIdentity(c: { id: string; handle?: string }): string {
  return federatedAddress(c.id, c.handle, "community") ?? c.id;
}

const decay = (ageMs: number) =>
  Math.pow(0.5, Math.max(0, ageMs) / HISTORY_HALF_LIFE_MS);

/** The activity a listing item stands for (null when it names no community). */
export function activityOf(
  item: Post | Comment,
  kind: ActivityKind,
): HistoryActivity | null {
  if ("title" in item) {
    if (!item.community?.id) return null;
    return {
      kind,
      community: item.community,
      ts: item.createdAt,
      postNsfw: item.isNSFW,
    };
  }
  const community = item.context?.community;
  if (!community?.id) return null;
  return { kind, community, ts: item.createdAt };
}

/**
 * Aggregate activities into per-community scores (see the module doc),
 * best first, top `keep`. Pure.
 */
export function scoreHistory(
  activities: readonly HistoryActivity[],
  now: number,
  keep = KEEP_PER_ACCOUNT,
): HistoryCommunity[] {
  const byKey = new Map<string, HistoryCommunity & { nsfwInferred?: true }>();
  for (const a of activities) {
    let parts: { source: SourceKind; instance: string };
    try {
      parts = parseId(a.community.id as JanusId);
    } catch {
      continue;
    }
    const key = historyIdentity(a.community);
    let e = byKey.get(key);
    if (!e) {
      e = {
        key,
        id: a.community.id,
        source: parts.source,
        instance: parts.instance,
        name: a.community.name,
        handle: a.community.handle,
        score: 0,
        posts: 0,
        comments: 0,
        votes: 0,
        lastTs: 0,
      };
      byKey.set(key, e);
    }
    e.score += HISTORY_WEIGHTS[a.kind] * decay(now - a.ts);
    if (a.kind === "post") e.posts++;
    else if (a.kind === "comment") e.comments++;
    else e.votes++;
    e.lastTs = Math.max(e.lastTs, a.ts);
    if (!e.icon && a.community.icon) e.icon = a.community.icon;
    // A community-level flag wins; an NSFW post only fills in an unknown one.
    if (typeof a.community.nsfw === "boolean") {
      if (e.nsfw === undefined || e.nsfwInferred) {
        e.nsfw = a.community.nsfw;
        delete e.nsfwInferred;
      }
    } else if (a.postNsfw && e.nsfw === undefined) {
      e.nsfw = true;
      e.nsfwInferred = true;
    }
  }
  return [...byKey.values()]
    .map(({ nsfwInferred: _inferred, ...e }) => e)
    .sort((a, b) => b.score - a.score || b.lastTs - a.lastTs)
    .slice(0, keep);
}

// --- Collection ---------------------------------------------------------------

/** Items per request: each source's maximum. */
const pageSize = (adapter: SourceAdapter) =>
  adapter.source === "reddit" ? 100 : 50;

async function drain<T>(
  fetchPage: (cursor: PageCursor | undefined) => Promise<{
    items: T[];
    nextCursor?: PageCursor;
  }>,
  cap: number,
): Promise<T[]> {
  const out: T[] = [];
  let cursor: PageCursor | undefined;
  for (let page = 0; page < MAX_PAGES && out.length < cap; page++) {
    const res = await fetchPage(cursor);
    out.push(...res.items);
    if (res.items.length === 0 || res.nextCursor === undefined) break;
    cursor = res.nextCursor;
  }
  return out.slice(0, cap);
}

export interface CollectOptions {
  signal?: AbortSignal;
  ownCap?: number;
  voteCap?: number;
}

/**
 * Read a signed-in account's own history (see the module doc for endpoints
 * and caps). Throws only when NOTHING could be read; a failed or unsupported
 * vote listing just contributes no votes.
 */
export async function collectAccountActivity(
  adapter: SourceAdapter,
  opts: CollectOptions = {},
): Promise<HistoryActivity[]> {
  const me = adapter.account;
  if (me.isGuest) return [];
  const limit = pageSize(adapter);
  const signal = opts.signal;
  const out: HistoryActivity[] = [];
  let ownError: unknown = null;
  try {
    const own = await drain(
      (cursor) =>
        adapter.getUserContent(me.id, "overview", { cursor, limit, signal }),
      opts.ownCap ?? OWN_ITEM_CAP,
    );
    for (const item of own) {
      const a = activityOf(item, "title" in item ? "post" : "comment");
      if (a) out.push(a);
    }
  } catch (e) {
    ownError = e;
  }
  let votesOk = false;
  if (adapter.getUpvotedPosts) {
    const getUpvoted = adapter.getUpvotedPosts.bind(adapter);
    try {
      const voted = await drain(
        (cursor) => getUpvoted({ cursor, limit, signal }),
        opts.voteCap ?? VOTE_ITEM_CAP,
      );
      for (const p of voted) {
        const a = activityOf(p, "vote");
        if (a) out.push(a);
      }
      votesOk = true;
    } catch {
      /* private listing refused / old server: no votes this time */
    }
  }
  if (ownError && !votesOk) throw ownError;
  return out;
}

// --- Storage ------------------------------------------------------------------

const store = createMMKV({ id: "janus.historyAffinity.v1" });
const RECORD = "acct:";
const ATTEMPT = "attempt:";
const norm = (accountId: string) => accountId.toLowerCase();

function isRecord(v: unknown): v is AccountHistory {
  return (
    !!v &&
    typeof (v as AccountHistory).accountId === "string" &&
    typeof (v as AccountHistory).computedAt === "number" &&
    Array.isArray((v as AccountHistory).communities)
  );
}

export function readAccountHistory(accountId: string): AccountHistory | null {
  try {
    const raw = store.getString(RECORD + norm(accountId));
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function writeAccountHistory(h: AccountHistory): void {
  try {
    store.set(RECORD + norm(h.accountId), JSON.stringify(h));
  } catch {
    /* non-fatal */
  }
  notify();
}

function lastAttemptAt(accountId: string): number {
  const v = Number(store.getString(ATTEMPT + norm(accountId)));
  return Number.isFinite(v) ? v : 0;
}

function markAttempt(accountId: string, now: number): void {
  try {
    store.set(ATTEMPT + norm(accountId), String(now));
  } catch {
    /* non-fatal */
  }
}

function allRecords(): AccountHistory[] {
  let keys: string[] = [];
  try {
    keys = store.getAllKeys().filter((k) => k.startsWith(RECORD));
  } catch {
    return [];
  }
  const out: AccountHistory[] = [];
  for (const k of keys) {
    const rec = readAccountHistory(k.slice(RECORD.length));
    if (rec) out.push(rec);
  }
  return out;
}

/** Forget everything learned for one account (logout / removal). */
export function removeAccountHistory(accountId: string): void {
  try {
    store.remove(RECORD + norm(accountId));
    store.remove(ATTEMPT + norm(accountId));
  } catch {
    /* best-effort */
  }
  notify();
}

/**
 * "Clear learned history": drop every account's learned communities. Each
 * signed-in account in `accountIds` keeps an EMPTY record dated `now`, so it
 * isn't immediately re-learned — the normal weekly refresh relearns it while
 * "Use my post history" is on.
 */
export function clearLearnedHistory(
  accountIds: readonly string[],
  now: number,
): void {
  try {
    for (const k of store.getAllKeys()) store.remove(k);
  } catch {
    /* best-effort */
  }
  for (const id of accountIds)
    writeAccountHistory({ accountId: id, computedAt: now, communities: [] });
  notify();
}

// Swept with every other account-scoped store on logout/removal
// (contentCaches.invalidateAccountCaches → sweepAccountCaches).
registerAccountCache({ removeForAccount: removeAccountHistory });

// --- Change notifications -------------------------------------------------------

const listeners = new Set<() => void>();
function notify(): void {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      /* a listener must never break the others */
    }
  }
}

/** Fires whenever any account's learned history changes. */
export function subscribeHistory(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// --- Reading --------------------------------------------------------------------

/**
 * Every stored account's history merged by community identity, each record
 * decayed from its `computedAt` to `now`, best first. `accountIds` limits it
 * to those accounts (default: every stored record — records only exist for
 * signed-in accounts; logout sweeps them). Pure over the store.
 */
export function loadHistoryRanking(
  now: number,
  accountIds?: readonly string[],
): HistoryCommunity[] {
  const only = accountIds ? new Set(accountIds.map(norm)) : null;
  return mergeHistories(
    allRecords().filter((r) => !only || only.has(norm(r.accountId))),
    now,
  );
}

/** Merge account records (see {@link loadHistoryRanking}). Pure. */
export function mergeHistories(
  records: readonly AccountHistory[],
  now: number,
): HistoryCommunity[] {
  const byKey = new Map<string, HistoryCommunity>();
  const lead = new Map<string, number>();
  for (const r of records) {
    const f = decay(now - r.computedAt);
    for (const c of r.communities) {
      const score = c.score * f;
      const e = byKey.get(c.key);
      if (!e) {
        byKey.set(c.key, { ...c, score });
        lead.set(c.key, score);
        continue;
      }
      // Same community via two accounts: sum the evidence; the snapshot
      // (id, routing instance) comes from the account with the most of it.
      const merged: HistoryCommunity = {
        ...(score > (lead.get(c.key) ?? 0) ? c : e),
        key: c.key,
        score: e.score + score,
        posts: e.posts + c.posts,
        comments: e.comments + c.comments,
        votes: e.votes + c.votes,
        lastTs: Math.max(e.lastTs, c.lastTs),
        icon: e.icon ?? c.icon,
        nsfw: e.nsfw === true || c.nsfw === true ? true : (e.nsfw ?? c.nsfw),
      };
      if (score > (lead.get(c.key) ?? 0)) lead.set(c.key, score);
      byKey.set(c.key, merged);
    }
  }
  return [...byKey.values()].sort(
    (a, b) => b.score - a.score || b.lastTs - a.lastTs,
  );
}

/**
 * Fill in the community-level NSFW flag from Community objects already in
 * hand (the subscription list) — no network. Only unknown flags change.
 */
export function backfillHistoryNsfw(
  flags: ReadonlyMap<string, boolean>,
): number {
  if (flags.size === 0) return 0;
  let changed = 0;
  for (const rec of allRecords()) {
    let touched = false;
    const communities = rec.communities.map((c) => {
      const flag = flags.get(c.id);
      if (flag === undefined || typeof c.nsfw === "boolean") return c;
      touched = true;
      changed++;
      return { ...c, nsfw: flag };
    });
    if (touched) writeAccountHistory({ ...rec, communities });
  }
  return changed;
}

// --- Refresh policy ------------------------------------------------------------

export interface RefreshConditions {
  /** App in the foreground. */
  active: boolean;
  lowPower: boolean;
  /** Device is hot ("serious"/"critical"). */
  hot: boolean;
  /** A Plane Mode pack is running (don't compete for the network). */
  packing: boolean;
  /**
   * The account's origin is short on request budget (or 429-paused). Unset:
   * {@link historyDecisionFor} reads the shared budget registry.
   */
  budgetLow?: boolean;
}

export type RefreshDecision =
  | { run: true; reason: "signIn" | "weekly" }
  | {
      run: false;
      reason:
        | "disabled"
        | "guest"
        | "fresh"
        | "retryLater"
        | "background"
        | "busy";
    };

/**
 * Whether to (re)learn an account's history now. Pure.
 *  - Off ("Use my post history for Frequent") or a guest → never.
 *  - A failed attempt waits {@link HISTORY_RETRY_MS} before the next.
 *  - No record yet (just signed in / restored) → now, while the app is open:
 *    it's ~10 small requests and the moment it matters most (onboarding's
 *    picks, an empty Frequent) — Low Power doesn't hold it.
 *  - Otherwise weekly ({@link HISTORY_REFRESH_MS}), and only when idle:
 *    app open, not in Low Power Mode, not hot, no pack running.
 */
export function historyRefreshDue(args: {
  enabled: boolean;
  isGuest: boolean;
  record: Pick<AccountHistory, "computedAt"> | null;
  lastAttemptAt: number;
  now: number;
  conditions: RefreshConditions;
}): RefreshDecision {
  const { record, now, conditions: c } = args;
  if (!args.enabled) return { run: false, reason: "disabled" };
  if (args.isGuest) return { run: false, reason: "guest" };
  if (record && now - record.computedAt < HISTORY_REFRESH_MS)
    return { run: false, reason: "fresh" };
  if (
    args.lastAttemptAt > (record?.computedAt ?? 0) &&
    now - args.lastAttemptAt < HISTORY_RETRY_MS
  )
    return { run: false, reason: "retryLater" };
  if (!c.active) return { run: false, reason: "background" };
  // ~10–16 requests: only out of a healthy budget, never into a strained one.
  if (c.budgetLow) return { run: false, reason: "busy" };
  if (!record) return { run: true, reason: "signIn" };
  if (c.lowPower || c.hot || c.packing) return { run: false, reason: "busy" };
  return { run: true, reason: "weekly" };
}

const inflight = new Map<string, Promise<AccountHistory | null>>();

/**
 * Learn (or re-learn) one account's history now and store it. Concurrent
 * calls for the same account share one run. Resolves null when nothing could
 * be read (the attempt is remembered for {@link historyRefreshDue}).
 */
export function refreshAccountHistory(
  adapter: SourceAdapter,
  now: number = Date.now(),
  opts: CollectOptions = {},
): Promise<AccountHistory | null> {
  const accountId = adapter.account.id;
  const key = norm(accountId);
  const running = inflight.get(key);
  if (running) return running;
  const run = (async () => {
    markAttempt(accountId, now);
    try {
      // Deferrable: the background tier of the origin's request budget
      // (paced, and dropped rather than queued when the budget runs low).
      const activities = await collectAccountActivity(
        atPriority(adapter, "background"),
        opts,
      );
      // Signed out while we were reading: don't resurrect its record.
      if (adapter.account.isGuest || norm(adapter.account.id) !== key)
        return null;
      const rec: AccountHistory = {
        accountId,
        computedAt: now,
        communities: scoreHistory(activities, now),
      };
      writeAccountHistory(rec);
      return rec;
    } catch {
      return null;
    }
  })().finally(() => inflight.delete(key));
  inflight.set(key, run);
  return run;
}

/** The refresh decision for an adapter, reading its stored state. */
export function historyDecisionFor(
  adapter: SourceAdapter,
  enabled: boolean,
  now: number,
  conditions: RefreshConditions,
): RefreshDecision {
  return historyRefreshDue({
    enabled,
    isGuest: adapter.account.isGuest,
    record: adapter.account.isGuest
      ? null
      : readAccountHistory(adapter.account.id),
    lastAttemptAt: adapter.account.isGuest
      ? 0
      : lastAttemptAt(adapter.account.id),
    now,
    conditions: {
      ...conditions,
      budgetLow:
        conditions.budgetLow ??
        !budgetHealthy(budgetOrigin(adapter.source, adapter.instance)),
    },
  });
}

/**
 * Run whatever refreshes are due for these adapters, one account at a time.
 * Returns how many accounts were (re)learned.
 */
export async function refreshDueHistories(
  adapters: readonly SourceAdapter[],
  opts: {
    enabled: boolean;
    now?: number;
    conditions: () => RefreshConditions;
  },
): Promise<number> {
  let n = 0;
  for (const a of adapters) {
    const now = opts.now ?? Date.now();
    if (!historyDecisionFor(a, opts.enabled, now, opts.conditions()).run)
      continue;
    if (await refreshAccountHistory(a, now)) n++;
  }
  return n;
}

/**
 * The account's history, learning it first when there's no record yet
 * (onboarding's picks right after a sign-in). Never throws; resolves null
 * on timeout or failure — the run keeps going and lands for Frequent.
 */
export async function ensureAccountHistory(
  adapter: SourceAdapter,
  timeoutMs: number,
  now: number = Date.now(),
): Promise<AccountHistory | null> {
  if (adapter.account.isGuest) return null;
  const existing = readAccountHistory(adapter.account.id);
  if (existing) return existing;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  try {
    return await Promise.race([refreshAccountHistory(adapter, now), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Test hook: forget in-flight runs and listeners. */
export function __resetHistoryAffinity(): void {
  inflight.clear();
  listeners.clear();
}
