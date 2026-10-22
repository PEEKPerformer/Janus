import { createMMKV } from "react-native-mmkv";
import type { CommunityAddress } from "./feedGroups";

/**
 * First-run state: whether this install still needs onboarding, where a
 * half-finished flow resumes, and what the user chose. MMKV (synchronous, so
 * the navigator can pick its initial route before the first frame) and wiped
 * on uninstall, so a reinstall counts as new unless the Keychain says
 * otherwise (see {@link decideInitialStatus}).
 *
 * Lifecycle, once per cold launch ({@link initFirstRun}):
 *  - empty store → status from the evidence: "legacy" (an existing install —
 *    never shown onboarding), "pending" (fresh), or "done" in demo mode;
 *  - "inProgress" → resume at the saved step, counting the interruption; the
 *    third interrupted launch forces "skipped" so a step that crashes can't
 *    make the app unusable (the feed then offers "Finish setting up");
 *  - "done" / "skipped" / "legacy" → bump `launchesSinceDone`, which gates
 *    the feed's later promos (long-press tip, AI Lens hero).
 */

export type FirstRunStatus =
  | "pending"
  | "inProgress"
  | "done"
  | "skipped"
  | "legacy";

export type OnboardingStepId =
  | "welcome"
  | "sources"
  | "reddit"
  | "lemmyHome"
  | "picks"
  | "offline"
  | "aiLens"
  | "privacy";

export type SourcesChoice = "both" | "reddit" | "lemmy";
export type AiLensChoice = "setup" | "later" | "no";

export interface FirstRunChoices {
  sources: SourcesChoice;
  homeInstance?: string;
  /** Guest picks (the starter feed); signed-in picks become real follows. */
  picks: CommunityAddress[];
  aiLens?: AiLensChoice;
  /** Keep a Plane Mode pack on the phone (PackPrefs.keepPack). */
  offlinePack?: boolean;
  analytics?: boolean;
}

export interface FirstRunState {
  v: 1;
  status: FirstRunStatus;
  /** Resume point while "inProgress". */
  step?: OnboardingStepId;
  /** Cold launches that found "inProgress". */
  interruptedLaunches: number;
  /** Bumped once per cold launch after done/skipped/legacy. */
  launchesSinceDone: number;
  completedAt?: number;
  /** When the flow was first advanced (for the completion event's duration). */
  startedAt?: number;
  /** "skipped" was forced by the crash-safety fallback, not chosen. */
  forcedSkip?: boolean;
  /** Re-entered from Settings → "Show welcome again" (not a fresh install). */
  reentry?: boolean;
  /**
   * The app went to the background mid-flow (e.g. the user left for Safari
   * to create a Lemmy account). If iOS then evicts it, the next cold launch
   * is not a crash and must not count toward the forced skip.
   */
  suspended?: boolean;
  choices: FirstRunChoices;
}

/** Evidence that this install existed before onboarding did. */
export interface FirstRunEvidence {
  /** MMKV settings marker or blob exists (settingsStore.hasPriorSettings). */
  priorSettings: boolean;
  /** The legacy Keychain settings key `janus.settings.v1` exists. */
  legacyKeychainSettings: boolean;
  /** Stored accounts (a reinstall that kept its Keychain accounts). */
  storedAccounts: number;
  /**
   * Traces an earlier build left just from being used (cached threads, hints,
   * a pack, AI Lens state, Keychain history/seen posts — see priorUse.ts). A
   * 0.5.x guest who never changed a setting has only these.
   */
  priorUse?: boolean;
}

/** On the Nth interrupted launch the flow is force-skipped. */
export const MAX_INTERRUPTED_LAUNCHES = 3;

export const DEFAULT_CHOICES: FirstRunChoices = {
  sources: "both",
  picks: [],
};

const store = createMMKV({ id: "janus.firstRun.v1" });
const KEY = "state";

const STEP_IDS: readonly OnboardingStepId[] = [
  "welcome",
  "sources",
  "reddit",
  "lemmyHome",
  "picks",
  "offline",
  "aiLens",
  "privacy",
];
const STATUSES: readonly FirstRunStatus[] = [
  "pending",
  "inProgress",
  "done",
  "skipped",
  "legacy",
];

function freshState(status: FirstRunStatus): FirstRunState {
  return {
    v: 1,
    status,
    interruptedLaunches: 0,
    launchesSinceDone: 0,
    choices: { ...DEFAULT_CHOICES, picks: [] },
  };
}

const count = (v: unknown) =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;

function isAddress(v: unknown): v is CommunityAddress {
  const a = v as Record<string, unknown> | null;
  return (
    !!a &&
    (a.source === "reddit" || a.source === "lemmy") &&
    typeof a.name === "string" &&
    (a.instance === undefined || typeof a.instance === "string")
  );
}

