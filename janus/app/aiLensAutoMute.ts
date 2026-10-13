import { createMMKV } from "react-native-mmkv";

import type { Comment, Post } from "../core/model";
import { noteVerdictItem, textKey, type AiVerdict } from "./aiLens";
import { getAiLensPolicy, type AiAutoMutePolicy } from "./aiLensPolicy";
import { federatedAddress } from "./federatedAddress";

/**
 * AI Lens auto-mute — the strike ledger behind the opt-in "nuclear option".
 *
 * The standing rule is "the detector only labels, the policy decides, nothing
 * is removed silently". This is the one explicit, user-requested exception,
 * so it is built to be transparent and reversible:
 *
 *  - OFF by default (`policy.autoMute.enabled`), behind a confirmation sheet.
 *  - "Mute" is the ordinary Janus-only mute list (settings filters). Nothing
 *    here ever calls a Reddit/Lemmy block API.
 *  - A STRIKE is one text (post body or comment) judged the TOP AI level at
 *    ≥ `minConfidence`, at least `minTokens` long, written by someone else.
 *    The same text counts once (content hash) and the same post/comment
 *    counts once (item id), so a crosspost or a re-judged comment can't
 *    double-count. Strikes age out after {@link STRIKE_TTL_MS}.
 *  - At `strikes` strikes the author becomes an auto-mute RECORD carrying its
 *    evidence (excerpts + confidences). The UI bridge applies it to the mute
 *    list and toasts "Muted u/x · Undo · Review".
 *  - Undo / Unmute removes the mute, clears the strikes and ALLOWLISTS the
 *    person: never auto-muted again unless the user resets the allowlist.
 *  - Rate limit: at most {@link AUTO_MUTE_MAX_PER_DAY} auto-mutes per rolling
 *    24 h. Past that a record is only a SUGGESTION (not muted) — a bad model
 *    day can't sweep through a feed.
 *
 * What never counts (see {@link strikeSkipReason}): your own accounts, people
 * already muted or allowlisted, AutoModerator and other system/bot accounts
 * (templated notices read machine-like and muting them is noise),
 * moderator/admin-distinguished content (official, often templated notices —
 * the same false-positive class), and text that doesn't look English (the
 * detector is English-only; see {@link looksEnglish}).
 *
 * Fail-closed: until the UI has told the ledger who "you" are
 * ({@link setAutoMuteContext}), nothing is recorded — a strike against your
 * own account is the one mistake this must not make.
 *
 * Storage (MMKV `janus.aiAutoMute.v1`): one key per author with strikes
 * (`s:<authorKey>`), plus `records` and `allow` lists. Author keys are the
 * federation-stable address (`lemmy:user:alice@lemmy.world`), so the same
 * person read through two instances shares one ledger.
 */

/** Auto-mutes per rolling 24 h before further ones become suggestions. */
export const AUTO_MUTE_MAX_PER_DAY = 10;
/** Strikes older than this no longer count. */
export const STRIKE_TTL_MS = 90 * 24 * 60 * 60 * 1000;
/** Most authors with pending strikes kept (oldest-struck evicted first). */
export const LEDGER_AUTHOR_CAP = 2000;
/** Evidence excerpt length. */
export const EXCERPT_MAX = 140;
const DAY_MS = 24 * 60 * 60 * 1000;

/** What a strike is judged against: one post body or comment and its author. */
export interface AiStrikeSubject {
  /** The post or comment id. */
  itemId: string;
  kind: "post" | "comment";
  /** The thread it belongs to (the post itself for a post) — opens evidence. */
  postId: string;
  text: string;
  author: { id: string; handle: string };
  distinguished?: "moderator" | "admin" | null;
  /** Where it was posted — only for the all-time AI Lens stats. */
  community?: { id: string; handle: string } | null;
}

export interface AiStrike {
  /** Content hash of the judged text (model-independent). */
  textId: string;
  itemId: string;
  postId: string;
  kind: "post" | "comment";
  at: number;
  confidence: number;
  excerpt: string;
}

