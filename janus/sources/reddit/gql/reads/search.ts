import { ParseError } from "../../../../core/errors";
import { parseId } from "../../../../core/ids";
import type { Comment, Post, User } from "../../../../core/model";
import type { Page } from "../../../../core/pagination";
import { tagCursor, type ParsedCursor } from "../../cursor";
import { finalAnswer, preflight } from "../../routeMarks";
import { nestedFailure } from "../classify";
import type { GqlCtx, GqlResult } from "../context";
import { GqlAuthError, GqlForbiddenError, GqlSchemaError } from "../errors";
import { mapGqlPostNodes } from "../mappers/post";
import { mapGqlSearchUser } from "../mappers/searchUser";
import type { GqlOpName } from "../operations";
import { POST_FRAGMENT_VARIABLES, PRODUCT_SURFACE, searchSort } from "../vars";
import { gqlCommentsByIds } from "./comments";
import { gqlPostsByIds } from "./posts";

/**
 * Search through Reddit's app GraphQL (after Hydra's api/gql/Search.ts):
 * posts with SearchPosts, comments with SearchComments and people with
 * SearchPeople. Community search pages the same way and lives in
 * community.ts.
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
  list: "posts" | "comments" | "authors" | "communities",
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
 *    which Reddit would take literally and find nothing in. Several (a
 *    multireddit's) are separated by commas alone: Reddit drops a name that
 *    follows a space.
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
 * Which thread each comment is on: its title, whether it's NSFW, and its
 * community with the icon and NSFW flag a comment comes without. A thread
 * that can't be looked up counts as NSFW, since those were asked for too, and
 * the comment is otherwise left as it is.
 */
async function nameThreads(ctx: GqlCtx, comments: Comment[]): Promise<void> {
  const ids = [...new Set(comments.map((c) => parseId(c.postId).nativeId))];
  if (!ids.length) return;
  for (const c of comments)
    if (c.context) c.context = { ...c.context, postNSFW: true };
  try {
    const posts = await gqlPostsByIds(ctx, ids);
    const byId = new Map(ids.map((id, i) => [id, posts[i]]));
    for (const c of comments) {
      const post = byId.get(parseId(c.postId).nativeId);
      if (post)
        c.context = {
          community: post.community,
          postTitle: post.title,
          postNSFW: post.isNSFW,
        };
    }
  } catch (e) {
    if ((e as Error)?.name === "AbortError" || ctx.signal?.aborted) throw e;
  }
}

/**
 * Comments matching `q`, across Reddit. Hydra asks this of one post at a
 * time (a `post_ids` filter); without one it's the whole site. Results have
 * no permalink or vote, so the comments themselves come from
 * LiveCommentsByIds, in the order found.
 *
 * Reddit leaves NSFW threads out unless asked for them, so like Hydra this
 * asks for every account, and Hide NSFW is the UI's to apply. Only the thread
 * says it's NSFW, though: when the app API's window runs low the threads
 * aren't looked up, and then NSFW ones aren't asked for either.
 *
 * Nothing else searches comments, so Reddit's refusal is the last word on it,
 * not a reason for post search to avoid the app API: a document it won't
 * take, a 200 with no list in it, or an account it won't answer, whichever
 * request it came to.
 */
export async function gqlSearchComments(
  ctx: GqlCtx,
  q: string,
  page: { cursor?: ParsedCursor; limit?: number },
): Promise<Page<Comment>> {
  const query = q.trim();
  if (!query) return { items: [] };
  return searchPages(searchAfter(page.cursor), async (after) => {
    const op = "SearchComments";
    const lookUp = !ctx.budgetLow();
    const res = await ctx.run(op, {
      query,
      productSurface: PRODUCT_SURFACE,
      pageSize: page.limit ?? SEARCH_PAGE_SIZE,
      ...(lookUp && { filters: [{ key: "nsfw", value: "1" }] }),
      ...(after && { afterCursor: after }),
    });
    const { edges, pageInfo } = searchConnection(op, res, "comments");
    const ids = edges
      .map((e) => e?.node?.id)
      .filter((id): id is string => typeof id === "string");
    const found = await gqlCommentsByIds(ctx, ids);
    // A comment on its own always says where it is; one that can't is gone.
    const items = found.filter((c): c is Comment => c !== null);
    if (lookUp) await nameThreads(ctx, items);
    return { items, pageInfo };
  }).catch((e) => {
    const refusal =
      e instanceof GqlSchemaError ||
      e instanceof GqlAuthError ||
      e instanceof GqlForbiddenError;
    throw refusal ? finalAnswer(e) : e;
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
