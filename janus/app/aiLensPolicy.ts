import { createMMKV } from "react-native-mmkv";

import type { AiVerdict } from "./aiLens";

/**
 * AI Lens display policy — what happens to content once it's been judged.
 * The detector only ever *labels*; what the label does is the user's call,
 * set per verdict level (a policy ladder, not a hide switch):
 *
 *   none      nothing shown
 *   label     a quiet chip next to the comment's badges (default)
 *   dim       chip + the body renders faded
 *   collapse  the body folds into a one-line stub with the reason — tap to show
 *   hide      a minimal hairline stub — still one tap to reveal, never silent
 *
 * Confidence floor: an uncertain verdict (argmax below CONFIDENCE_FLOOR)
 * never escalates past "label" — auto-folding a human's comment on a coin
 * toss is the failure mode this whole design exists to avoid.
 */

export type AiTreatment = "none" | "label" | "dim" | "collapse" | "hide";

export const AI_TREATMENTS: AiTreatment[] = [
  "none",
  "label",
  "dim",
  "collapse",
  "hide",
];

/** Verdict levels above human that carry a policy (indexes into probs). */
export type AiLevelKey = "light" | "moderate" | "full";

/**
 * Automatic judging: off (manual + scans only), posts (judge the post body
 * when a thread opens), threads (posts + an automatic comment scan), or
 * ahead ("Everywhere": all of that, plus feed-time prefetching — post bodies
 * as pages load and the comments of the threads you're likely to open are
 * judged BEFORE you open them, so verdicts come from cache). Everything
 * lands in the verdict cache, so re-visits cost nothing.
 *
 * How much an automatic pass covers depends on the engine, not the mode: on
 * the Neural Engine (~60 ms/check) every comment of an opened thread is
 * judged; on the CPU fallbacks the per-visit caps below still apply. See
 * {@link scanLimitFor}.
 */
export type AiAutoMode = "off" | "posts" | "threads" | "ahead";

export const AI_AUTO_MODES: AiAutoMode[] = ["off", "posts", "threads", "ahead"];

/** Comments judged per manual scan-pill tap (CPU engines only). */
export const SCAN_CAP_OPTIONS = [15, 30, 60];
/** Comments judged per automatic scan on thread open (CPU engines only). */
export const AUTO_CAP_OPTIONS = [6, 12, 24];

/**
 * How many comments one thread pass may judge. The caps exist for the CPU
 * engines (0.5–5 s per check); on the fast path (Neural Engine, ~60 ms) a
 * thread pass covers everything — 100 comments is ~6 s of background work,
 * guarded by the queue's Low Power / thermal / background holds.
 */
export function scanLimitFor(
  policy: Pick<AiLensPolicy, "scanCap" | "autoCap">,
  fast: boolean,
  quiet: boolean,
): number {
  if (fast) return Number.POSITIVE_INFINITY;
  return quiet ? policy.autoCap : policy.scanCap;
}

export interface AiLensPolicy {
  light: AiTreatment;
  moderate: AiTreatment;
  full: AiTreatment;
  auto: AiAutoMode;
  scanCap: number;
  autoCap: number;
  /** Feed cards show a "judging…" chip while their check is queued. */
  showActivity: boolean;
  /** Judged-human content gets a quiet green chip (vs unmarked = unjudged). */
  showHuman: boolean;
  /** Opt-in auto-mute of repeat AI posters (Janus-only; see below). */
  autoMute: AiAutoMutePolicy;
}

/**
 * Auto-mute — the one deliberate exception to "the detector only labels".
 * Opt-in (default OFF), user-requested, local and reversible: after
 * `strikes` separate texts from the same person are judged the TOP AI level
 * ("Fully AI-generated") with at least `minConfidence`, each at least
 * `minTokens` long, Janus adds them to the ordinary local mute list (never a
 * Reddit/Lemmy block). The ledger, eligibility rules and rate limit live in
 * {@link ./aiLensAutoMute}.
 *
 * Thresholds, and why:
 *  - top class only: "lightly"/"moderately AI-assisted" describe edited human
 *    writing (grammar fixes, translation help) — never grounds for muting.
 *  - minConfidence 0.9: the display floor ({@link CONFIDENCE_FLOOR}, 0.6) only
 *    decides whether a verdict may fold a comment that stays one tap away;
 *    an automatic action needs the model to put ≥90% of its token-weighted
 *    probability on "fully AI" across the whole text — the band where a
 *    calibrated classifier is least often wrong, and where a human writer
 *    rarely lands by accident. Two such strikes compound that.
 *  - minTokens 120 (≈90 words, a solid paragraph): the detector refuses text
 *    under 48 tokens, but reliability keeps climbing well past that; a strike
 *    must never ride on a one-liner whose verdict is close to a coin toss.
 *  - strikes 2: one verdict can be wrong; two independent texts from the same
 *    person both reading fully AI at ≥90% is a pattern.
 * Stored values are clamped so a corrupt or hand-edited blob can never make
 * the rule LOOSER than these floors.
 */
