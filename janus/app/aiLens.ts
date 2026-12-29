import { createMMKV } from "react-native-mmkv";

import {
  attributeLensItem,
  backfillLifetimeStats,
  lensAttributionPending,
  lifetimeBackfillDue,
  noteLifetimeTooShort,
  noteLifetimeVerdict,
  type BackfillEntry,
} from "./aiLensLifetime";
import { noteJudged } from "./aiLensStats";
import { PANGRAM_CONTEXT, type PangramTokenizer } from "./pangramTokenizer";

/**
 * AI Lens — on-device "was this written by a model?" verdicts, powered by
 * Open Pangram (EditLens roberta-large) running locally. No text ever leaves
 * the device; it works offline, including inside a plane-mode pack.
 *
 * The classifier emits K logits, one per level of AI pervasiveness. We
 * window long text into 512-token chunks, softmax each window, and report
 * the token-weighted mean distribution — plus the single worst window, so a
 * mostly-human post with one pasted-in AI section still surfaces.
 *
 * Verdicts are probabilistic. The UI copy stays non-accusatory ("likely"),
 * and very short texts are refused outright: under ~50 tokens, even a good
 * detector is a coin toss.
 */

export const MIN_TOKENS = 48;
export const MAX_WINDOWS = 8;

/** Fallback class names (Pangram's published 4-level scheme) when the
 * checkpoint's config.json doesn't carry id2label. */
export const DEFAULT_LABELS = [
  "Human-written",
  "Lightly AI-assisted",
  "Moderately AI-assisted",
  "Fully AI-generated",
];

export interface PangramEngine {
  /** Logits per window; each inner array has numLabels entries. */
  classify(windows: number[][]): Promise<number[][]>;
}

export interface AiVerdict {
  /** Index into labels of the argmax class. */
  index: number;
  label: string;
  /** Token-weighted mean probability per class. */
  probs: number[];
  /** Probability of the winning class (0..1). */
  confidence: number;
  /** Index of the most-AI window's argmax — flags partial pastes. */
  peakIndex: number;
  windows: number;
  tokens: number;
  /** True when input exceeded MAX_WINDOWS and was truncated. */
  truncated: boolean;
}

export type AiLensResult =
  | { kind: "verdict"; verdict: AiVerdict }
  | { kind: "too-short"; tokens: number };

export interface DetectDeps {
  tokenizer: PangramTokenizer;
  engine: PangramEngine;
  labels?: string[];
  /** Cache namespace key — the installed model revision. */
  modelSha?: string;
}

export function softmax(logits: number[]): number[] {
  const max = Math.max(...logits);
  const exps = logits.map((l) => Math.exp(l - max));
  const sum = exps.reduce((a, b) => a + b, 0);
  return exps.map((e) => e / sum);
}

export function labelsFor(numLabels: number, labels?: string[]): string[] {
  if (labels && labels.length === numLabels) return labels;
  if (numLabels === DEFAULT_LABELS.length) return DEFAULT_LABELS;
  return Array.from({ length: numLabels }, (_, i) => `Level ${i}`);
}

/* Result cache: posts and comments are near-immutable, the model is fixed
 * per revision, and a 355M forward pass isn't free — never compute twice.
 * Bounded: entries carry their write time (`at`); the cache is capped at
 * {@link VERDICT_CACHE_CAP} (oldest-written evicted first) and anything older
 * than {@link VERDICT_MAX_AGE_MS} goes, and a launch-time sweep purges the
 * entries of model revisions that are no longer installed. */
const cache = createMMKV({ id: "janus.aiLens.v1" });

/** Most verdicts kept on disk (~250 B each → a few MB). */
export const VERDICT_CACHE_CAP = 20_000;
/** Verdicts older than this are dropped by the sweep. */
export const VERDICT_MAX_AGE_MS = 60 * 24 * 60 * 60 * 1000;
/** Meta keys (not verdicts) start with this — no textKey can. */
const META = "~";
const LAST_SWEEP_KEY = `${META}lastSweep`;
/** Writes between in-session cap checks. */
const CAP_CHECK_EVERY = 500;
let writesSinceCapCheck = 0;

