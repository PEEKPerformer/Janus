import type { SourceAdapter } from "../core/adapter";
import type { CommunityAddress, FeedGroup } from "./feedGroups";
import type { FirstRunState } from "./firstRun";

/**
 * The feed-side rules onboarding implies, as pure functions so FeedScreen (or
 * its promo hook) can adopt them in small hunks and they unit-test in node:
 *  - {@link feedPoolFor}: signed-out Reddit leaves the merged "All" pool;
 *  - {@link pickPromo}: the promo slot's priority order, incl. the new
 *    add-Reddit and finish-setup cards and the hero/tip gating;
 *  - {@link starterHomeFor}: a guest's picks become their home feed;
 *  - {@link connectivityEmptyCopy}: a neutral "can't reach" state instead of a
 *    red error when the home instance is simply unreachable.
 */

export type FeedScopeId = "all" | "reddit" | "lemmy";

/** Hint ids (janus/app/hints.ts) for the new one-time cards. */
export const HINT_ADD_REDDIT = "feed.addReddit";
export const HINT_FINISH_SETUP = "feed.finishSetup";

/** The guest starter group onboarding writes (FeedGroup id + name). */
export const STARTER_GROUP_ID = "starter";
export const STARTER_GROUP_NAME = "Your communities";

/**
 * The adapter pool a root feed fans out over. In "all", a signed-out Reddit
 * is left out: Reddit refuses apps without an account, so including it only
 * produced a warning strip. Choosing the Reddit scope explicitly still tries
 * it (and shows the existing "Reddit needs sign-in" state).
 */
export function feedPoolFor(
  scope: FeedScopeId,
  reddit: SourceAdapter,
  lemmyAdapters: readonly SourceAdapter[],
): SourceAdapter[] {
  if (scope === "reddit") return [reddit];
  if (scope === "lemmy") return [...lemmyAdapters];
  if (reddit.account.isGuest)
    return lemmyAdapters.length > 0 ? [...lemmyAdapters] : [reddit];
  return [reddit, ...lemmyAdapters];
}

export type PromoId =
  | "approval"
  | "gallery"
  | "addReddit"
  | "finishSetup"
  | "aiHero"
  | "tip";

export interface PromoInputs {
  /** The root feed is showing a single community, opened from the drawer. */
  oneCommunity?: boolean;
  /** A pushed Community screen (promos other than the gallery offer are root-only). */
  isCommunityRoute: boolean;
  /** The root feed's current scope. */
  scope: FeedScopeId;
  approvalReady: boolean;
  galleryOfferVisible: boolean;
  redditIsGuest: boolean;
  /** hasSeenHint(HINT_ADD_REDDIT) */
  addRedditSeen: boolean;
  /** hasSeenHint(HINT_FINISH_SETUP) */
  finishSetupSeen: boolean;
  /** hasSeenHint("aiLens.hero") */
  aiHeroSeen: boolean;
  /** getPangramState().phase — the hero retires once it isn't "none". */
  pangramPhase: string;
  /** hasSeenHint("feed.longPress") */
  longPressTipSeen: boolean;
  firstRun: Pick<
    FirstRunState,
    "status" | "launchesSinceDone" | "forcedSkip" | "choices"
  >;
}

/**
 * "Add Reddit to this feed": the root feed, Reddit signed out, not dismissed,
 * and the user didn't pick Lemmy only. Existing (legacy) guests see it once
 * too — {@link feedPoolFor} hides the warning strip that used to tell them.
 */
export function addRedditPromoEligible(i: PromoInputs): boolean {
  return (
    !i.isCommunityRoute &&
    i.scope !== "lemmy" &&
    i.redditIsGuest &&
    !i.addRedditSeen &&
    i.firstRun.choices.sources !== "lemmy"
  );
}

/** "Finish setting up Janus": only after the crash fallback forced a skip. */
export function finishSetupPromoEligible(i: PromoInputs): boolean {
  return (
    !i.isCommunityRoute &&
    i.firstRun.status === "skipped" &&
    !!i.firstRun.forcedSkip &&
    !i.finishSetupSeen
  );
}

