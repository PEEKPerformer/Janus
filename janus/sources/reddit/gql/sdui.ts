import { nestedFailure } from "./classify";
import type { GqlResult } from "./context";
import { GqlSchemaError } from "./errors";

/**
 * Server-driven UI (SDUI) feeds: Reddit's app gets a feed page as UI cells
 * (title, media, actions …), grouped per post and named by the post's id,
 * among ads, a sort bar and community carousels. Janus only takes the post
 * ids from them and fetches the posts themselves with PostsByIds, like the
 * app does (after Hydra's api/gql/Posts.ts).
 */

export interface SduiElements {
  edges: { node: any }[];
  pageInfo: { endCursor?: string | null; hasNextPage?: boolean | null };
}

/**
 * `data[root].elements`, or the error a null one means. Reddit answers a
 * feed it can't serve with a 200 and `elements: null`, so this must never be
 * read as an empty feed: a missing subreddit is NOT_FOUND on the elements
 * path, and a backend failure (code 0, "internal error", UPSTREAM_TIMEOUT)
 * is worth another route.
 */
export function sduiElements(
  op: string,
  result: GqlResult<any>,
  root: string,
): SduiElements {
  const elements = result.data?.[root]?.elements;
  if (elements && typeof elements === "object")
    return {
      edges: Array.isArray(elements.edges) ? elements.edges : [],
      pageInfo: elements.pageInfo ?? {},
    };
  throw (
    nestedFailure(op, result.errors, [root, "elements"]) ??
    new GqlSchemaError(op, "no_data", { errors: result.errors })
  );
}

/**
 * The post ids on an SDUI page, in order: every group named by a post's id,
 * minus ads (`adPayload`). The sort bar (`sortcell`) and carousels aren't
 * `t3_` groups. A post's group is a CellGroup on every page seen signed
 * out, but its type isn't asked for, as Hydra doesn't.
 */
export function sduiPostIds(edges: { node: any }[]): string[] {
  const ids = new Set<string>();
  for (const edge of edges ?? []) {
    const node = edge?.node;
    if (!node || node.adPayload) continue;
    const id = node.groupId ?? node.id;
    if (typeof id === "string" && id.startsWith("t3_")) ids.add(id);
  }
  return [...ids];
}
