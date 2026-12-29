import { GatedContentError, NotFoundError } from "../../../../core/errors";
import { communityDenied } from "../../accessAnswer";
import {
  joinShared,
  type GqlCtx,
  type GqlRedditorNode,
  type GqlSubredditInfo,
} from "../context";
import { asFullname } from "../mappers/shared";
import { SUBREDDIT_INFO_VARIABLES } from "../vars";

/**
 * Lookups several areas share: a subreddit's status and t5 id, a user's
 * profile and t2 id. Janus ids are names; gql-fed's writes and some reads
 * want the fullname, and feeds need the status to explain an empty page.
 *
 * Each is kept in `ctx.cache` (after Hydra's api/gql/SubredditAccess.ts),
 * a community's info for 5 minutes and a profile for one, until the account
 * changes: simultaneous lookups share one request, and a failed one is
 * dropped so the next call asks again. The shared request
 * runs on no one caller's signal or priority (`shared`); each caller waits
 * with its own signal, so a cancelled icon batch doesn't fail the
 * community read that joined its lookup.
 */

const PROFILE_TTL_MS = 60_000;
/**
 * A community's info shows its subscriber count, whether you're subscribed
 * and its access status, so it is asked again after this long: a refresh
 * then shows what changed. A t5 id never changes (gqlSubredditId).
 */
const INFO_TTL_MS = 5 * 60_000;

/** Why Reddit hides an adult community from an account it hasn't age-checked. */
const AGE_REASONS: ReadonlySet<string> = new Set([
  "UNVERIFIED_AGE",
  "UNDERAGE",
  "UNAVAILABLE_AGE",
  "UNDER_VERIFIED_AGE",
  "UNAVAILABLE_UNVERIFIED_AGE",
]);

type InfoData = { subredditInfoByName: GqlSubredditInfo | null };
type ProfileData = { redditorInfoByName: GqlRedditorNode | null };

/**
 * SubredditInfoByName's root: a Subreddit, an UnavailableSubreddit (banned,
 * private, quarantined, gated) or null when there's no such community.
 * Read back for `maxAgeMs` (5 minutes), or for any age while the app API's
 * window is low: optional work (icons) only checks that a name was looked
 * up before, and an older answer shouldn't cost it a request then.
 */
export function gqlSubredditInfo(
  ctx: GqlCtx,
  name: string,
  opts: { maxAgeMs?: number } = {},
): Promise<GqlSubredditInfo | null> {
  const key = name.toLowerCase();
  const map = ctx.cache.subredditInfo;
  const cached = map.get(key);
  const maxAge = opts.maxAgeMs ?? INFO_TTL_MS;
  if (cached && (ctx.now() - cached.at < maxAge || ctx.budgetLow()))
    return joinShared(cached.value, ctx.signal);
  const vars = { ...SUBREDDIT_INFO_VARIABLES, subredditName: name };
  const value = ctx
    .run<InfoData>("SubredditInfoByName", vars, { shared: true })
    .then((r) => r.data.subredditInfoByName ?? null);
  const entry = { at: ctx.now(), value };
  map.set(key, entry);
  value.catch(() => {
    if (map.get(key) === entry) map.delete(key);
  });
  return joinShared(value, ctx.signal);
}

/**
 * Why a community can't be read, the way the JSON route says it
 * (reddit-adapter.ts getFeed): undefined for a normal Subreddit. An
 * UnavailableSubreddit has no name, so the requested one is used.
 */
export function gqlAccessError(
  info: GqlSubredditInfo | null,
  requestedName: string,
): Error | undefined {
  if (!info) return new NotFoundError("Community not found.");
  if (info.__typename === "Subreddit") return undefined;
  const message = (field: string) =>
    (info[field] as { markdown?: string } | null | undefined)?.markdown ??
    undefined;
  switch (info.forbiddenReason) {
    case "BANNED":
      return communityDenied("banned", requestedName);
    case "PRIVATE":
      return communityDenied("private", requestedName);
    case "GOLD_ONLY":
      return communityDenied("premium", requestedName);
    case "QUARANTINED":
      return new GatedContentError({
        communityName: requestedName,
        warning: message("quarantineMessage"),
        optInKind: "quarantine",
      });
    case "GATED":
      return new GatedContentError({
        communityName: requestedName,
        warning: message("interstitialWarningMessage"),
        optInKind: "gated",
      });
    default:
      if (AGE_REASONS.has(String(info.forbiddenReason)))
        return communityDenied("age", requestedName);
      // A reason Reddit adds later.
      return communityDenied("unavailable", requestedName);
  }
}