export interface AiAutoMutePolicy {
  enabled: boolean;
  strikes: number;
  minConfidence: number;
  minTokens: number;
}

export const DEFAULT_AUTO_MUTE: AiAutoMutePolicy = {
  enabled: false,
  strikes: 2,
  minConfidence: 0.9,
  minTokens: 120,
};

/** Coerce a stored auto-mute block: unknown → defaults, never looser than the floors. */
export function coerceAutoMute(raw: unknown): AiAutoMutePolicy {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<
    string,
    unknown
  >;
  const num = (v: unknown) =>
    typeof v === "number" && Number.isFinite(v) ? v : null;
  const strikes = num(o.strikes);
  const conf = num(o.minConfidence);
  const tokens = num(o.minTokens);
  return {
    enabled: o.enabled === true,
    strikes:
      strikes !== null && strikes >= DEFAULT_AUTO_MUTE.strikes && strikes <= 5
        ? Math.round(strikes)
        : DEFAULT_AUTO_MUTE.strikes,
    minConfidence:
      conf !== null && conf >= DEFAULT_AUTO_MUTE.minConfidence && conf <= 1
        ? conf
        : DEFAULT_AUTO_MUTE.minConfidence,
    minTokens:
      tokens !== null && tokens >= DEFAULT_AUTO_MUTE.minTokens && tokens <= 4096
        ? Math.round(tokens)
        : DEFAULT_AUTO_MUTE.minTokens,
  };
}

export const DEFAULT_AI_POLICY: AiLensPolicy = {
  light: "label",
  moderate: "label",
  full: "label",
  // Checking everything IS the product ("see it's AI before you tap") —
  // and costs ~63ms/check on the ANE. CPU fallbacks stay safe through
  // pacing/caps, not through a timid default.
  auto: "ahead",
  scanCap: 30,
  autoCap: 12,
  showActivity: true,
  // On by default: a detector you rely on must mark what it judged human (and
  // too-short), so a clean comment reliably means "not judged yet" rather than
  // an ambiguous "human, or never checked". Opt out in Settings if you only
  // ever want the AI flags.
  showHuman: true,
  autoMute: { ...DEFAULT_AUTO_MUTE },
};

export const CONFIDENCE_FLOOR = 0.6;

const store = createMMKV({ id: "janus.aiLensPolicy.v1" });
const KEY = "policy";
/** One-shot migration flags (see chooseAiLensPolicy). */
const ANE_AUTO_FLAG = "aneAutoApplied2";
const HUMAN_FLAG = "humanFlagDefaultedOn";

/** Whatever was stored (or is in a backup), with every field made safe. */
export function coerceAiLensPolicy(raw: unknown): AiLensPolicy {
  const parsed = (
    raw && typeof raw === "object" ? raw : {}
  ) as Partial<AiLensPolicy>;
  const valid = (t: unknown): t is AiTreatment =>
    AI_TREATMENTS.includes(t as AiTreatment);
  return {
    light: valid(parsed.light) ? parsed.light : DEFAULT_AI_POLICY.light,
    moderate: valid(parsed.moderate)
      ? parsed.moderate
      : DEFAULT_AI_POLICY.moderate,
    full: valid(parsed.full) ? parsed.full : DEFAULT_AI_POLICY.full,
    auto: AI_AUTO_MODES.includes(parsed.auto as AiAutoMode)
      ? (parsed.auto as AiAutoMode)
      : DEFAULT_AI_POLICY.auto,
    scanCap: SCAN_CAP_OPTIONS.includes(parsed.scanCap as number)
      ? (parsed.scanCap as number)
      : DEFAULT_AI_POLICY.scanCap,
    autoCap: AUTO_CAP_OPTIONS.includes(parsed.autoCap as number)
      ? (parsed.autoCap as number)
      : DEFAULT_AI_POLICY.autoCap,
    showActivity:
      typeof parsed.showActivity === "boolean"
        ? parsed.showActivity
        : DEFAULT_AI_POLICY.showActivity,
    showHuman:
      typeof parsed.showHuman === "boolean"
        ? parsed.showHuman
        : DEFAULT_AI_POLICY.showHuman,
    // Policies saved before auto-mute existed have no block → OFF.
    autoMute: coerceAutoMute(parsed.autoMute),
  };
}

export function getAiLensPolicy(): AiLensPolicy {
  try {
    const raw = store.getString(KEY);
    if (!raw)
      return { ...DEFAULT_AI_POLICY, autoMute: { ...DEFAULT_AUTO_MUTE } };
    return coerceAiLensPolicy(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_AI_POLICY, autoMute: { ...DEFAULT_AUTO_MUTE } };
  }
}

