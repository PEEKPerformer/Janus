import type { FeedQuery } from "../../../../core/adapter";
import {
  ForbiddenError,
  NotFoundError,
  ParseError,
} from "../../../../core/errors";
import { parseId } from "../../../../core/ids";
import type { Post } from "../../../../core/model";
import type { Page } from "../../../../core/pagination";
import { b64encode, gqlAfter, type ParsedCursor } from "../../cursor";
import { finalAnswer, isRefused, preflight } from "../../routeMarks";
import type { GqlCtx } from "../context";
import { GqlSchemaError, isGqlHashDead } from "../errors";
import { partialPostFromCellGroup } from "../mappers/cells";
import { FEED_OPS } from "../ops/feeds";
import { sduiElements, sduiPostIds } from "../sdui";
import { feedSort, feedTime } from "../vars";
import { gqlDenied, gqlSubredditInfo } from "./lookup";
import { gqlPostsByIds } from "./posts";
import { gqlAccountPreferences } from "./signedIn";

/**
 * Post feeds (home, popular, a subreddit, a multireddit) from Reddit's app
 * GraphQL. Like the app, each page is two requests: a *FeedSdui query
 * for the page's post ids, then PostsByIds for the posts (after Hydra's
 * api/gql/Posts.ts).
 *
 * Reddit picks the page size (7 posts on the first page, 25 after), so
 * `limit` is ignored. The cursor Janus hands out is the page's last post
 * fullname, the same value JSON's `after` takes; the app API wants it
 * base64-encoded, so a feed can move between the two mid-scroll.
 */

type FeedOp = Exclude<keyof typeof FEED_OPS, "PostsByIds">;

export interface FeedOperation {
  op: FeedOp;
  vars: Record<string, unknown>;
  /** The data field holding the feed's `elements`. */
  root: string;
  /** A subreddit feed's subreddit, for explaining an empty first page. */
  sub?: string;
}

const LISTINGS: Record<string, FeedOp> = {
  home: "HomeFeedSdui",
  popular: "PopularFeedSdui",
};

/**
 * Home is the communities you joined. Accounts in Reddit's For You /
 * Following split get For You unless asked, which mixes in ones you didn't
 * (after Hydra fbe639c).
 */
const HOME_VARIABLES = { feedContextInput: { homeVariant: "FOLLOWING" } };

/** A first page under this many posts takes the second page along. */
const TOP_UP_BELOW = 10;
/** Pages to read past before calling a feed of unshowable posts ended. */
const MAX_PAGES = 5;

/**
 * The feed query for a FeedQuery, without its cursor. Undefined when the
 * app has no such feed: r/all is gone from it, and a combined feed
 * (`pics+aww`) fails there like a subreddit that doesn't exist.
 */
export function feedOperation(query: FeedQuery): FeedOperation | undefined {
  // Hot by default everywhere, as on the JSON route (Hydra's home is Best).
  const time = feedTime(query.sort, query.timeWindow);
  const sorted = { sort: feedSort(query.sort), ...(time && { time }) };
  const of = (op: FeedOp, vars: object = {}, sub?: string) => ({
    op,
    vars: { ...vars, ...sorted },
    root: FEED_OPS[op].root,
    ...(sub !== undefined && { sub }),
  });
  if (query.multiId)
    return of("CustomFeedSdui", {
      path: `/${parseId(query.multiId).nativeId}`,
    });
  if (query.communityId) {
    const name = parseId(query.communityId).nativeId;
    if (/^popular$/i.test(name)) return of("PopularFeedSdui");
    if (/^all$/i.test(name) || name.includes("+")) return undefined;
    return of("SubredditFeedSdui", { subredditName: name }, name);
  }
  const listing = LISTINGS[(query.listingType ?? "popular").toLowerCase()];
  if (!listing) return undefined;
  return of(listing, listing === "HomeFeedSdui" ? HOME_VARIABLES : {});
}

/** A PostsByIds failure that leaves the posts to the feed's cells. */
const postsByIdsBroken = (e: unknown) =>
  isGqlHashDead(e) || (e instanceof GqlSchemaError && isRefused(e));

/**
 * The posts for one page's ids. If PostsByIds itself is broken (its hash
 * retired or switched off, or Reddit refusing its variables) while the
 * feed answers, the rows are built from the feed's cells instead, marked
 * partial, rather than losing the feed.
 */