/**
 * Parsed verdicts by key, so repeated reads hand back the SAME object — a
 * feed re-reading its visible posts' verdicts on every queue tick then keeps
 * each row's memo intact instead of re-rendering every judged card. Bounded
 * (insertion-ordered Map, oldest dropped).
 */
const parsed = new Map<string, AiVerdict>();
const PARSED_CAP = 2_000;
function remember(key: string, v: AiVerdict): void {
  parsed.delete(key);
  parsed.set(key, v);
  if (parsed.size > PARSED_CAP) {
    const oldest = parsed.keys().next().value;
    if (oldest !== undefined) parsed.delete(oldest);
  }
}

/**
 * Texts the detector can't (or didn't manage to) judge this session — too
 * short, or the engine failed on them — so the feed stops showing
 * "judging…" for them. In memory only: a failure may be transient (it gets
 * another chance next launch), and too-short is cheap to re-derive.
 */
const unjudgeable = new Map<string, "too-short" | "failed">();
const UNJUDGEABLE_CAP = 5_000;

export function noteUnjudgeable(
  text: string,
  modelSha: string | undefined,
  why: "too-short" | "failed",
): void {
  const key = textKey(text, modelSha);
  unjudgeable.delete(key);
  unjudgeable.set(key, why);
  if (unjudgeable.size > UNJUDGEABLE_CAP) {
    const oldest = unjudgeable.keys().next().value;
    if (oldest !== undefined) unjudgeable.delete(oldest);
  }
}

/** Why this text won't get a verdict this session (null = it still may). */
export function unjudgeableReason(
  text: string,
  modelSha?: string,
): "too-short" | "failed" | null {
  return unjudgeable.get(textKey(text, modelSha)) ?? null;
}

/**
 * Scratch texts (the settings speed test): judged for timing only — never
 * cached, never counted in "judged today" or the running mean speed.
 */
const scratch = new Set<string>();
export function markScratchText(text: string): void {
  scratch.add(judgedText(text));
}

/** Test seam: forget the in-memory memo, unjudgeable marks and scratch set. */
export function __resetAiLensMemory(): void {
  parsed.clear();
  unjudgeable.clear();
  scratch.clear();
  writesSinceCapCheck = 0;
}

const IMAGE_MD = /!\[[^\]]*\]\([^)]*\)/g;

/**
 * What the detector judges of a post or comment: its words, without its
 * pictures. A signed image URL is some 90 tokens on its own, so a reply that
 * is only a photo would be long enough to get a verdict on that URL. Keys,
 * length checks and the check itself all go through here, so they agree on
 * what the text is. Without a picture it's the trimmed text.
 */
export function judgedText(text: string): string {
  return (text.includes("![") ? text.replace(IMAGE_MD, "") : text).trim();
}

export function textKey(text: string, modelSha = ""): string {
  // Normalize before hashing so EVERY cache path keys identically. The
  // prefetcher trims comment bodies but the thread view reads them raw; with
  // trailing whitespace (common in Reddit/Lemmy markdown) the two produced
  // different keys and a prefetched verdict was never found — comments
  // silently lost their chip. Trim once here and no caller can diverge.
  const norm = judgedText(text);
  // FNV-1a x2 with different seeds — cheap, stable, collision-safe enough
  // for a verdict cache (a collision shows a wrong cached verdict, not harm).
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < norm.length; i++) {
    const c = norm.charCodeAt(i);
    h1 = ((h1 ^ c) * 0x01000193) >>> 0;
    h2 = ((h2 ^ ((c << 1) | 1)) * 0x01000193) >>> 0;
  }
  return `${modelSha.slice(0, 8)}:${h1.toString(36)}${h2.toString(36)}:${norm.length}`;
}

/** The revision prefix of a verdict key (what textKey put before the ":"). */
const revisionOf = (key: string) => key.slice(0, key.indexOf(":"));

export function cachedVerdict(
  text: string,
  modelSha?: string,
): AiVerdict | null {
  try {
    const key = textKey(text, modelSha);
    const mem = parsed.get(key);
    if (mem) return mem;
    const raw = cache.getString(key);
    if (!raw) return null;
    const v = JSON.parse(raw) as AiVerdict & { at?: number };
    delete v.at;
    remember(key, v);
    return v;
  } catch {
    return null;
  }
}

