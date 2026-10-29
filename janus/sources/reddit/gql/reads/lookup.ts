import {
  ForbiddenError,
  GatedContentError,
  NotFoundError,
} from "../../../../core/errors";
import { finalAnswer } from "../../routeMarks";
import {
  joinShared,
  type GqlCtx,
  type GqlRedditorNode,
  type GqlSubredditInfo,
} from "../context";
import { SUBREDDIT_INFO_VARIABLES } from "../vars";

/**
 * Lookups several areas share: a subreddit's status and t5 id, a user's
 * profile and t2 id. Janus ids are names; gql-fed's writes and some reads
 * want the fullname, and feeds need the status to explain an empty page.
 *
 * Each is kept for the session in `ctx.cache` (after Hydra's
 * api/gql/SubredditAccess.ts): simultaneous lookups share one request, and
 * a failed one is dropped so the next call asks again. The shared request
 * runs on no one caller's signal or priority (`shared`); each caller waits
 * with its own signal, so a cancelled icon batch doesn't fail the
 * community read that joined its lookup.
 */

const PROFILE_TTL_MS = 60_000;

type InfoData = { subredditInfoByName: GqlSubredditInfo | null };
type ProfileData = { redditorInfoByName: GqlRedditorNode | null };

/**
 * SubredditInfoByName's root: a Subreddit, an UnavailableSubreddit (banned,
 * private, quarantined, gated) or null when there's no such community.
 */
export function gqlSubredditInfo(
  ctx: GqlCtx,
  name: string,
): Promise<GqlSubredditInfo | null> {
  const key = name.toLowerCase();
  const map = ctx.cache.subredditInfo;
  const cached = map.get(key);
  if (cached) return joinShared(cached, ctx.signal);
  const vars = { ...SUBREDDIT_INFO_VARIABLES, subredditName: name };
  const info = ctx
    .run<InfoData>("SubredditInfoByName", vars, { shared: true })
    .then((r) => r.data.subredditInfoByName ?? null);
  map.set(key, info);
  info.catch(() => {
    if (map.get(key) === info) map.delete(key);
  });
  return joinShared(info, ctx.signal);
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
      return new NotFoundError("This community is banned.");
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
      // PRIVATE, GOLD_ONLY, or a reason Reddit adds later. The same on every
      // route, so not worth another.
      return finalAnswer(new ForbiddenError("This community is private."));
  }
}

/**
 * A community's `t5_` id. Writes need a readable Subreddit; the opt-ins
 * pass `allowUnavailable`, since a quarantined or gated sub is exactly what
 * they're for.
 */
export async function gqlSubredditId(
  ctx: GqlCtx,
  name: string,
  opts: { allowUnavailable?: boolean } = {},
): Promise<string> {
  const info = await gqlSubredditInfo(ctx, name);
  if (info && (info.__typename === "Subreddit" || opts.allowUnavailable))
    return info.id;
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

/** A user's `t2_` id. Only an active account has one to act on. */
export async function gqlRedditorId(
  ctx: GqlCtx,
  username: string,
): Promise<string> {
  const node = await gqlUserProfile(ctx, username);
  if (node?.__typename === "Redditor" && node.id) return node.id;
  throw new NotFoundError("User not found.");
}
