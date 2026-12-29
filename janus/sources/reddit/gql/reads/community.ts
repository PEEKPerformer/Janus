import { NotFoundError } from "../../../../core/errors";
import type { Community, CommunityRule } from "../../../../core/model";
import type { Page } from "../../../../core/pagination";
import { RequestDeferredError } from "../../../../core/requestBudget";
import type { ParsedCursor } from "../../cursor";
import { isFinal, preflight } from "../../routeMarks";
import type { GqlCtx, GqlSubredditInfo } from "../context";
import { isGqlHashDead } from "../errors";
import { mapGqlCommunity, mapGqlRules } from "../mappers/community";
import { gqlIcon } from "../mappers/shared";
import { sduiElements } from "../sdui";
import { PRODUCT_SURFACE } from "../vars";
import {
  gqlAccessError,
  gqlDenied,
  gqlSubredditId,
  gqlSubredditInfo,
} from "./lookup";
import {
  SEARCH_PAGE_SIZE,
  searchAfter,
  searchConnection,
  searchPages,
} from "./search";

/**
 * Communities through Reddit's app GraphQL: a community's about page and
 * rules, the icons for a screen's communities, community search and the
 * trending list (after Hydra's api/gql/SubredditAccess.ts,
 * SubredditDetails.ts and Search.ts).
 */

/** Icon lookups per call. gql-fed has no batch lookup: each name is a request. */
const MAX_ICON_NAMES = 10;
/** As many as JSON's /subreddits/popular?limit=25. */
const TRENDING_COUNT = 25;
/** The Explore group that is Reddit's "Most popular in <country>". */
const POPULAR = "popular_in_geo";

type RulesData = { subredditInfoById: { rules?: any[] | null } | null };
type SubredditRulesData = {
  subredditInfoByName: (GqlSubredditInfo & { rules?: any[] | null }) | null;
};

/** A community gql-fed doesn't know, said the way getCommunity says it. */
const communityNotFound = (e: unknown) =>
  e instanceof NotFoundError && !isFinal(e)
    ? new NotFoundError("Community not found.")
    : e;

/**
 * A community's about page. Its info is kept for the session, so the rules
 * and a feed opened next need no second lookup. A community Reddit doesn't
 * show throws what the JSON route throws (banned, private, quarantined,
 * gated).
 */
export async function gqlCommunity(
  ctx: GqlCtx,
  name: string,
): Promise<Community> {
  const info = await gqlSubredditInfo(ctx, name);
  const denied = gqlDenied(ctx, info, name);
  if (denied) throw denied;
  return mapGqlCommunity(info);
}

/**
 * Icons by lowercased name for a screen's communities: null for a community
 * with none, and nothing for one Reddit doesn't show (no such name, banned,
 * private), which the JSON route leaves out too.
 *
 * Each name costs a SubredditInfoByName (kept for the session), so this is
 * capped at 10 names, asked one at a time, and stops when the window runs
 * low: icons are optional. When nothing was answered yet, it fails instead
 * of returning nothing, so the runner can ask another route.
 */
export async function gqlCommunityIcons(
  ctx: GqlCtx,
  names: string[],
): Promise<Record<string, string | null>> {
  const wanted = [
    ...new Set(names.map((n) => n.toLowerCase()).filter(Boolean)),
  ].slice(0, MAX_ICON_NAMES);
  const icons: Record<string, string | null> = {};
  let answered = 0;
  for (const name of wanted) {
    // A name looked up earlier this session costs nothing.
    if (!ctx.cache.subredditInfo.has(name) && ctx.budgetLow()) {
      if (!answered) throw preflight(new RequestDeferredError());
      break;
    }
    let info: GqlSubredditInfo | null;
    try {
      info = await gqlSubredditInfo(ctx, name);
    } catch (e) {
      const aborted =
        ctx.signal?.aborted || (e as Error | null)?.name === "AbortError";
      if (!answered || aborted) throw e;
      // The ones answered so far are still worth showing.
      break;
    }
    answered++;
    if (info?.__typename === "Subreddit")
      icons[name] = gqlIcon(info.styles) ?? null;
  }
  return icons;
}