function storeVerdict(
  text: string,
  modelSha: string | undefined,
  v: AiVerdict,
  now = Date.now(),
) {
  try {
    const key = textKey(text, modelSha);
    cache.set(key, JSON.stringify({ ...v, at: now }));
    remember(key, v);
    if (++writesSinceCapCheck >= CAP_CHECK_EVERY) {
      writesSinceCapCheck = 0;
      evictOverCap(cache.getAllKeys(), now);
    }
  } catch {
    /* best-effort */
  }
}

/**
 * Write time of a stored verdict. An entry written before verdicts carried
 * one (or seeded without it, like demo mode's) is stamped `now` here, so it
 * ages from the first sweep instead of being dropped as ancient. Unreadable
 * → 0 (evicted first).
 */
function writtenAt(key: string, now: number): number {
  try {
    const raw = cache.getString(key);
    if (!raw) return 0;
    const v = JSON.parse(raw) as { at?: unknown };
    if (typeof v.at === "number") return v.at;
    cache.set(key, JSON.stringify({ ...v, at: now }));
    return now;
  } catch {
    return 0;
  }
}

/** Drop expired verdicts, then the oldest until the cache is back under
 * 80% of the cap (so the next sweep isn't one write away). */
function evictOverCap(keys: string[], now: number, ageSweep = false): number {
  const verdictKeys = keys.filter((k) => !k.startsWith(META));
  if (!ageSweep && verdictKeys.length <= VERDICT_CACHE_CAP) return 0;
  const aged = verdictKeys.map((k) => ({ k, at: writtenAt(k, now) }));
  let removed = 0;
  const live: typeof aged = [];
  for (const e of aged) {
    if (now - e.at > VERDICT_MAX_AGE_MS) {
      cache.remove(e.k);
      parsed.delete(e.k);
      removed++;
    } else live.push(e);
  }
  if (live.length > VERDICT_CACHE_CAP) {
    live.sort((a, b) => a.at - b.at);
    const target = Math.floor(VERDICT_CACHE_CAP * 0.8);
    for (const e of live.slice(0, live.length - target)) {
      cache.remove(e.k);
      parsed.delete(e.k);
      removed++;
    }
  }
  return removed;
}

/**
 * Launch-time sweep: purge verdicts of model revisions that aren't the
 * installed one (`modelSha` — none installed → every verdict goes, nothing
 * can read them), and — at most daily — expired / over-cap entries.
 * Returns how many entries were removed.
 */
export function sweepVerdictCache(
  modelSha: string | undefined,
  now = Date.now(),
): number {
  try {
    const keep = (modelSha ?? "").slice(0, 8);
    let removed = 0;
    const keys: string[] = [];
    for (const k of cache.getAllKeys()) {
      if (k.startsWith(META)) continue;
      if (!modelSha || revisionOf(k) !== keep) {
        cache.remove(k);
        parsed.delete(k);
        removed++;
      } else keys.push(k);
    }
    // Nothing cached → nothing to age, and no meta key written either (an
    // empty store must stay empty: priorUse reads any key as prior use).
    if (!keys.length) return removed;
    const last = Number(cache.getString(LAST_SWEEP_KEY) ?? 0) || 0;
    const daily = now - last >= 24 * 60 * 60 * 1000;
    removed += evictOverCap(keys, now, daily);
    if (daily) cache.set(LAST_SWEEP_KEY, String(now));
    return removed;
  } catch {
    return 0;
  }
}