/**
 * The AI Lens hero. Legacy installs: as before (until seen, while no model
 * install exists). Onboarded installs already met AI Lens in the flow, so it
 * returns only for "Maybe later" (or a skip, which defaults to later) after
 * three more launches — never for "Set it up" or "No thanks".
 */
export function aiHeroEligible(i: PromoInputs): boolean {
  if (i.isCommunityRoute || i.aiHeroSeen || i.pangramPhase !== "none")
    return false;
  const fr = i.firstRun;
  if (fr.status === "legacy") return true;
  if (fr.status !== "done" && fr.status !== "skipped") return false;
  const choice = fr.choices.aiLens ?? "later";
  return choice === "later" && fr.launchesSinceDone >= 3;
}

/**
 * The long-press tip. Legacy installs: as before. Onboarded installs: not in
 * the very first feed session, so it opens clean.
 */
export function tipEligible(i: PromoInputs): boolean {
  if (i.isCommunityRoute || i.longPressTipSeen) return false;
  if (i.firstRun.status === "legacy") return true;
  return i.firstRun.launchesSinceDone >= 1;
}

/**
 * The promo slot's one card, in priority order: approval reminder, gallery
 * offer, add Reddit, finish setup, AI Lens hero, long-press tip.
 */
export function pickPromo(i: PromoInputs): PromoId | null {
  if (i.approvalReady && !i.isCommunityRoute) return "approval";
  if (i.galleryOfferVisible) return "gallery";
  // About the mixed feed: over one community, or a Hacker News list, "Add
  // Reddit to this feed" isn't true.
  if (!i.oneCommunity && addRedditPromoEligible(i)) return "addReddit";
  if (finishSetupPromoEligible(i)) return "finishSetup";
  if (aiHeroEligible(i)) return "aiHero";
  if (tipEligible(i)) return "tip";
  return null;
}

/** Copy for the two new cards (Banner tone "promo"). */
export const ADD_REDDIT_PROMO = {
  icon: "logo-reddit",
  title: "Add Reddit to this feed",
  message: "Reddit only works signed in.",
  primaryLabel: "Sign in",
  secondaryLabel: "Not now",
  testID: "promo-add-reddit",
} as const;

export const FINISH_SETUP_PROMO = {
  icon: "sparkles-outline",
  title: "Finish setting up Janus",
  message: "Pick your sources, a Lemmy home and a few communities.",
  primaryLabel: "Continue setup",
  secondaryLabel: "Not now",
  testID: "promo-finish-setup",
} as const;

/**
 * A signed-out user's home feed: the "Your communities" starter group when
 * onboarding saved picks and the feed would otherwise fall back to All
 * (mode "subscribed", signed in nowhere). Before `groups` load it's seeded
 * from the MMKV picks so there's no flash; once loaded, the saved (editable)
 * group wins — and if the user deleted it, there's no starter home.
 */
export function starterHomeFor(args: {
  mode: string;
  signedInAnywhere: boolean;
  picks: FirstRunState["choices"]["picks"];
  groups: readonly FeedGroup[];
  groupsLoaded: boolean;
}): FeedGroup | null {
  if (args.mode !== "subscribed" || args.signedInAnywhere) return null;
  return resolveStarter(args);
}

/** The starter group: the saved one once loaded, else seeded from the picks. */
function resolveStarter(args: {
  picks: FirstRunState["choices"]["picks"];
  groups: readonly FeedGroup[];
  groupsLoaded: boolean;
}): FeedGroup | null {
  const saved = args.groups.find((g) => g.id === STARTER_GROUP_ID);
  if (saved) return saved.members.length > 0 ? saved : null;
  if (args.groupsLoaded || args.picks.length === 0) return null;
  return {
    id: STARTER_GROUP_ID,
    name: STARTER_GROUP_NAME,
    members: [...args.picks],
  };
}

/**
 * Reddit signed in, Lemmy a guest: the root All feed's Subscribed mode reads
 * the Reddit subscriptions — and, so they aren't stranded in the drawer, the
 * starter group's Lemmy picks merged in. Null when it doesn't apply (any
 * Lemmy account means real Lemmy follows; a single-source scope has its own
 * rules; nothing selected only).
 */