export function setAiLensPolicy(patch: Partial<AiLensPolicy>): AiLensPolicy {
  const next = { ...getAiLensPolicy(), ...patch };
  try {
    store.set(KEY, JSON.stringify(next));
  } catch {
    /* best-effort */
  }
  return next;
}

/**
 * An explicit choice made in Settings. Same write as {@link setAiLensPolicy},
 * but it also consumes the one-shot migrations that touch the chosen keys,
 * so a deliberate choice can never be overridden later — e.g. picking "Off"
 * for automatic checks before the Neural Engine first loads must not be
 * bumped to "Everywhere" by {@link maybeDefaultAutoForAne}.
 */
export function chooseAiLensPolicy(patch: Partial<AiLensPolicy>): AiLensPolicy {
  try {
    if (patch.auto !== undefined) store.set(ANE_AUTO_FLAG, "1");
    if (patch.showHuman !== undefined) store.set(HUMAN_FLAG, "1");
  } catch {
    /* best-effort */
  }
  return setAiLensPolicy(patch);
}

/**
 * Turn auto-mute on or off (Settings, after the confirmation sheet). Only
 * `enabled` is user-facing; the thresholds stay at their coerced values.
 */
export function setAutoMuteEnabled(enabled: boolean): AiLensPolicy {
  const current = getAiLensPolicy();
  return setAiLensPolicy({ autoMute: { ...current.autoMute, enabled } });
}

/**
 * One-time migration: "Flag humans too" shipped opt-OUT-shaped (default off),
 * so judged-human and too-short comments were invisible — a "clean" comment was
 * ambiguous between "human" and "never checked". Flip existing installs on once
 * to match the new default; a deliberate opt-out from Settings sticks (it sets
 * the migration flag too, so this never overrides it).
 */
export function migrateAiLensPolicy(): void {
  try {
    if (store.getString(HUMAN_FLAG) === "1") return;
    store.set(HUMAN_FLAG, "1");
    const raw = store.getString(KEY);
    // No persisted policy → the new default (true) already applies. A persisted
    // one predates the new default, so flip it on.
    if (raw) setAiLensPolicy({ showHuman: true });
  } catch {
    /* best-effort */
  }
}

export function levelKeyFor(index: number): AiLevelKey | null {
  return index === 1
    ? "light"
    : index === 2
      ? "moderate"
      : index >= 3
        ? "full"
        : null;
}

/**
 * The effective treatment for a verdict under a policy. Human verdicts get
 * nothing; low-confidence verdicts are capped at "label".
 */
export function treatmentFor(
  verdict: Pick<AiVerdict, "index" | "confidence">,
  policy: Pick<AiLensPolicy, AiLevelKey>,
): AiTreatment {
  const key = levelKeyFor(verdict.index);
  if (!key) return "none";
  const chosen = policy[key];
  if (chosen === "none" || chosen === "label") return chosen;
  return verdict.confidence >= CONFIDENCE_FLOOR ? chosen : "label";
}

/**
 * One-shot upgrade to the real default: the first time the Neural Engine
 * proves itself on this device, auto mode bumps to "ahead" (Everywhere —
 * which on the ANE means every post and comment you could see) — including
 * installs that picked a lower tier back when checks cost seconds — but
 * never from "Off" (see below). Strictly
 * once, and never over an explicit choice: any choice made AFTER the bump,
 * or made in Settings BEFORE it ({@link chooseAiLensPolicy} consumes the
 * flag), sticks forever.
 */
export function maybeDefaultAutoForAne(): AiLensPolicy {
  const current = getAiLensPolicy();
  try {
    if (store.getString(ANE_AUTO_FLAG) === "1") return current;
    store.set(ANE_AUTO_FLAG, "1");
  } catch {
    return current;
  }
  // "Off" is never bumped. Builds before chooseAiLensPolicy wrote an
  // explicit Off without consuming this flag, so a stored Off can't be told
  // apart from a deliberate one — and turning checks back ON behind the
  // user's back is the one direction that can't be assumed.
  if (current.auto === "ahead" || current.auto === "off") return current;
  return setAiLensPolicy({ auto: "ahead" });
}

/** Chip text per level — short, lowercase-calm, non-accusatory. Humans are
 * unmarked unless the user opts into the green "human" chip. */
export function chipLabelFor(index: number, showHuman = false): string | null {
  if (index === 0) return showHuman ? "human" : null;
  return index === 1
    ? "lightly AI"
    : index === 2
      ? "AI-assisted"
      : index >= 3
        ? "AI-written"
        : null;
}

/**
 * Chip/stub accent per level (calm green → amber → red-orange ramp). These raw
 * hues are only 2.4–3.6:1 on a light background: use them for fills/borders,
 * and run them through `readableText(chipColorFor(i), t.colors)` (ui/theme)
 * before using one as TEXT or a glyph colour.
 */
export function chipColorFor(index: number): string {
  if (index === 0) return "#5bb98c";
  return index >= 3 ? "#e05d44" : index === 2 ? "#d99a2b" : "#8a8a93";
}
