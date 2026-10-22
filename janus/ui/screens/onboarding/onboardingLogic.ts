/**
 * Onboarding's pure rules — kept out of the components so they unit-test in
 * node: step navigation, the "always land on a source that loads" guarantee,
 * suggestion merging, and the (consented) completion event's payload.
 */
import type { Community } from "../../../core/model";
import { dedupKey, parseId, type JanusId } from "../../../core/ids";
import type { HistoryCommunity } from "../../../app/historyAffinity";
import type { CommunityAddress } from "../../../app/feedGroups";
import {
  onboardingSteps,
  type FirstRunChoices,
  type OnboardingCaps,
  type OnboardingStepId,
  type SourcesChoice,
} from "../../../app/firstRun";
import type { DefaultScope } from "../../../app/settingsStore";
import type { EventProps } from "../../../app/analytics";
import {
  directoryEntry,
  RECOMMENDED_LEMMY_INSTANCE,
} from "../../../sources/lemmy/instanceDirectory";
import { originKeyOf } from "../../drawerData";

/** The step after `current` for these choices (null → the flow is done). */
export function stepAfter(
  current: OnboardingStepId,
  choices: Pick<FirstRunChoices, "sources">,
  caps: OnboardingCaps,
): OnboardingStepId | null {
  const steps = onboardingSteps(choices, caps);
  const i = steps.indexOf(current);
  if (i < 0) return steps[1] ?? null;
  return steps[i + 1] ?? null;
}

/** The step before `current` (null on Welcome). */
export function stepBefore(
  current: OnboardingStepId,
  choices: Pick<FirstRunChoices, "sources">,
  caps: OnboardingCaps,
): OnboardingStepId | null {
  const steps = onboardingSteps(choices, caps);
  const i = steps.indexOf(current);
  return i > 0 ? steps[i - 1] : null;
}

/**
 * The guarantee: onboarding never ends without a source that can load. A
 * Reddit-only choice without a Reddit account brings Lemmy back in (a guest
 * can always read Lemmy).
 */
export function finalizeSources(
  sources: SourcesChoice,
  redditSignedIn: boolean,
): SourcesChoice {
  return sources === "reddit" && !redditSignedIn ? "both" : sources;
}

/** Sources → the root feed's default scope. */
export function scopeForSources(sources: SourcesChoice): DefaultScope {
  return sources === "both" ? "all" : sources;
}

/**
 * What finishing the flow applies.
 *  - `scope`: the root feed's default scope from the sources — except on a
 *    re-entry that was skipped, which must leave the user's existing
 *    Settings → "Start with" alone (null = don't touch it);
 *  - `openAiLens`: push AI Lens over the Feed only for a "Set it up" answered
 *    in THIS run. A re-entry keeps the previous answer in the store, so a
 *    re-entry that never reached the AI Lens step must not act on it.
 *  - `keepPack`: keep an offline pack. ON unless this run said "Not now" —
 *    a fresh install that skipped past the step gets one; a re-entry that
 *    never answered leaves the Plane Mode setting alone (null).
 */
export function finishPlan(args: {
  status: "done" | "skipped";
  reentry?: boolean;
  sources: SourcesChoice;
  redditSignedIn: boolean;
  aiLens?: FirstRunChoices["aiLens"];
  /** This run got past the AI Lens step (so `aiLens` is this run's answer). */
  aiLensAnswered: boolean;
  offlinePack?: boolean;
  /** This run got past the offline step (so `offlinePack` is its answer). */
  offlineAnswered?: boolean;
}): {
  sources: SourcesChoice;
  aiLens: NonNullable<FirstRunChoices["aiLens"]>;
  scope: DefaultScope | null;
  openAiLens: boolean;
  keepPack: boolean | null;
} {
  const sources = finalizeSources(args.sources, args.redditSignedIn);
  const aiLens = args.aiLens ?? "later";
  const keepScope = !!args.reentry && args.status === "skipped";
  return {
    sources,
    aiLens,
    scope: keepScope ? null : scopeForSources(sources),
    openAiLens: aiLens === "setup" && (!args.reentry || args.aiLensAnswered),
    keepPack: args.offlineAnswered
      ? args.offlinePack !== false
      : args.reentry
        ? null
        : true,
  };
}

/**
 * How a Lemmy home change during onboarding treats the previous home. A
 * re-entry ("Show welcome again") keeps it as a browse instance, exactly
 * like Settings → "Make home" — an existing user's lemmy.ml (or any other
 * instance they read) must never silently leave their feed. A first run
 * drops only an unlisted guest default ("auto"): anything in the stored
 * browse list (a reinstall that kept its Keychain) was the user's choice.
 */
export function previousHomePolicy(reentry?: boolean): "keep" | "auto" {
  return reentry ? "keep" : "auto";
}