/**
 * A community's rules. GetRules has each rule's markdown but wants the t5
 * id, which comes from the community's info (usually cached by its about
 * page). When that document, or the info's, is retired, GetSubredditRules
 * asks by name for the HTML alone. It isn't a client-level backup because
 * its variables and shape differ.
 */
export async function gqlRules(
  ctx: GqlCtx,
  name: string,
): Promise<CommunityRule[]> {
  try {
    return await rulesById(ctx, name);
  } catch (e) {
    if (!isGqlHashDead(e)) throw e;
  }
  ctx.event({
    kind: "op",
    op: "GetRules",
    outcome: "backup_used",
    code: "GetSubredditRules",
  });
  const res = await ctx
    .run<SubredditRulesData>("GetSubredditRules", { name })
    .catch((e) => {
      throw communityNotFound(e);
    });
  const info = res.data.subredditInfoByName;
  if (info?.__typename !== "Subreddit")
    throw (
      gqlAccessError(info, name) ?? new NotFoundError("Community not found.")
    );
  return mapGqlRules(info.rules ?? [], "GetSubredditRules");
}

/** GetRules, by the t5 id. Access errors come from the info lookup. */
async function rulesById(ctx: GqlCtx, name: string): Promise<CommunityRule[]> {
  const subredditId = await gqlSubredditId(ctx, name);
  const res = await ctx
    .run<RulesData>("GetRules", { subredditId })
    .catch((e) => {
      throw communityNotFound(e);
    });
  return mapGqlRules(res.data.subredditInfoById?.rules ?? [], "GetRules");
}

/**
 * Communities to discover, from the Explore feed's carousels: Reddit's
 * "Most popular in <country>" first, in its order (the nearest thing to
 * JSON's /subreddits/popular), then the other groups round-robin so each
 * shows up near the top, without repeats, 25 in all. Subscribed ones stay
 * in, marked: onboarding asks only when there are few subscriptions.
 *
 * The groups are personalised and rotate between calls.
 */
export async function gqlTrending(ctx: GqlCtx): Promise<Community[]> {
  const res = await ctx.run("ExploreFeedSdui", {
    includeCarouselRecommendations: true,
  });
  const { edges } = sduiElements("ExploreFeedSdui", res, "exploreFeedV1");
  const groups: any[][] = edges
    .map((e) => e?.node?.communityRecommendations)
    .filter(Array.isArray);
  const isPopular = (r: any) => r?.recommendationSource === POPULAR;
  const others = groups.map((g) => g.filter((r) => !isPopular(r)));

  const picked = new Map<string, Community>();
  const add = (r: any) => {
    const sub = r?.subreddit;
    if (!sub?.name || picked.size >= TRENDING_COUNT) return;
    const key = String(sub.name).toLowerCase();
    if (!picked.has(key)) picked.set(key, mapGqlCommunity(sub));
  };
  groups.flat().filter(isPopular).forEach(add);
  for (let i = 0; picked.size < TRENDING_COUNT; i++) {
    const round = others.map((g) => g[i]).filter(Boolean);
    if (!round.length) break;
    round.forEach(add);
  }
  return [...picked.values()];
}

/**
 * Communities matching `q` (an "r/" in front is ignored). SearchCommunities
 * answers; when its hash is retired the client asks Hydra's community
 * picker with the same variables, so they carry both documents' paging
 * names. The picker ranks differently, and has no title or subscription
 * state.
 */
export async function gqlSearchCommunities(
  ctx: GqlCtx,
  q: string,
  page: { cursor?: ParsedCursor; limit?: number },
): Promise<Page<Community>> {
  const query = q.trim().replace(/^\/?r\//i, "");
  if (!query) return { items: [] };
  const size = page.limit ?? SEARCH_PAGE_SIZE;
  return searchPages(searchAfter(page.cursor), async (after) => {
    const res = await ctx.run("SearchCommunities", {
      query,
      productSurface: PRODUCT_SURFACE,
      pageSize: size,
      first: size,
      ...(after && { afterCursor: after, after }),
    });
    const { edges, pageInfo } = searchConnection(
      "SearchCommunities",
      res,
      "communities",
    );
    const communities = edges
      .map((e) => e?.node)
      .filter((n) => n?.__typename === "Subreddit" && n.name)
      .map(mapGqlCommunity);
    return { items: communities, pageInfo };
  });
}
