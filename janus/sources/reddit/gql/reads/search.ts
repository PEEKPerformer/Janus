import { ParseError } from "../../../../core/errors";
import type { Post, User } from "../../../../core/model";
import type { Page } from "../../../../core/pagination";
import { tagCursor, type ParsedCursor } from "../../cursor";
import { preflight } from "../../routeMarks";
import { nestedFailure } from "../classify";
import type { GqlCtx, GqlResult } from "../context";
import { GqlSchemaError } from "../errors";
import { mapGqlPostNodes } from "../mappers/post";
import { mapGqlSearchUser } from "../mappers/searchUser";
import type { GqlOpName } from "../operations";
import { POST_FRAGMENT_VARIABLES, PRODUCT_SURFACE, searchSort } from "../vars";

/**
 * Search through Reddit's app GraphQL (after Hydra's api/gql/Search.ts):
 * posts with SearchPosts and people with SearchPeople. Community search
 * pages the same way and lives in community.ts.
 *
 * Every search list pages by offset: the endCursor is base64 of the last
 * item's index ("MjQ=" is 24). That means nothing to the JSON hosts or the
 * search page, whose rankings differ anyway, so a search cursor is `g:` and
 * stays on the app API.
 */

/** Results per page when the caller doesn't say, as on the JSON route. */
export const SEARCH_PAGE_SIZE = 25;
/** Pages to read past when every item on one was dropped (after Hydra's Paging.ts). */
const MAX_PAGES = 5;
/** The sorts that take a time window. Reddit's own menu offers none with HOT or NEW. */
const TIMED_SORTS = new Set(["RELEVANCE", "TOP", "COMMENTS"]);

export interface SearchConnection {
  edges: { node: any }[];
  pageInfo: { endCursor?: string | null; hasNextPage?: boolean | null };
}

/**
 * `data.search.general[list]`, or the error its absence means. Like a
 * feed's elements, a null list is never an empty result: it's a failure
 * nested under `search`, or a shape Janus doesn't know.
 */
export function searchConnection(
  op: GqlOpName,
  result: GqlResult<any>,
  list: "posts" | "authors" | "communities",
): SearchConnection {
  const conn = result.data?.search?.general?.[list];
  if (conn && typeof conn === "object")
    return {
      edges: Array.isArray(conn.edges) ? conn.edges : [],
      pageInfo: conn.pageInfo ?? {},
    };
  throw (
    nestedFailure(op, result.errors, ["search", "general"]) ??
    new GqlSchemaError(op, "no_data", { errors: result.errors })
  );
}

/**
 * The `afterCursor` a search continues from: a `g:` cursor's offset. Any
 * other cursor is another route's position in another ranking, so nothing
 * is sent.
 */
export function searchAfter(cursor?: ParsedCursor): string | undefined {
  if (!cursor) return undefined;
  if (cursor.tag === "g") return cursor.value;
  throw preflight(
    new ParseError("Reddit's app API can't continue this search."),
  );
}

/**
 * One page of a search list from `after`. The next cursor is handed out
 * only while Reddit says there's more. A page whose items were all dropped
 * (removed posts, ads, nodes that aren't users) is read past, up to 5
 * pages, because an empty page is the end of the list to the UI.
 */
export async function searchPages<T>(
  after: string | undefined,
  page: (
    after?: string,
  ) => Promise<{ items: T[]; pageInfo: SearchConnection["pageInfo"] }>,
): Promise<Page<T>> {
  let cursor = after;
  for (let n = 0; n < MAX_PAGES; n++) {
    const { items, pageInfo } = await page(cursor);
    const next =
      pageInfo.hasNextPage && pageInfo.endCursor
        ? pageInfo.endCursor
        : undefined;
    if (items.length)
      return { items, nextCursor: next ? tagCursor("g", next) : undefined };
    if (!next) break;
    cursor = next;
  }
  return { items: [] };
}

/**
 * SearchPosts' variables: the post fragment's flags (so results come back
 * shaped like PostsByIds' posts), the query, and the sort as Reddit's enum.
 * Filters are sent only when there is one:
 *  - `time_range`, lower case, with the sorts that take a window, and never
 *    "all" (Reddit's default);
 *  - `subreddit_names` for a community search, except r/all and r/popular,
 *    which Reddit would take literally and find nothing in.
 */
export function searchPostsVariables(
  q: string,
  o: {
    sort?: string;
    timeWindow?: string;
    communityName?: string;
    after?: string;
    limit?: number;
  },
): Record<string, unknown> {
  const sort = searchSort(o.sort);
  const time = o.timeWindow?.toLowerCase();
  const sub = o.communityName;
  const filters = [
    ...(time && time !== "all" && TIMED_SORTS.has(sort)
      ? [{ key: "time_range", value: time }]
      : []),
    ...(sub && !/^(all|popular)$/i.test(sub)
      ? [{ key: "subreddit_names", value: sub }]
      : []),
  ];
  return {
    ...POST_FRAGMENT_VARIABLES,
    query: q,
    productSurface: PRODUCT_SURFACE,
    pageSize: o.limit ?? SEARCH_PAGE_SIZE,
    sort,
    ...(filters.length > 0 && { filters }),
    ...(o.after && { afterCursor: o.after }),
  };
}

/**
 * Posts matching `q`, optionally in one community. These are full posts
 * (the same fragment as PostsByIds), so unlike the search page's they're
 * not partial. Guests get SFW results only; Reddit drops an `nsfw` filter.
 */
export async function gqlSearchPosts(
  ctx: GqlCtx,
  q: string,
  o: {
    sort?: string;
    timeWindow?: string;
    communityName?: string;
    cursor?: ParsedCursor;
    limit?: number;
  },
): Promise<Page<Post>> {
  const query = q.trim();
  if (!query) return { items: [] };
  const { sort, timeWindow, communityName, limit } = o;
  return searchPages(searchAfter(o.cursor), async (after) => {
    const vars = searchPostsVariables(query, {
      sort,
      timeWindow,
      communityName,
      after,
      limit,
    });
    const res = await ctx.run("SearchPosts", vars);
    const { edges, pageInfo } = searchConnection("SearchPosts", res, "posts");
    const posts = mapGqlPostNodes(edges.map((e) => e?.node));
    return { items: ctx.remember(posts), pageInfo };
  });
}

/**
 * Users matching `q`. Search has no user/comment karma split, and no
 * display name or bio (searchUser.ts).
 */
export async function gqlSearchUsers(
  ctx: GqlCtx,
  q: string,
  page: { cursor?: ParsedCursor; limit?: number },
): Promise<Page<User>> {
  const query = q.trim();
  if (!query) return { items: [] };
  return searchPages(searchAfter(page.cursor), async (after) => {
    const res = await ctx.run("SearchPeople", {
      query,
      productSurface: PRODUCT_SURFACE,
      pageSize: page.limit ?? SEARCH_PAGE_SIZE,
      ...(after && { afterCursor: after }),
    });
    const { edges, pageInfo } = searchConnection(
      "SearchPeople",
      res,
      "authors",
    );
    const users = edges
      .map((e) => e?.node)
      .filter((n) => n?.__typename === "Redditor" && n.name)
      .map(mapGqlSearchUser);
    return { items: users, pageInfo };
  });
}