/**
 * The home the Lemmy step preselects: a home already chosen in this flow,
 * else a signed-in Lemmy account's server (your account's server is your
 * home), else — on re-entry — the current home, else the recommended one.
 */
export function initialHomeSelection(args: {
  chosen?: string;
  signedInLemmy?: string;
  reentry?: boolean;
  currentHome: string;
}): string {
  return (
    args.chosen ??
    args.signedInLemmy ??
    (args.reentry ? args.currentHome : RECOMMENDED_LEMMY_INSTANCE)
  ).toLowerCase();
}

/** How a community is saved into the starter group (the drawer's convention). */
export function addressOfCommunity(c: Community): CommunityAddress {
  return c.source === "reddit"
    ? { source: "reddit", name: c.name }
    : { source: "lemmy", instance: originKeyOf(c), name: c.name };
}

/** A stable key for a suggestion row (and the selection set). */
export function suggestionKey(c: Community): string {
  const a = addressOfCommunity(c);
  return `${a.source}:${(a.instance ?? "").toLowerCase()}:${a.name.toLowerCase()}`;
}

/**
 * Interleave Lemmy and Reddit suggestions (Lemmy first), drop NSFW, and
 * de-duplicate by federation-stable address.
 */
export function mergeSuggestions(
  lemmy: readonly Community[],
  reddit: readonly Community[],
  limit = 24,
): Community[] {
  const out: Community[] = [];
  const seen = new Set<string>();
  const n = Math.max(lemmy.length, reddit.length);
  for (let i = 0; i < n && out.length < limit; i++) {
    for (const c of [lemmy[i], reddit[i]]) {
      if (!c || c.isNSFW) continue;
      const k = suggestionKey(c);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(c);
      if (out.length >= limit) break;
    }
  }
  return out;
}

/** How many history-based picks lead the Picks step. */
export const HISTORY_PICKS = 8;

/**
 * A learned-history community (app/historyAffinity) as a pickable Community.
 * Only the fields Picks uses are real (id, names, icon, NSFW); following it
 * goes through the account that read the history.
 */
export function communityFromHistory(h: HistoryCommunity): Community {
  let nativeId = h.name;
  try {
    nativeId = parseId(h.id as JanusId).nativeId;
  } catch {
    /* keep the name */
  }
  return {
    id: h.id as JanusId,
    dedupKey: dedupKey(h.key),
    source: h.source,
    instance: h.instance,
    name: h.name,
    handle: h.handle,
    icon: h.icon,
    subscriberCount: 0,
    subscription: "none",
    isNSFW: h.nsfw === true,
    isModerator: false,
    postingRestrictedToMods: false,
    permalinkRoute: {
      source: h.source,
      instance: h.instance,
      kind: "community",
      params: h.source === "reddit" ? { name: h.name } : { id: nativeId },
    },
    ext:
      h.source === "reddit"
        ? { source: "reddit" }
        : { source: "lemmy", apId: "", local: false },
  };
}

/**
 * Picks for a user who signed in during onboarding: the communities they're
 * most active in (learned history, best first, never NSFW — subscribed or
 * not) lead, then the trending suggestions, de-duplicated by address.
 */
export function historyFirstSuggestions(
  history: readonly HistoryCommunity[],
  trending: readonly Community[],
  limit = 24,
): Community[] {
  const out: Community[] = [];
  const seen = new Set<string>();
  const add = (c: Community) => {
    const k = suggestionKey(c);
    if (seen.has(k) || out.length >= limit) return;
    seen.add(k);
    out.push(c);
  };
  for (const h of history
    .filter((x) => x.nsfw !== true)
    .slice(0, HISTORY_PICKS))
    add(communityFromHistory(h));
  for (const c of trending) if (!c.isNSFW) add(c);
  return out;
}

/**
 * The single `onboarding_completed` event, sent only by someone who tapped
 * "Share anonymous usage". Counts and kinds only — never hostnames, usernames
 * or community names.
 */
export function completionProps(args: {
  sources: SourcesChoice;
  home?: string;
  redditSignedIn: boolean;
  lemmySignedIn: boolean;
  picksCount: number;
  aiLens?: FirstRunChoices["aiLens"];
  skippedSteps: number;
  startedAt?: number;
  now: number;
}): EventProps<"onboarding_completed"> {
  const home = args.home?.toLowerCase();
  return {
    sources: args.sources,
    home_is_recommended: home === RECOMMENDED_LEMMY_INSTANCE,
    home_kind: home && directoryEntry(home) ? "curated" : "custom",
    reddit_signed_in: args.redditSignedIn,
    lemmy_signed_in: args.lemmySignedIn,
    picks_count: args.picksCount,
    ai_lens: args.aiLens ?? "later",
    skipped_steps: args.skippedSteps,
    duration_s: args.startedAt
      ? Math.max(0, Math.round((args.now - args.startedAt) / 1000))
      : 0,
  };
}