interface AuthorStrikes {
  authorId: string;
  handle: string;
  strikes: AiStrike[];
}

export type AutoMuteStatus = "muted" | "suggested";

export interface AutoMuteRecord {
  /** Federated author key (see {@link authorKey}). */
  key: string;
  /** The JanusId added to the mute list. */
  authorId: string;
  handle: string;
  at: number;
  evidence: AiStrike[];
  /** "suggested" = the daily limit was reached; not muted until accepted. */
  status: AutoMuteStatus;
  /** The mute has been written to the settings mute list. */
  applied: boolean;
  /** The user reviewed it and chose "Keep muted". */
  kept: boolean;
}

export interface AllowEntry {
  key: string;
  /** A JanusId for the person, when known (names them in Settings). */
  authorId?: string;
  handle: string;
  at: number;
}

export type StrikeSkip =
  | "not-top-level"
  | "low-confidence"
  | "too-short"
  | "no-author"
  | "own"
  | "system"
  | "distinguished"
  | "non-english"
  | "allowlisted"
  | "already-muted";

export interface AutoMuteContext {
  /** Author keys/ids of every signed-in account (see {@link ownKeysFor}). */
  ownKeys: Iterable<string>;
  /** Is this person on the mute list already (manual or auto)? */
  isMuted?: (authorId: string, handle: string) => boolean;
}

export type AutoMuteEvent =
  | { type: "muted"; record: AutoMuteRecord }
  | { type: "suggested"; record: AutoMuteRecord }
  | { type: "changed" };

const store = createMMKV({ id: "janus.aiAutoMute.v1" });
const STRIKE_PREFIX = "s:";
const RECORDS_KEY = "records";
const ALLOW_KEY = "allow";

// --- subjects ---------------------------------------------------------------

export function subjectFromPost(post: Post): AiStrikeSubject | null {
  const text = post.body?.text?.trim();
  if (!text || !post.author?.id) return null;
  return {
    itemId: post.id,
    kind: "post",
    postId: post.id,
    text,
    author: { id: post.author.id, handle: post.author.handle },
    distinguished:
      post.ext?.source === "reddit" ? (post.ext.distinguished ?? null) : null,
    community: post.community,
  };
}

/** `community`: the thread's community when the comment doesn't carry one. */
export function subjectFromComment(
  c: Comment,
  community?: { id: string; handle: string } | null,
): AiStrikeSubject | null {
  const text = c.body?.text?.trim();
  if (!text || !c.author?.id) return null;
  return {
    itemId: c.id,
    kind: "comment",
    postId: c.postId,
    text,
    author: { id: c.author.id, handle: c.author.handle },
    distinguished: c.distinguished ?? null,
    community: c.context?.community ?? community ?? null,
  };
}

/** One ledger key per person: the federated address, else the raw id. */
export function authorKey(author: { id: string; handle?: string }): string {
  return federatedAddress(author.id, author.handle, "user") ?? author.id;
}

/** Keys that identify a signed-in account (address + raw id). */
export function ownKeysFor(
  accounts: { id: string; username: string; isGuest?: boolean }[],
): string[] {
  const keys: string[] = [];
  for (const a of accounts) {
    if (a.isGuest) continue;
    keys.push(a.id);
    const addr = federatedAddress(a.id, a.username, "user");
    if (addr) keys.push(addr);
  }
  return keys;
}

// --- eligibility --------------------------------------------------------------

/**
 * System and bot accounts never earn strikes: AutoModerator's templated
 * notices (and other bots' boilerplate) read machine-written by design, and
 * muting them is noise, not signal. Bare names; compared lowercased.
 */
const SYSTEM_ACCOUNTS = new Set([
  "automoderator",
  "reddit",
  "[deleted]",
  "deleted",
  "[removed]",
]);

