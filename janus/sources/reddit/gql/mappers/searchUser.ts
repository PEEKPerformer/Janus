import type { User } from "../../../../core/model";
import {
  REDDIT_INSTANCE,
  REDDIT_SOURCE,
  rid,
  rkey,
} from "../../mappers/shared";
import { asFullname, parseGqlTimeMs } from "./shared";

/**
 * A SearchPeople result as a User (after Hydra's formatSearchUser in
 * api/gql/Search.ts).
 *
 * Search sends much less than a profile: a karma total with no post and
 * comment split, and no display name, bio or banner. Those stay undefined
 * rather than guessed. The total goes in `postScore` with no
 * `commentScore`, and SearchScreen labels such a row plain "karma".
 */
export function mapGqlSearchUser(node: any): User {
  const name: string = node?.name ?? "";
  // The Amqx document's full-body snoovatar first, as the JSON route
  // prefers `snoovatar_img`; else the profile icon (JSON's `icon_img`).
  const avatar =
    node?.snoovatarIcon?.url || node?.profile?.styles?.legacyIcon?.url;
  const karma = node?.karma?.total;
  return {
    id: rid("user", name),
    // The t2_ fullname, the JSON route's key.
    dedupKey: rkey(node?.id ? asFullname("t2_", String(node.id)) : name),
    source: REDDIT_SOURCE,
    instance: REDDIT_INSTANCE,
    username: name,
    handle: `u/${name}`,
    avatar:
      typeof avatar === "string"
        ? avatar.split("?")[0] || undefined
        : undefined,
    createdAt: parseGqlTimeMs(node?.profile?.createdAt) ?? 0,
    isBot: false,
    isAdmin: false,
    postScore: typeof karma === "number" ? Math.round(karma) : undefined,
    commentScore: undefined,
    ext: { source: "reddit" },
  };
}
