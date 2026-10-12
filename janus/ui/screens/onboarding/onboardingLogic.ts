/**
 * Onboarding's pure rules — kept out of the components so they unit-test in
 * node: step navigation, the "always land on a source that loads" guarantee,
 * suggestion merging, and the (consented) completion event's payload.
 */
import type { Community } from "../../../core/model";
import type { CommunityAddress } from "../../../app/feedGroups";
import {
  onboardingSteps,
  type FirstRunChoices,
  type OnboardingCaps,
  type OnboardingStepId,
  type SourcesChoice,
} from "../../../app/firstRun";
import type { DefaultScope } from "../../../app/settingsStore";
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
}): Record<string, string | number | boolean> {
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
