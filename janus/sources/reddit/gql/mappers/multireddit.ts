import type { CommunityRef, Multireddit } from "../../../../core/model";
import * as S from "../../mappers/shared";
import { gqlIcon } from "./shared";

/**
 * The account's own multireddits from Reddit's app GraphQL
 * (MyAuthoredMultireddits) in the shape the JSON route's /api/multi/mine
 * gives them (reddit-adapter.ts getMultireddits), after Hydra's
 * api/gql/Multireddit.ts.
 */

/**
 * A multireddit's path as Janus keys it: `user/<name>/m/<slug>`, without the
 * slashes Reddit puts around it (and without a host, should Reddit ever send
 * a full URL). Writes put the slashes back.
 */
export function multiredditPath(raw: unknown): string {
  return String(raw ?? "")
    .replace(/^https?:\/\/[^/]+/i, "")
    .replace(/[?#].*$/, "")
    .replace(/^\/+|\/+$/g, "");
}

const nodesOf = (list: any): any[] =>
  Array.isArray(list?.edges) ? list.edges.map((e: any) => e?.node) : [];

/**
 * A multireddit. Its communities are named as JSON names them, a profile as
 * `u_<name>`, and carry the icon gql sends (JSON has none). Sorted by name,
 * as Hydra lists them.
 */
export function mapGqlMultireddit(node: any): Multireddit {
  const path = multiredditPath(node?.path);
  const communities: CommunityRef[] = [
    ...nodesOf(node?.subreddits)
      .filter((n) => typeof n?.name === "string" && n.name)
      .map((n) => S.communityRef(n.name, gqlIcon(n.styles))),
    ...nodesOf(node?.profiles)
      .filter((n) => typeof n?.redditorInfo?.name === "string")
      .map((n) =>
        S.communityRef(`u_${n.redditorInfo.name}`, gqlIcon(n.styles)),
      ),
  ].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  return {
    id: S.rid("multireddit", path),
    dedupKey: S.rkey(path),
    source: "reddit",
    instance: S.REDDIT_INSTANCE,
    name: node?.displayName || node?.name || "multireddit",
    communities,
    permalinkRoute: {
      source: "reddit",
      instance: S.REDDIT_INSTANCE,
      kind: "multireddit",
      params: { path },
    },
  };
}