export function starterLemmyExtraFor(args: {
  mode: string;
  scope: FeedScopeId;
  redditSignedIn: boolean;
  lemmySignedIn: boolean;
  picks: FirstRunState["choices"]["picks"];
  groups: readonly FeedGroup[];
  groupsLoaded: boolean;
}): FeedGroup | null {
  if (args.mode !== "subscribed" || args.scope !== "all") return null;
  if (!args.redditSignedIn || args.lemmySignedIn) return null;
  const starter = resolveStarter(args);
  const lemmy = starter?.members.filter((m) => m.source === "lemmy") ?? [];
  return starter && lemmy.length > 0 ? { ...starter, members: lemmy } : null;
}

const addrKey = (a: CommunityAddress) =>
  `${a.source}:${(a.instance ?? "").toLowerCase()}:${a.name.toLowerCase()}`;

/**
 * Keep the MMKV picks (the starter home's pre-load seed) in step with the
 * stored starter group, so a cold launch never fetches stale picks:
 *  - starter stored → picks mirror its members (an edit, or emptied → []);
 *  - starter gone (deleted, or onboarding's save never landed) → [].
 * Only call with a list that was actually read — never a Keychain error's
 * empty fallback, which would wipe the picks for a transient failure.
 * Returns null when the picks are already in step.
 */
export function reconcileStarterPicks(args: {
  picks: readonly CommunityAddress[];
  groups: readonly FeedGroup[];
}): CommunityAddress[] | null {
  const saved = args.groups.find((g) => g.id === STARTER_GROUP_ID);
  const want = saved?.members ?? [];
  const same =
    want.length === args.picks.length &&
    want.every((m, i) => addrKey(m) === addrKey(args.picks[i]));
  return same ? null : want.map((m) => ({ ...m }));
}

export interface ConnectivityEmptyCopy {
  icon: "cloud-offline-outline";
  title: string;
  detail: string;
  retryLabel: string;
  /** Opens LemmyInstanceModal; omitted when the failing feed isn't Lemmy-only. */
  switchLabel?: string;
}

/**
 * A neutral EmptyView (not a red ErrorView) when the feed failed only because
 * its source couldn't be reached — e.g. a guest whose home instance is down on
 * their very first load. `isConnectivityError` is feedFailures'
 * isFeedConnectivityError(error). Null → keep the existing error UI. The
 * offline-without-a-pack path keeps its own EmptyView.
 */
export function connectivityEmptyCopy(args: {
  isConnectivityError: boolean;
  offline: boolean;
  /** The Lemmy home, when the failing pool is Lemmy-only (guest All). */
  homeInstance?: string;
  /** How many Lemmy instances that pool spans (default 1: just the home). */
  lemmyPoolSize?: number;
  /** A Community screen: the community's own host ("Reddit" for Reddit). */
  communityHost?: string;
}): ConnectivityEmptyCopy | null {
  if (!args.isConnectivityError || args.offline) return null;
  if (args.communityHost)
    return {
      icon: "cloud-offline-outline",
      title: `Can't reach ${args.communityHost} right now`,
      detail:
        "It may be busy or down, or your connection dropped. Try again in a moment.",
      retryLabel: "Retry",
    };
  if (args.homeInstance && (args.lemmyPoolSize ?? 1) > 1)
    return {
      icon: "cloud-offline-outline",
      title: "Can't reach your Lemmy instances right now",
      detail:
        "They may be busy or down, or your connection dropped. Try again in a moment, or read from another instance.",
      retryLabel: "Retry",
      switchLabel: "Try another instance",
    };
  if (args.homeInstance)
    return {
      icon: "cloud-offline-outline",
      title: `Can't reach ${args.homeInstance} right now`,
      detail:
        "The instance may be busy or down. Try again in a moment, or read from another instance.",
      retryLabel: "Retry",
      switchLabel: "Try another instance",
    };
  return {
    icon: "cloud-offline-outline",
    title: "Can't reach your feeds right now",
    detail: "Check your connection, then try again.",
    retryLabel: "Retry",
  };
}