/**
 * {@link gqlAccessError} for a page about to say so. An age check is done on
 * reddit.com and then tried again here, so that status isn't kept: the next
 * read asks Reddit afresh.
 */
export function gqlDenied(
  ctx: GqlCtx,
  info: GqlSubredditInfo | null,
  name: string,
): Error | undefined {
  if (AGE_REASONS.has(String(info?.forbiddenReason)))
    dropSubredditInfo(ctx, name);
  return gqlAccessError(info, name);
}

/** The user behind a profile's `u_<name>`: no community's name starts so. */
export const profileUser = (name: string): string | undefined =>
  /^u_(.+)$/i.exec(name)?.[1];

/**
 * A community's `t5_` id, or that of a user's profile (`u_<name>`). Writes
 * need a readable Subreddit; the opt-ins pass `allowUnavailable`, since a
 * quarantined or gated sub is exactly what they're for.
 */
export async function gqlSubredditId(
  ctx: GqlCtx,
  name: string,
  opts: { allowUnavailable?: boolean } = {},
): Promise<string> {
  const usable = (i: GqlSubredditInfo | null): i is GqlSubredditInfo =>
    !!i && (i.__typename === "Subreddit" || !!opts.allowUnavailable);
  const user = profileUser(name);
  if (user) return gqlProfileId(ctx, user);
  // The id never changes, so an older answer that had a usable one will
  // do. One that couldn't be acted on is asked again: access changes.
  const kept = ctx.cache.subredditInfo.get(name.toLowerCase());
  const old = !!kept && ctx.now() - kept.at >= INFO_TTL_MS;
  let info = await gqlSubredditInfo(ctx, name, { maxAgeMs: Infinity });
  if (!usable(info) && old) info = await gqlSubredditInfo(ctx, name);
  if (usable(info)) return info.id;
  throw gqlAccessError(info, name) ?? new NotFoundError("Community not found.");
}

/** Forget a community's status (after an opt-in changes it). */
export function dropSubredditInfo(ctx: GqlCtx, name: string): void {
  ctx.cache.subredditInfo.delete(name.toLowerCase());
}

/**
 * UserProfile's root: Redditor, UnavailableRedditor (suspended),
 * DeletedRedditor, or null when there's no such user. Kept a minute, since
 * a profile and its tabs ask for it together.
 */
export function gqlUserProfile(
  ctx: GqlCtx,
  username: string,
): Promise<GqlRedditorNode | null> {
  const key = username.toLowerCase();
  const map = ctx.cache.userProfile;
  const cached = map.get(key);
  if (cached && ctx.now() - cached.at < PROFILE_TTL_MS)
    return joinShared(cached.value, ctx.signal);
  const vars = { name: username, includePremiumAvatarTreatment: false };
  const value = ctx
    .run<ProfileData>("UserProfile", vars, { shared: true })
    .then((r) => r.data.redditorInfoByName ?? null);
  const entry = { at: ctx.now(), value };
  map.set(key, entry);
  value.catch(() => {
    if (map.get(key) === entry) map.delete(key);
  });
  return joinShared(value, ctx.signal);
}

/** Forget a user's profile (after a block changes what it says). */
export function dropUserProfile(ctx: GqlCtx, username: string): void {
  ctx.cache.userProfile.delete(username.toLowerCase());
}

/** A user's `t2_` id. Only an active account has one to act on. */
export async function gqlRedditorId(
  ctx: GqlCtx,
  username: string,
): Promise<string> {
  const node = await gqlUserProfile(ctx, username);
  if (node?.__typename === "Redditor" && node.id) return node.id;
  throw new NotFoundError("User not found.");
}

/**
 * The `t5_` id of a user's own profile, which is what a multireddit lists
 * it by. SubredditInfoByName doesn't know profiles, and UserProfile gives
 * the profile without its id.
 */
async function gqlProfileId(ctx: GqlCtx, username: string): Promise<string> {
  const { data } = await ctx.run("GetProfilePostFlairTemplates", {
    username,
    range: "ALL",
  });
  const id: unknown = data.redditorInfoByName?.profileInfo?.id;
  if (typeof id === "string" && id) return asFullname("t5_", id);
  throw new NotFoundError("User not found.");
}