/** Coerce a stored blob; null when it isn't a v1 state at all. */
function coerce(raw: unknown): FirstRunState | null {
  const o = raw as Record<string, unknown> | null;
  if (!o || typeof o !== "object" || o.v !== 1) return null;
  if (!STATUSES.includes(o.status as FirstRunStatus)) return null;
  const c = (o.choices ?? {}) as Record<string, unknown>;
  const choices: FirstRunChoices = {
    sources: (["both", "reddit", "lemmy"] as const).includes(
      c.sources as SourcesChoice,
    )
      ? (c.sources as SourcesChoice)
      : "both",
    homeInstance:
      typeof c.homeInstance === "string" ? c.homeInstance : undefined,
    picks: Array.isArray(c.picks) ? c.picks.filter(isAddress) : [],
    aiLens: (["setup", "later", "no"] as const).includes(
      c.aiLens as AiLensChoice,
    )
      ? (c.aiLens as AiLensChoice)
      : undefined,
    offlinePack: typeof c.offlinePack === "boolean" ? c.offlinePack : undefined,
    analytics: typeof c.analytics === "boolean" ? c.analytics : undefined,
  };
  return {
    v: 1,
    status: o.status as FirstRunStatus,
    step: STEP_IDS.includes(o.step as OnboardingStepId)
      ? (o.step as OnboardingStepId)
      : undefined,
    interruptedLaunches: count(o.interruptedLaunches),
    launchesSinceDone: count(o.launchesSinceDone),
    completedAt: typeof o.completedAt === "number" ? o.completedAt : undefined,
    startedAt: typeof o.startedAt === "number" ? o.startedAt : undefined,
    forcedSkip: o.forcedSkip === true ? true : undefined,
    reentry: o.reentry === true ? true : undefined,
    suspended: o.suspended === true ? true : undefined,
    choices,
  };
}