async function hydrate(
  ctx: GqlCtx,
  ids: string[],
  edges: { node: any }[],
  sub?: string,
): Promise<Post[]> {
  try {
    const posts = await gqlPostsByIds(ctx, ids);
    return posts.filter((p): p is Post => p !== null);
  } catch (e) {
    if (!postsByIdsBroken(e)) throw e;
    ctx.event({
      kind: "op",
      op: "PostsByIds",
      outcome: "partial_data",
      code: "cells",
    });
    const groups = new Map(
      edges.map((edge) => [edge?.node?.groupId, edge?.node]),
    );
    return ctx.remember(
      ids
        .map((id) => partialPostFromCellGroup(groups.get(id), sub))
        .filter((p): p is Post => p !== undefined),
    );
  }
}

/**
 * Whether the account's own settings hide NSFW posts. The app API leaves
 * them out without a word, so an NSFW community's feed is just empty.
 */
async function hidesNsfw(ctx: GqlCtx): Promise<boolean> {
  if (ctx.account().isGuest) return false;
  const prefs = await gqlAccountPreferences(ctx).catch(() => undefined);
  return prefs?.nsfwContentShown === false;
}

/** Said, not changed: an account setting is the user's to turn on. */
const nsfwHidden = (sub: string) =>
  finalAnswer(
    new ForbiddenError("This account hides NSFW communities.", {
      title: "Hidden by your Reddit settings",
      detail: `r/${sub} is NSFW, and this account has “Show mature content” off. Turn it on at reddit.com, then try again.`,
      link: {
        label: "Open Reddit settings",
        url: "https://www.reddit.com/settings/preferences",
      },
    }),
  );

/**
 * One page of a feed. Page 1 of a subreddit that comes back empty is
 * explained the way the JSON route explains it (banned, private,
 * quarantined), or by an account that hides NSFW; a short page 1 brings page 2 along; a page of nothing but
 * unavailable posts is read past, up to 5 pages.
 */
export async function gqlFeed(
  ctx: GqlCtx,
  query: FeedQuery,
  page: { cursor?: ParsedCursor; limit?: number },
): Promise<Page<Post>> {
  const feed = feedOperation(query);
  if (!feed)
    throw preflight(new ParseError("Reddit's app has no feed like this."));
  let after: string | undefined;
  if (page.cursor) {
    after = gqlAfter(page.cursor);
    if (after === undefined)
      throw preflight(new ParseError("Reddit's app API can't continue this."));
  }

  const feedPage = async (cursor?: string) => {
    const vars = cursor ? { ...feed.vars, after: cursor } : feed.vars;
    try {
      const res = await ctx.run(feed.op, vars);
      const { edges, pageInfo } = sduiElements(feed.op, res, feed.root);
      return { edges, ids: sduiPostIds(edges), more: !!pageInfo.endCursor };
    } catch (e) {
      if (feed.sub && e instanceof NotFoundError)
        throw new NotFoundError("Community not found.");
      throw e;
    }
  };

  for (let n = 0; n < MAX_PAGES; n++) {
    const first = !page.cursor && n === 0;
    const fetched = await feedPage(after);
    let { edges, ids } = fetched;
    // Whether Reddit has a page after the last one read (a top-up's, when
    // one was taken along).
    let more = fetched.more;
    if (!ids.length) {
      // A banned, private or quarantined subreddit's feed comes back empty
      // (a banned one with only its sort bar). Only the subreddit's own
      // status says which, and the JSON route throws for each.
      if (first && feed.sub) {
        const info = await gqlSubredditInfo(ctx, feed.sub);
        const denied = gqlDenied(ctx, info, feed.sub);
        if (denied) throw denied;
        if (info?.isNsfw && (await hidesNsfw(ctx))) throw nsfwHidden(feed.sub);
      }
      return { items: [] };
    }
    // A first page of 6 or 7 posts would have the UI asking for the next
    // one at once, so ask now and hydrate both pages together.
    if (
      first &&
      ids.length < TOP_UP_BELOW &&
      fetched.more &&
      !ctx.budgetLow()
    ) {
      try {
        const next = await feedPage(b64encode(ids[ids.length - 1]));
        edges = [...edges, ...next.edges];
        ids = [...new Set([...ids, ...next.ids])];
        more = next.more;
      } catch {
        // Optional: the first page alone is still an answer.
      }
    }
    const posts = await hydrate(ctx, ids, edges, feed.sub);
    // The cursor is the last id, not the endCursor: they're the same on
    // every page with posts, and a banned feed's endCursor is "sortcell".
    // A page without an endCursor is Reddit saying the feed ends there.
    const last = ids[ids.length - 1];
    if (posts.length)
      return { items: posts, ...(more && { nextCursor: last }) };
    // Every id on the page was unavailable or an ad: read on rather than
    // hand back an empty page, which the UI takes for the end, unless
    // this was the end.
    if (!more) return { items: [] };
    after = b64encode(last);
  }
  return { items: [] };
}
