import type { Community } from "../../../../core/model";
import * as S from "../../mappers/shared";
import { gqlCount, gqlIcon } from "./shared";

/**
 * The account's subscriptions from Reddit's app GraphQL (UserSubreddits) as
 * the Communities the JSON route's /subreddits/mine/subscriber gives, after
 * Hydra's api/gql/Subreddits.ts.
 *
 * The rows are thin: Hydra reads only the id, name and icon, and nobody has
 * seen a signed-in answer yet, so the subscriber count, the NSFW flag and
 * the title are read when Reddit sends them and default otherwise. A NSFW
 * community can therefore look safe here, which is why the JSON route stays
 * first for this list.
 */

const edgesOf = (list: any): any[] =>
  Array.isArray(list?.edges) ? list.edges.map((e: any) => e?.node) : [];

const isSubreddit = (node: any): boolean =>
  node?.__typename === "Subreddit" &&
  typeof node.name === "string" &&
  !!node.name;

/**
 * A followed user's profile, named the way the JSON route lists it: a
 * `u_<name>` community.
 */
function followedName(profile: any): string | undefined {
  const prefixed = profile?.redditorInfo?.prefixedName;
  if (typeof prefixed === "string" && /^u\/.+/.test(prefixed))
    return `u_${prefixed.slice(2)}`;
  const name = profile?.name;
  return typeof name === "string" && name ? name : undefined;
}

function toCommunity(
  name: string,
  node: any,
  moderated: ReadonlySet<string>,
): Community {
  return {
    id: S.rid("community", name),
    dedupKey: S.rkey(
      typeof node.id === "string" && node.id ? node.id : `t5_${name}`,
    ),
    source: S.REDDIT_SOURCE,
    instance: S.REDDIT_INSTANCE,
    name,
    handle: `r/${name}`,
    title:
      typeof node.title === "string" && node.title ? node.title : undefined,
    icon: gqlIcon(node.styles),
    subscriberCount: gqlCount(node.subscribersCount),
    subscription: "subscribed",
    isNSFW: node.isNsfw === true,
    isModerator: moderated.has(name.toLowerCase()),
    postingRestrictedToMods: false,
    permalinkRoute: S.communityRoute(name),
    ext: { source: "reddit" },
  };
}

/**
 * The subscribed communities and followed users in UserSubreddits'
 * `identity`, sorted by name as the JSON route sorts them. A community
 * Reddit no longer shows (banned, private) is left out, as Hydra does. The
 * moderated list only marks `isModerator`: a moderated community the
 * account isn't subscribed to isn't a subscription on the JSON route
 * either.
 */
export function mapGqlSubscriptions(identity: any): Community[] {
  const moderated = new Set<string>(
    edgesOf(identity?.redditor?.moderatedSubreddits)
      .filter(isSubreddit)
      .map((n) => n.name.toLowerCase()),
  );
  const rows = new Map<string, Community>();
  const add = (name: string, node: any) => {
    const key = name.toLowerCase();
    if (!rows.has(key)) rows.set(key, toCommunity(name, node, moderated));
  };
  for (const node of edgesOf(identity?.subscribedSubredditInfos))
    if (isSubreddit(node)) add(node.name, node);
  for (const edge of identity?.followedRedditorsInfo?.edges ?? []) {
    const profile = edge?.node?.profile;
    const name = followedName(profile);
    if (name) add(name, profile);
  }
  return [...rows.values()].sort((a, b) =>
    a.name.toLowerCase().localeCompare(b.name.toLowerCase()),
  );
}