function read(): FirstRunState | null {
  try {
    const raw = store.getString(KEY);
    return raw ? coerce(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

const listeners = new Set<() => void>();
let cache: FirstRunState | null = null;

function write(next: FirstRunState): FirstRunState {
  cache = next;
  try {
    store.set(KEY, JSON.stringify(next));
  } catch {
    /* best-effort: the in-memory copy stays authoritative this session */
  }
  for (const l of [...listeners]) l();
  return next;
}

/**
 * True until this install has a first-run state — i.e. evidence must be
 * gathered (before any migration writes its marker) and passed to
 * {@link initFirstRun}.
 */
export function needsFirstRunEvidence(): boolean {
  return read() === null;
}

/**
 * Pure: the status a brand-new first-run store starts in. Any sign of a
 * previous install means "legacy" — existing users never see onboarding.
 */
export function decideInitialStatus(
  evidence: FirstRunEvidence | null,
  opts: { demo?: boolean } = {},
): FirstRunStatus {
  if (opts.demo) return "done";
  if (!evidence) return "pending";
  if (
    evidence.priorSettings ||
    evidence.legacyKeychainSettings ||
    evidence.storedAccounts > 0 ||
    evidence.priorUse
  )
    return "legacy";
  return "pending";
}

/**
 * Collect {@link FirstRunEvidence}. Every probe is injected so the shell can
 * wire the real stores (settingsStore / accountStore) and tests can fake
 * them; a probe that throws counts as "no evidence" from that source.
 */
export async function gatherFirstRunEvidence(probes: {
  priorSettings: () => boolean;
  legacyKeychainSettings: () => Promise<boolean>;
  storedAccounts: () => Promise<unknown[]>;
  priorUse?: () => boolean | Promise<boolean>;
}): Promise<FirstRunEvidence> {
  const safe = async <T>(fn: () => T | Promise<T>, fb: T): Promise<T> => {
    try {
      return await fn();
    } catch {
      return fb;
    }
  };
  const [priorSettings, legacyKeychainSettings, accounts, priorUse] =
    await Promise.all([
      safe(probes.priorSettings, false),
      safe(probes.legacyKeychainSettings, false),
      safe(probes.storedAccounts, [] as unknown[]),
      safe(probes.priorUse ?? (() => false), false),
    ]);
  return {
    priorSettings,
    legacyKeychainSettings,
    storedAccounts: accounts.length,
    priorUse: priorUse === true,
  };
}

let launchCounted = false;

/**
 * Run once per cold launch, BEFORE SettingsProvider mounts and before
 * AccountManager.init() (both write markers the evidence reads). `evidence`
 * is only consulted when the store is empty. Idempotent within a process.
 */
export function initFirstRun(
  evidence: FirstRunEvidence | null,
  opts: { demo?: boolean } = {},
): FirstRunState {
  const existing = read();
  if (launchCounted && existing) {
    cache = existing;
    return existing;
  }
  launchCounted = true;
  if (!existing) {
    const status = decideInitialStatus(evidence, opts);
    const next = freshState(status);
    if (status === "done") next.completedAt = Date.now();
    return write(next);
  }
  if (opts.demo && existing.status !== "done")
    return write({ ...existing, status: "done", step: undefined });
  if (existing.status === "inProgress") {
    // Evicted while backgrounded (not a crash in the foreground): resume
    // without counting it.
    if (existing.suspended) return write({ ...existing, suspended: undefined });
    const interruptedLaunches = existing.interruptedLaunches + 1;
    if (interruptedLaunches >= MAX_INTERRUPTED_LAUNCHES)
      return write({
        ...existing,
        status: "skipped",
        forcedSkip: true,
        interruptedLaunches,
        completedAt: Date.now(),
        step: undefined,
      });
    return write({ ...existing, interruptedLaunches });
  }
  if (existing.status === "pending") {
    cache = existing;
    return existing;
  }
  return write({
    ...existing,
    launchesSinceDone: existing.launchesSinceDone + 1,
  });
}

/** The current state (an empty store reads as a fresh "pending"). */
export function getFirstRun(): FirstRunState {
  if (cache) return cache;
  cache = read() ?? freshState("pending");
  return cache;
}

/**
 * Shallow-merge a patch (choices merged one level deep). Advancing a pending
 * flow marks it "inProgress" and stamps `startedAt`.
 */
export function updateFirstRun(
  patch: Partial<Omit<FirstRunState, "choices" | "v">> & {
    choices?: Partial<FirstRunChoices>;
  },
): FirstRunState {
  const cur = getFirstRun();
  const { choices, ...rest } = patch;
  const next: FirstRunState = {
    ...cur,
    ...rest,
    v: 1,
    choices: { ...cur.choices, ...choices },
  };
  if (
    next.status === "pending" &&
    rest.step !== undefined &&
    rest.step !== "welcome"
  )
    next.status = "inProgress";
  if (next.status === "inProgress" && !next.startedAt)
    next.startedAt = Date.now();
  return write(next);
}

/** Finish the flow ("done" via Privacy, "skipped" via any Skip). */
export function completeFirstRun(
  status: "done" | "skipped",
  now = Date.now(),
): FirstRunState {
  const cur = getFirstRun();
  return write({
    ...cur,
    status,
    step: undefined,
    completedAt: now,
    forcedSkip: undefined,
    suspended: undefined,
    launchesSinceDone: 0,
    interruptedLaunches: 0,
  });
}

/**
 * The onboarding screen's AppState hook: `true` when the app goes to the
 * background mid-flow, `false` when it's active again. Only meaningful while
 * "inProgress"; a no-op when nothing changes.
 */
export function markOnboardingSuspended(suspended: boolean): void {
  const cur = getFirstRun();
  if (cur.status !== "inProgress") return;
  if (!!cur.suspended === suspended) return;
  write({ ...cur, suspended: suspended ? true : undefined });
}

/**
 * Settings → "Show welcome again": back to a pending flow, flagged as a
 * re-entry. Choices are kept as the starting point (accounts aren't touched).
 * The previous AI Lens answer is kept too (the feed's hero gating reads it);
 * OnboardingScreen only acts on it when this run reached the AI Lens step.
 */
export function resetFirstRun(): FirstRunState {
  const cur = getFirstRun();
  return write({
    ...freshState("pending"),
    reentry: true,
    choices: { ...cur.choices, picks: [...cur.choices.picks] },
  });
}

export function subscribeFirstRun(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Pending or mid-flow: the navigator opens on Onboarding. */
export function shouldShowOnboarding(
  state: FirstRunState = getFirstRun(),
): boolean {
  return state.status === "pending" || state.status === "inProgress";
}

export interface OnboardingCaps {
  /** The device can run AI Lens (Core ML or the ONNX engine is linked). */
  aiLensCapable: boolean;
  /** Reddit already signed in (re-entry / a kept Keychain session). */
  redditSignedIn?: boolean;
}

/**
 * The step list for a set of choices. Welcome, Sources and Privacy always;
 * Reddit sign-in only when Reddit is chosen; the Lemmy home only when Lemmy
 * is; picks when there's anything to suggest from (Lemmy, or a signed-in
 * Reddit); AI Lens only on a device that can run it.
 */
export function onboardingSteps(
  choices: Pick<FirstRunChoices, "sources">,
  caps: OnboardingCaps,
): OnboardingStepId[] {
  const reddit = choices.sources !== "lemmy";
  const lemmy = choices.sources !== "reddit";
  const steps: OnboardingStepId[] = ["welcome", "sources"];
  if (reddit) steps.push("reddit");
  if (lemmy) steps.push("lemmyHome");
  if (lemmy || (reddit && caps.redditSignedIn)) steps.push("picks");
  steps.push("offline");
  if (caps.aiLensCapable) steps.push("aiLens");
  steps.push("privacy");
  return steps;
}

/** Test seam: forget the in-memory copy and the once-per-launch guard. */
export function __resetFirstRunForTests(): void {
  cache = null;
  launchCounted = false;
  try {
    store.remove(KEY);
  } catch {
    /* ignore */
  }
}

/** Test seam: simulate a new cold launch (keeps the persisted state). */
export function __simulateColdLaunchForTests(): void {
  cache = null;
  launchCounted = false;
}