export function isSystemAccount(handle: string): boolean {
  const bare = handle
    .trim()
    .toLowerCase()
    .replace(/^@/, "")
    .replace(/^\/?u\//, "")
    .split("@")[0];
  if (!bare || SYSTEM_ACCOUNTS.has(bare)) return true;
  // RemindMeBot, sneakpeekbot, WikiSummarizerBot, lemmy_bot… — skipping a
  // human whose name ends in "bot" only ever errs toward NOT muting.
  return /bot$/.test(bare);
}

/** Function words that are unambiguously English: words other Latin-script
 * languages use too ("is", "was", "so", "also", "do", "will"…) are left out. */
const EN_STOPWORDS = new Set(
  (
    "the and of to that it for with this you are have be not but they what " +
    "which would there their can from by or as if my we he she about just " +
    "been has more when your i it's don't i'm can't that's were had them " +
    "than then some could should because into only very how why who its " +
    "our out get like"
  ).split(" "),
);

/**
 * Cheap "is this English?" check — the detector is trained on English, and a
 * confident verdict on other languages is not a verdict worth acting on.
 * After dropping URLs, code and markdown link targets:
 *  1. ≥ 90% of the letters are ASCII (Cyrillic, CJK, Arabic, Greek… fail; so
 *     does accent-heavy Latin text), and
 *  2. ≥ 15% of the words are common English function words (English prose
 *     runs ~35–50%; Spanish, French or German prose sits near 0–5%, because
 *     the list avoids words those languages share).
 * Errs toward "not English" on very short or word-poor text (< 20 words) —
 * a strike then simply isn't counted.
 */
export function looksEnglish(text: string): boolean {
  const clean = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`]*`/g, " ")
    .replace(/\]\([^)]*\)/g, "] ")
    .replace(/https?:\/\/\S+/g, " ");
  const letters = clean.match(/\p{L}/gu);
  if (!letters || !letters.length) return false;
  let ascii = 0;
  for (const l of letters) if (/[a-z]/i.test(l)) ascii++;
  if (ascii / letters.length < 0.9) return false;
  const words = clean.toLowerCase().match(/[a-z]+(?:'[a-z]+)?/g) ?? [];
  if (words.length < 20) return false;
  let stop = 0;
  for (const w of words) if (EN_STOPWORDS.has(w)) stop++;
  return stop / words.length >= 0.15;
}

/** Is this verdict a strike-grade one on its own (level, confidence, length)? */
export function isStrikeGrade(
  verdict: Pick<AiVerdict, "index" | "confidence" | "tokens" | "probs">,
  policy: AiAutoMutePolicy,
): StrikeSkip | null {
  const top = Math.max(1, (verdict.probs?.length || 4) - 1);
  if (verdict.index < top) return "not-top-level";
  if (verdict.confidence < policy.minConfidence) return "low-confidence";
  if (verdict.tokens < policy.minTokens) return "too-short";
  return null;
}

let context: {
  own: Set<string>;
  isMuted?: AutoMuteContext["isMuted"];
} | null = null;

/** Tell the ledger who "you" are (and who's muted). Until then nothing counts. */
export function setAutoMuteContext(ctx: AutoMuteContext | null): void {
  context = ctx ? { own: new Set(ctx.ownKeys), isMuted: ctx.isMuted } : null;
}

/**
 * Why this judged text does NOT count as a strike (null = it counts). Pure
 * apart from the allowlist read; `ctx` defaults to the registered context.
 */
export function strikeSkipReason(
  subject: AiStrikeSubject,
  verdict: Pick<AiVerdict, "index" | "confidence" | "tokens" | "probs">,
  policy: AiAutoMutePolicy,
  ctx: AutoMuteContext | null = null,
): StrikeSkip | null {
  const grade = isStrikeGrade(verdict, policy);
  if (grade) return grade;
  const { author } = subject;
  if (!author?.id) return "no-author";
  const key = authorKey(author);
  const own = ctx ? new Set(ctx.ownKeys) : context?.own;
  if (own && (own.has(key) || own.has(author.id))) return "own";
  if (isSystemAccount(author.handle ?? "")) return "system";
  if (subject.distinguished) return "distinguished";
  if (!looksEnglish(subject.text)) return "non-english";
  if (allowMap().has(key)) return "allowlisted";
  const isMuted = ctx ? ctx.isMuted : context?.isMuted;
  if (isMuted?.(author.id, author.handle)) return "already-muted";
  if (recordFor(key)) return "already-muted";
  return null;
}

// --- storage ------------------------------------------------------------------

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = store.getString(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown): void {
  try {
    store.set(key, JSON.stringify(value));
  } catch {
    /* best-effort */
  }
}

// Parsed lists cached by their raw string: always consistent with storage,
// and a thread asking "auto-muted?" per row doesn't re-parse per row.
let recordsRaw: string | undefined;
let recordsParsed: AutoMuteRecord[] = [];
function records(): AutoMuteRecord[] {
  let raw: string | undefined;
  try {
    raw = store.getString(RECORDS_KEY);
  } catch {
    raw = undefined;
  }
  if (raw === recordsRaw) return recordsParsed;
  recordsRaw = raw;
  try {
    const v = raw ? (JSON.parse(raw) as unknown) : [];
    recordsParsed = Array.isArray(v) ? (v as AutoMuteRecord[]) : [];
  } catch {
    recordsParsed = [];
  }
  return recordsParsed;
}
function saveRecords(list: AutoMuteRecord[]): void {
  write(RECORDS_KEY, list);
}

let allowRaw: string | undefined;
let allowParsed = new Map<string, AllowEntry>();
function allowMap(): Map<string, AllowEntry> {
  let raw: string | undefined;
  try {
    raw = store.getString(ALLOW_KEY);
  } catch {
    raw = undefined;
  }
  if (raw === allowRaw) return allowParsed;
  allowRaw = raw;
  try {
    const v = raw ? (JSON.parse(raw) as unknown) : [];
    allowParsed = new Map(
      (Array.isArray(v) ? (v as AllowEntry[]) : []).map((e) => [e.key, e]),
    );
  } catch {
    allowParsed = new Map();
  }
  return allowParsed;
}
function saveAllow(map: Map<string, AllowEntry>): void {
  write(ALLOW_KEY, [...map.values()]);
}

function readStrikes(key: string, now: number): AuthorStrikes | null {
  const v = readJson<AuthorStrikes | null>(STRIKE_PREFIX + key, null);
  if (!v || !Array.isArray(v.strikes)) return null;
  const live = v.strikes.filter((s) => now - s.at <= STRIKE_TTL_MS);
  return live.length ? { ...v, strikes: live } : null;
}

function strikeKeys(): string[] {
  try {
    return store.getAllKeys().filter((k) => k.startsWith(STRIKE_PREFIX));
  } catch {
    return [];
  }
}

/** Keep the ledger bounded: drop the authors struck longest ago. */
function evictOverCap(): void {
  const keys = strikeKeys();
  if (keys.length <= LEDGER_AUTHOR_CAP) return;
  const aged = keys.map((k) => {
    const v = readJson<AuthorStrikes | null>(k, null);
    const last = v?.strikes?.reduce((m, s) => Math.max(m, s.at), 0) ?? 0;
    return { k, last };
  });
  aged.sort((a, b) => a.last - b.last);
  for (const e of aged.slice(0, keys.length - LEDGER_AUTHOR_CAP))
    store.remove(e.k);
}

// --- events -------------------------------------------------------------------

const listeners = new Set<(e: AutoMuteEvent) => void>();

/** Ledger changes (new mute/suggestion, undo, review…). Fired async. */
export function subscribeAutoMute(fn: (e: AutoMuteEvent) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

function emit(e: AutoMuteEvent): void {
  // Deferred: verdicts are noted from render-adjacent code (memo/effects);
  // the bridge must never set settings state mid-render.
  void Promise.resolve().then(() => {
    listeners.forEach((fn) => {
      try {
        fn(e);
      } catch {
        /* a listener must never break the ledger */
      }
    });
  });
}

// --- recording ----------------------------------------------------------------

/** Items already evaluated while the feature was on (per session). */
const evaluated = new Set<string>();
const EVALUATED_CAP = 20_000;

/** Test seam: forget the session memo and context. */
export function __resetAutoMuteMemory(): void {
  evaluated.clear();
  context = null;
  recordsRaw = undefined;
  recordsParsed = [];
  allowRaw = undefined;
  allowParsed = new Map();
}

export function excerptOf(text: string): string {
  const flat = text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`>#~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return flat.length <= EXCERPT_MAX
    ? flat
    : `${flat.slice(0, EXCERPT_MAX - 1).trimEnd()}…`;
}

export interface StrikeOutcome {
  /** This call recorded a NEW strike. */
  counted: boolean;
  strikes: number;
  of: number;
  /** The strike crossed the threshold. */
  result?: AutoMuteStatus;
}

/**
 * A verdict landed for a post/comment: count it if it's a strike. Cheap and
 * idempotent — feeds call it for every visible verdict on every change.
 * Returns null when nothing was recorded (off, not strike-grade, skipped,
 * or already counted).
 */
export function noteAiVerdict(
  subject: AiStrikeSubject | null | undefined,
  verdict: AiVerdict | null | undefined,
  now: number = Date.now(),
): StrikeOutcome | null {
  if (!subject || !verdict) return null;
  // All-time stats attribution (kind/source/community) — independent of
  // auto-mute; free unless a fresh verdict is waiting for its context.
  noteVerdictItem(subject.text, {
    id: subject.itemId,
    community: subject.community,
  });
  const policy = getAiLensPolicy().autoMute;
  if (!policy.enabled) return null;
  // Strike-grade first: almost every verdict stops here, before any I/O.
  if (isStrikeGrade(verdict, policy)) return null;
  if (!context) return null; // fail closed: "you" unknown yet
  const textId = textKey(subject.text, "");
  const memo = `${subject.itemId}|${textId}`;
  if (evaluated.has(memo)) return null;
  if (evaluated.size >= EVALUATED_CAP) evaluated.clear();
  evaluated.add(memo);
  if (strikeSkipReason(subject, verdict, policy)) return null;

  const key = authorKey(subject.author);
  const prior = readStrikes(key, now);
  const strikes = prior?.strikes ?? [];
  // Each text once; each post/comment once.
  if (strikes.some((s) => s.textId === textId || s.itemId === subject.itemId))
    return null;
  const strike: AiStrike = {
    textId,
    itemId: subject.itemId,
    postId: subject.postId,
    kind: subject.kind,
    at: now,
    confidence: verdict.confidence,
    excerpt: excerptOf(subject.text),
  };
  const next = [...strikes, strike];
  if (next.length < policy.strikes) {
    write(STRIKE_PREFIX + key, {
      authorId: subject.author.id,
      handle: subject.author.handle,
      strikes: next,
    } satisfies AuthorStrikes);
    evictOverCap();
    emit({ type: "changed" });
    return { counted: true, strikes: next.length, of: policy.strikes };
  }

  // Threshold reached: the strikes become the record's evidence.
  store.remove(STRIKE_PREFIX + key);
  const status: AutoMuteStatus =
    mutesInLastDay(now) >= AUTO_MUTE_MAX_PER_DAY ? "suggested" : "muted";
  const record: AutoMuteRecord = {
    key,
    authorId: subject.author.id,
    handle: subject.author.handle,
    at: now,
    evidence: next,
    status,
    applied: false,
    kept: false,
  };
  saveRecords([...records().filter((r) => r.key !== key), record]);
  emit({ type: status, record });
  return {
    counted: true,
    strikes: next.length,
    of: policy.strikes,
    result: status,
  };
}

/** Auto-mutes (not suggestions) made in the rolling 24 h before `now`. */
export function mutesInLastDay(now: number = Date.now()): number {
  return records().filter((r) => r.status === "muted" && now - r.at < DAY_MS)
    .length;
}

// --- reading --------------------------------------------------------------------

export function listAutoMutes(): AutoMuteRecord[] {
  return records()
    .filter((r) => r.status === "muted")
    .sort((a, b) => b.at - a.at);
}

export function listSuggestions(): AutoMuteRecord[] {
  return records()
    .filter((r) => r.status === "suggested")
    .sort((a, b) => b.at - a.at);
}

export function listAllowlist(): AllowEntry[] {
  return [...allowMap().values()].sort((a, b) => b.at - a.at);
}

/** Records the bridge still has to write to the mute list. */
export function pendingAutoMutes(): AutoMuteRecord[] {
  return records().filter((r) => r.status === "muted" && !r.applied);
}

function recordFor(key: string): AutoMuteRecord | undefined {
  return records().find((r) => r.key === key);
}

/** The auto-mute record behind a mute-list entry (id or same person). */
export function autoMuteRecordFor(
  authorId: string,
  handle?: string,
): AutoMuteRecord | null {
  const list = records();
  if (!list.length) return null;
  const key = authorKey({ id: authorId, handle });
  return (
    list.find(
      (r) => r.status === "muted" && (r.authorId === authorId || r.key === key),
    ) ?? null
  );
}

/** People with strikes below the threshold, and how many strikes in total. */
export function strikeSummary(now: number = Date.now()): {
  people: number;
  strikes: number;
} {
  let people = 0;
  let strikes = 0;
  for (const k of strikeKeys()) {
    const v = readStrikes(k.slice(STRIKE_PREFIX.length), now);
    if (!v) continue;
    people++;
    strikes += v.strikes.length;
  }
  return { people, strikes };
}

export interface ItemStrikeNote {
  /** 1-based strike number of this item. */
  strike: number;
  of: number;
  handle: string;
  /** The author is auto-muted (or suggested) because of this evidence. */
  status: AutoMuteStatus | null;
}

/**
 * Did this post/comment count toward an auto-mute? Powers the chip detail
 * line ("Strike 1 of 2 toward auto-mute"). Null when the feature is off or
 * the item never counted.
 */
export function strikeNoteFor(
  itemId: string,
  author?: { id: string; handle: string },
  now: number = Date.now(),
): ItemStrikeNote | null {
  const policy = getAiLensPolicy().autoMute;
  if (!policy.enabled) return null;
  const fromRecord = (r: AutoMuteRecord): ItemStrikeNote | null => {
    const i = r.evidence.findIndex((s) => s.itemId === itemId);
    return i < 0
      ? null
      : {
          strike: i + 1,
          of: Math.max(policy.strikes, r.evidence.length),
          handle: r.handle,
          status: r.status,
        };
  };
  const fromLedger = (key: string): ItemStrikeNote | null => {
    const v = readStrikes(key, now);
    const i = v ? v.strikes.findIndex((s) => s.itemId === itemId) : -1;
    return v && i >= 0
      ? { strike: i + 1, of: policy.strikes, handle: v.handle, status: null }
      : null;
  };
  if (author) {
    const key = authorKey(author);
    const r = recordFor(key);
    return (r && fromRecord(r)) ?? fromLedger(key);
  }
  for (const r of records()) {
    const n = fromRecord(r);
    if (n) return n;
  }
  for (const k of strikeKeys()) {
    const n = fromLedger(k.slice(STRIKE_PREFIX.length));
    if (n) return n;
  }
  return null;
}

/** "Strike 1 of 2 toward auto-mute" / "…u/x is muted in Janus by AI Lens". */
export function strikeNoteText(n: ItemStrikeNote): string {
  if (n.status === "muted")
    return `Strike ${n.strike} of ${n.of} — ${n.handle} was auto-muted in Janus by AI Lens`;
  if (n.status === "suggested")
    return `Strike ${n.strike} of ${n.of} — AI Lens suggests muting ${n.handle}`;
  return `Strike ${n.strike} of ${n.of} toward auto-mute`;
}

// --- actions ----------------------------------------------------------------------

/** The bridge wrote this record's mute to the settings mute list. */
export function markApplied(key: string): void {
  const list = records();
  const i = list.findIndex((r) => r.key === key);
  if (i < 0 || list[i].applied) return;
  const next = [...list];
  next[i] = { ...next[i], applied: true };
  saveRecords(next);
  emit({ type: "changed" });
}

function addAllow(
  key: string,
  handle: string,
  authorId: string | undefined,
  now: number,
): void {
  const map = new Map(allowMap());
  map.set(key, { key, authorId, handle, at: now });
  saveAllow(map);
}

/**
 * Undo / Unmute: drop the record, clear the person's strikes and allowlist
 * them so AI Lens never auto-mutes them again. The caller removes the mute
 * from settings. Returns the removed record (for an Undo of the Undo).
 */
export function releaseAutoMute(
  key: string,
  now: number = Date.now(),
): AutoMuteRecord | null {
  const list = records();
  const rec = list.find((r) => r.key === key) ?? null;
  if (rec) saveRecords(list.filter((r) => r.key !== key));
  const pending = rec ? null : readStrikes(key, now);
  store.remove(STRIKE_PREFIX + key);
  addAllow(
    key,
    rec?.handle ?? pending?.handle ?? key,
    rec?.authorId ?? pending?.authorId,
    now,
  );
  emit({ type: "changed" });
  return rec;
}

/** Undo a release: the record comes back (already applied) and the allowlist entry goes. */
export function reinstateAutoMute(rec: AutoMuteRecord): void {
  saveRecords([
    ...records().filter((r) => r.key !== rec.key),
    { ...rec, status: "muted", applied: true },
  ]);
  const map = new Map(allowMap());
  map.delete(rec.key);
  saveAllow(map);
  emit({ type: "changed" });
}

/** "Keep muted": the user reviewed the evidence and agrees. */
export function keepAutoMute(key: string): void {
  const list = records();
  const i = list.findIndex((r) => r.key === key);
  if (i < 0) return;
  const next = [...list];
  next[i] = { ...next[i], kept: true };
  saveRecords(next);
  emit({ type: "changed" });
}

/** Accept a suggestion: it becomes a mute (the caller applies it). */
export function acceptSuggestion(key: string): AutoMuteRecord | null {
  const list = records();
  const i = list.findIndex((r) => r.key === key && r.status === "suggested");
  if (i < 0) return null;
  const next = [...list];
  next[i] = { ...next[i], status: "muted", applied: true, kept: true };
  saveRecords(next);
  emit({ type: "changed" });
  return next[i];
}

/** Remove one person from the allowlist (they can be auto-muted again). */
export function removeFromAllowlist(key: string): void {
  const map = new Map(allowMap());
  if (!map.delete(key)) return;
  saveAllow(map);
  emit({ type: "changed" });
}

export function clearAllowlist(): void {
  saveAllow(new Map());
  emit({ type: "changed" });
}

/** Forget every pending strike (records and the allowlist stay). */
export function clearStrikes(): void {
  for (const k of strikeKeys()) store.remove(k);
  emit({ type: "changed" });
}

/**
 * The mute list changed outside the ledger (unmuted from Muted & Filtered,
 * a profile, …): an applied auto-mute whose person is no longer muted was
 * undone by the user — release it (allowlisting them) so the review list and
 * the "by AI Lens" labels never lie. Returns the released records.
 */
export function reconcileAutoMutes(
  stillMuted: (rec: AutoMuteRecord) => boolean,
  now: number = Date.now(),
): AutoMuteRecord[] {
  const released = records().filter(
    (r) => r.status === "muted" && r.applied && !stillMuted(r),
  );
  for (const r of released) releaseAutoMute(r.key, now);
  return released;
}
