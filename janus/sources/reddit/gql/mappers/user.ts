import { NotFoundError } from "../../../../core/errors";
import type { User } from "../../../../core/model";
import {
  REDDIT_INSTANCE,
  REDDIT_SOURCE,
  richText,
  rid,
  rkey,
} from "../../mappers/shared";
import { mapRedditUser } from "../../mappers/user";
import type { GqlRedditorNode } from "../context";
import { asFullname, gqlIcon, parseGqlTimeMs } from "./shared";

/**
 * A profile from Reddit's app GraphQL (UserProfile's `redditorInfoByName`)
 * as the User the JSON route's mapRedditUser builds from `/about`, after
 * Hydra's api/gql/User.ts.
 *
 * Old accounts with no profile subreddit (`profile: null`) carry no join
 * date, avatar or bio over gql; they come out with `createdAt` 0 and no
 * avatar, where JSON would have the date and its default avatar.
 */

/** An image URL from a string or a `{url}`, without its signing query. */
function imageUrl(v: unknown): string | undefined {
  const url = typeof v === "string" ? v : (v as { url?: unknown } | null)?.url;
  return typeof url === "string" ? url.split("?")[0] || undefined : undefined;
}

/** Karma arrives as a float at times (2338471.0). */
function karma(n: unknown): number | undefined {
  return typeof n === "number" && Number.isFinite(n)
    ? Math.round(n)
    : undefined;
}

/**
 * `requestedName` is the name the profile was asked for. A suspended
 * account (UnavailableRedditor) comes back with nothing, not even its
 * name, and JSON answers it with a stub that mapRedditUser turns into a
 * near-empty User; the same stub is built here from the requested name.
 * A deleted account or no account at all is not found, as on JSON.
 */
export function mapGqlUser(
  node: GqlRedditorNode | null,
  requestedName: string,
): User {
  if (!node || node.__typename === "DeletedRedditor")
    throw new NotFoundError("User not found.");
  if (node.__typename !== "Redditor")
    return mapRedditUser({ name: requestedName, is_suspended: true });

  const r = node as any;
  const name: string = r.name || requestedName;
  const profile = r.profile ?? undefined;
  return {
    id: rid("user", name),
    // gql's id is already the fullname (t2_1w72); JSON's has no prefix.
    dedupKey: rkey(
      typeof r.id === "string" && r.id ? asFullname("t2_", r.id) : `t2_${name}`,
    ),
    source: REDDIT_SOURCE,
    instance: REDDIT_INSTANCE,
    username: name,
    handle: `u/${name}`,
    displayName: profile?.title || undefined,
    avatar: imageUrl(r.snoovatarIcon) || gqlIcon(profile?.styles),
    banner: imageUrl(profile?.styles?.profileBanner),
    bio: richText(profile?.publicDescriptionText),
    createdAt: parseGqlTimeMs(profile?.createdAt) ?? 0,
    isBot: false,
    isAdmin: !!r.isEmployee,
    postScore: karma(r.karma?.fromPosts),
    commentScore: karma(r.karma?.fromComments),
    // Only a yes: a guest's token is told no about everybody.
    blocked: r.isBlocked === true ? true : undefined,
    ext: { source: "reddit" },
  };
}