export async function detectAi(
  text: string,
  deps: DetectDeps,
): Promise<AiLensResult> {
  const { tokenizer, engine, modelSha } = deps;
  // Match the cache key's normalization (see textKey) so the windows we
  // tokenize correspond exactly to what we store the verdict under.
  text = judgedText(text);
  // The speed test's salted texts: timed, never cached or counted.
  const isScratch = scratch.delete(text);
  if (!isScratch) {
    const hit = cachedVerdict(text, modelSha);
    if (hit) return { kind: "verdict", verdict: hit };
  }

  const allWindows = tokenizer.encodeWindows(text, PANGRAM_CONTEXT);
  const tokens = allWindows.reduce((n, w) => n + w.length - 2, 0);
  if (tokens < MIN_TOKENS) {
    if (!isScratch) {
      noteUnjudgeable(text, modelSha, "too-short");
      noteLifetimeTooShort(textKey(text));
    }
    return { kind: "too-short", tokens };
  }

  const truncated = allWindows.length > MAX_WINDOWS;
  const windows = truncated ? allWindows.slice(0, MAX_WINDOWS) : allWindows;

  const started = Date.now();
  const logits = await engine.classify(windows);
  if (logits.length !== windows.length || logits.some((l) => !l.length))
    throw new Error("AI Lens engine returned malformed logits");
  if (!isScratch) noteJudged(Date.now() - started, windows.length);

  const numLabels = logits[0].length;
  const labels = labelsFor(numLabels, deps.labels);
  const mean = new Array<number>(numLabels).fill(0);
  let weightTotal = 0;
  let peakIndex = 0;
  let peakScore = -1;
  logits.forEach((l, i) => {
    const probs = softmax(l);
    const weight = windows[i].length - 2;
    weightTotal += weight;
    probs.forEach((p, k) => (mean[k] += p * weight));
    // "most AI" = highest expected pervasiveness level in this window.
    const pervasiveness = probs.reduce((s, p, k) => s + p * k, 0);
    const argmax = probs.indexOf(Math.max(...probs));
    if (pervasiveness > peakScore) {
      peakScore = pervasiveness;
      peakIndex = argmax;
    }
  });
  const probs = mean.map((m) => m / weightTotal);
  const index = probs.indexOf(Math.max(...probs));

  const verdict: AiVerdict = {
    index,
    label: labels[index],
    probs,
    confidence: probs[index],
    peakIndex,
    windows: windows.length,
    tokens,
    truncated,
  };
  if (!isScratch) {
    storeVerdict(text, modelSha, verdict);
    // All-time stats: keyed by the model-independent hash, so a re-judge
    // after a model upgrade or cache eviction doesn't count twice.
    noteLifetimeVerdict(textKey(text), verdict);
  }
  return { kind: "verdict", verdict };
}

/**
 * The UI saw `text` on this post/comment: lets a verdict judged this session
 * be counted by kind (post/comment), source and community in the all-time
 * stats. Free when nothing is waiting (the usual case — no hashing).
 */
export function noteVerdictItem(
  text: string | null | undefined,
  item: { id: string; community?: { id: string; handle: string } | null },
): void {
  if (!text || !lensAttributionPending()) return;
  attributeLensItem(textKey(text), item);
}

/**
 * One-time seed of the all-time stats from the verdict cache (every model
 * revision's entries; the same text under two revisions counts once).
 * A no-op after the first run.
 */
export function backfillLifetimeFromCache(now = Date.now()): number {
  if (!lifetimeBackfillDue()) return 0;
  return backfillLifetimeStats(function* (): Generator<BackfillEntry> {
    for (const key of cache.getAllKeys()) {
      if (key.startsWith(META)) continue;
      try {
        const raw = cache.getString(key);
        if (!raw) continue;
        const v = JSON.parse(raw) as Partial<AiVerdict> & { at?: unknown };
        if (typeof v.index !== "number") continue;
        yield {
          // Strip the revision prefix: the same id textKey(text) gives.
          id: key.slice(key.indexOf(":")),
          index: v.index,
          confidence: typeof v.confidence === "number" ? v.confidence : 0,
          at: typeof v.at === "number" ? v.at : undefined,
        };
      } catch {
        /* skip an unreadable entry */
      }
    }
  }, now);
}

/** One-line, non-accusatory summary for badges and alerts. */
export function verdictSummary(v: AiVerdict): string {
  const pct = Math.round(v.confidence * 100);
  const base = `Likely ${v.label.toLowerCase()} (${pct}%)`;
  return v.peakIndex > v.index
    ? `${base} — one section reads more AI than the rest`
    : base;
}
