import type {
  AccountRestriction,
  UnreadCounts,
} from "../../../../core/adapter";
import { NotAuthenticatedError, ParseError } from "../../../../core/errors";
import type {
  Comment,
  Community,
  Multireddit,
  Notification,
} from "../../../../core/model";
import type { Page } from "../../../../core/pagination";
import { tagCursor, type ParsedCursor } from "../../cursor";
import { isPreflight, isRefused, preflight, refused } from "../../routeMarks";
import { nestedFailure } from "../classify";
import type { GqlCtx, GqlResult } from "../context";
import { GqlAuthError, GqlSchemaError, isGqlHashDead } from "../errors";
import {
  groupInboxNodes,
  mapGqlNotification,
  type InboxFilter,
  type InboxGroup,
} from "../mappers/notification";
import { mapGqlMultireddit, multiredditPath } from "../mappers/multireddit";
import { mapGqlSubscriptions } from "../mappers/subscription";
import { asFullname, parseGqlTimeMs } from "../mappers/shared";
import type { GqlOpName } from "../operations";
import { sduiElements } from "../sdui";
import {
  ACCOUNT_PREFS_VARIABLES,
  GET_ACCOUNT_VARIABLES,
  USER_SUBREDDITS_VARIABLES,
} from "../vars";
import { gqlCommentsByIds } from "./comments";
import { gqlPostsByIds } from "./posts";

/**
 * The signed-in account's own reads through Reddit's app GraphQL: who it
 * is, its subscriptions and multireddits, its inbox and unread count (after
 * Hydra's api/gql/User.ts, Subreddits.ts, Multireddit.ts, Inbox.ts and
 * AccountSettings.ts).
 *
 * Every op here needs a signed-in token, so the client refuses a guest
 * before sending. A session that has lapsed answers quietly instead: the
 * identity ops send `identity: null` with no error at all, and the inbox
 * NOT_AUTHENTICATED with nothing in it. Both read as "not signed in" here,
 * never as an empty list.
 */

/** The notification feed is mostly Reddit's suggestions, so pages are big (Hydra's size). */
const INBOX_PAGE_SIZE = 50;
/** Pages to read past when none of a page's notifications are replies or mentions. */
const MAX_INBOX_PAGES = 5;
/** A bound on paging the identity lists, so a cursor that never ends can't loop. */
const MAX_LIST_PAGES = 20;

const SESSION_EXPIRED = "Your Reddit session expired.";

const signedOut = (op: GqlOpName, message?: string) =>
  refused(new GqlAuthError(op, message));

const isAbort = (e: unknown, ctx: GqlCtx) =>
  (e as Error)?.name === "AbortError" || !!ctx.signal?.aborted;

/**
 * `data[root]` of a signed-in op, or the "not signed in" it means: a null
 * root (the classifier passes it through for the ops whose registry entry
 * doesn't say), or NOT_AUTHENTICATED in `errors` without what the read is
 * for (`has`). Beside the account's own data that code is about some other
 * field, one Janus doesn't read: taking it for the end of the session would
 * sign the account out (Hydra takes the data).
 */
function signedInRoot(
  op: GqlOpName,
  result: GqlResult<any>,
  root: string,
  has: (value: any) => boolean,
) {
  const value = result.data?.[root];
  if (
    value == null ||
    (!has(value) &&
      result.errors.some((e) => e.extensions?.code === "NOT_AUTHENTICATED"))
  )
    throw signedOut(op);
  return value;
}

/** Throws what Reddit said about a null list of `identity`, if it did. */
function throwIfFailed(op: GqlOpName, result: GqlResult<any>, list: string) {
  const error = nestedFailure(op, result.errors, ["identity", list]);
  if (error) throw error;
}

// ── Account ─────────────────────────────────────────────────────────────────

/**
 * Who the web session is, for restore and completeLogin. They run while the
 * adapter is still the guest, so the op asks for a signed-in token
 * regardless (`expectUser`). A session Reddit no longer takes says so in
 * restore's words. `accountId` is the `t2_` fullname, empty should Reddit
 * leave the id out (Hydra doesn't rely on it either).
 */
export async function gqlAccount(ctx: GqlCtx): Promise<{
  username: string;
  isLoggedIn: true;
  accountId: string;
  restriction?: AccountRestriction;
}> {
  let identity: any;
  try {
    const res = await ctx.run("GetAccount", GET_ACCOUNT_VARIABLES, {
      expectUser: true,
    });
    identity = signedInRoot(
      "GetAccount",
      res,
      "identity",
      (i) => !!i.redditor?.name,
    );
  } catch (e) {
    // A refusal that went out (a null identity, a 401) means the session
    // is gone. A preflight (no token to send) already says why.
    if (e instanceof NotAuthenticatedError && !isPreflight(e))
      throw signedOut("GetAccount", SESSION_EXPIRED);
    throw e;
  }
  const redditor = identity.redditor;
  if (typeof redditor?.name !== "string" || !redditor.name)
    throw new GqlSchemaError("GetAccount", "no_data");
  return {
    username: redditor.name,
    isLoggedIn: true,
    accountId:
      typeof redditor.id === "string" && redditor.id
        ? asFullname("t2_", redditor.id)
        : "",
    restriction: restrictionOf(identity),
  };
}

/**
 * Why the account's writes would all be refused, if they would (after
 * Hydra's getRestriction). Reddit reports a lock as a permanent suspension
 * too, so the lock is asked first: it's the one the user can lift.
 */
function restrictionOf(identity: any): AccountRestriction | undefined {
  if (identity.isForcePasswordReset === true) return { kind: "locked" };
  if (identity.isSuspended !== true) return undefined;
  const until = parseGqlTimeMs(identity.suspensionExpiresAt);
  return { kind: "suspended", ...(until ? { until } : null) };
}

/** What Reddit hides from this account (its NSFW preferences); unknown fields are undefined. */
export interface GqlAccountPreferences {
  nsfwContentShown?: boolean;
  nsfwSearchEnabled?: boolean;
  nsfwMediaBlocked?: boolean;
}

/**
 * The account's NSFW preferences. App API feeds and search leave out NSFW
 * posts and communities silently for an account with them off, so this is
 * what explains a feed with fewer posts than the JSON route's. Janus only
 * reads it: changing an account setting unasked is not its call.
 */
export async function gqlAccountPreferences(
  ctx: GqlCtx,
): Promise<GqlAccountPreferences> {
  const res = await ctx.run("GetAccountPreferences", ACCOUNT_PREFS_VARIABLES);
  const prefs = signedInRoot(
    "GetAccountPreferences",
    res,
    "identity",
    (i) => !!i.preferences,
  ).preferences;
  const flag = (v: unknown) => (typeof v === "boolean" ? v : undefined);
  return {
    nsfwContentShown: flag(prefs?.isNsfwContentShown),
    nsfwSearchEnabled: flag(prefs?.isNsfwSearchEnabled),
    nsfwMediaBlocked: flag(prefs?.isNsfwMediaBlocked),
  };
}

// ── Subscriptions and multireddits ──────────────────────────────────────────

type ListName = "subscribed" | "moderated" | "followed";
/** A list's cursor: null for its first page, false once it's complete. */
type ListCursors = Record<ListName, string | null | false>;

/**
 * UserSubreddits' variables for the lists not yet complete. The first call
 * is the app's own: every list, 5000 each, which in practice is all of them.
 */
export function userSubredditsVariables(
  cursors: ListCursors,
): Record<string, unknown> {
  return {
    ...USER_SUBREDDITS_VARIABLES,
    fetchSubscribed: cursors.subscribed !== false,
    subscribedAfter: cursors.subscribed || null,
    fetchFollowed: cursors.followed !== false,
    followedAfter: cursors.followed || null,
    fetchModerated: cursors.moderated !== false,
    moderatedAfter: cursors.moderated || null,
  };
}

/**
 * The account's subscribed communities and followed users, sorted by name.
 * Each list pages on its own (after Hydra's getSubreddits).
 */
export async function gqlSubscriptions(ctx: GqlCtx): Promise<Community[]> {
  const edges: Record<ListName, unknown[]> = {
    subscribed: [],
    moderated: [],
    followed: [],
  };
  const cursors: ListCursors = {
    subscribed: null,
    moderated: null,
    followed: null,
  };
  const names = Object.keys(cursors) as ListName[];
  for (
    let n = 0;
    n < MAX_LIST_PAGES && names.some((l) => cursors[l] !== false);
    n++
  ) {
    const res = await ctx.run(
      "UserSubreddits",
      userSubredditsVariables(cursors),
    );
    const identity = signedInRoot(
      "UserSubreddits",
      res,
      "identity",
      (i) => !!i.subscribedSubredditInfos,
    );
    // The moderated and followed lists are extras. The subscriptions
    // themselves failing is a failure, never an account with none.
    if (cursors.subscribed !== false && !identity.subscribedSubredditInfos)
      throwIfFailed("UserSubreddits", res, "subscribedSubredditInfos");
    const lists: Record<ListName, any> = {
      subscribed: identity.subscribedSubredditInfos,
      moderated: identity.redditor?.moderatedSubreddits,
      followed: identity.followedRedditorsInfo,
    };
    for (const l of names) {
      if (cursors[l] === false) continue;
      const list = lists[l];
      if (Array.isArray(list?.edges)) edges[l].push(...list.edges);
      const next = list?.pageInfo?.hasNextPage && list.pageInfo.endCursor;
      cursors[l] = typeof next === "string" && next ? next : false;
    }
  }
  return mapGqlSubscriptions({
    subscribedSubredditInfos: { edges: edges.subscribed },
    redditor: { moderatedSubreddits: { edges: edges.moderated } },
    followedRedditorsInfo: { edges: edges.followed },
  });
}

/**
 * The multireddits the account made (not ones it follows), as the JSON
 * route's /api/multi/mine lists them. Right after an add or remove, Reddit
 * can still send the old list, so writes update local state instead of
 * reading this again.
 */
export async function gqlMultireddits(ctx: GqlCtx): Promise<Multireddit[]> {
  const out: Multireddit[] = [];
  let after: string | null = null;
  for (let n = 0; n < MAX_LIST_PAGES; n++) {
    const res: GqlResult<any> = await ctx.run("MyAuthoredMultireddits", {
      withSubreddits: true,
      after,
    });
    const page: any = signedInRoot(
      "MyAuthoredMultireddits",
      res,
      "identity",
      (i) => !!i.authoredMultireddits,
    ).authoredMultireddits;
    if (!page)
      throwIfFailed("MyAuthoredMultireddits", res, "authoredMultireddits");
    // A multireddit without a path couldn't be opened or written to.
    for (const edge of page?.edges ?? [])
      if (multiredditPath(edge?.node?.path))
        out.push(mapGqlMultireddit(edge.node));
    const next: unknown =
      page?.pageInfo?.hasNextPage && page.pageInfo.endCursor;
    if (typeof next !== "string" || !next) break;
    after = next;
  }
  return out;
}

// ── Inbox ───────────────────────────────────────────────────────────────────

const INBOX = "GetInboxNotificationFeedV2";

/** GetInboxNotificationFeedV2's variables: page 1, or the page after `after`. */
export function inboxVariables(after?: string): Record<string, unknown> {
  return {
    pageSize: INBOX_PAGE_SIZE,
    includeAnnouncement: false,
    ...(after && { after }),
  };
}

/** One page of the notification feed. */
async function inboxPage(ctx: GqlCtx, after?: string) {
  const res = await ctx.run(INBOX, inboxVariables(after));
  signedInRoot(
    INBOX,
    res,
    "notificationInboxV2",
    (i) => !!i.elements?.edges?.length,
  );
  const { edges, pageInfo } = sduiElements(INBOX, res, "notificationInboxV2");
  const endCursor =
    typeof pageInfo.endCursor === "string" && pageInfo.endCursor
      ? pageInfo.endCursor
      : undefined;
  return {
    nodes: edges.map((e) => e?.node),
    next: pageInfo.hasNextPage !== false ? endCursor : undefined,
  };
}

const readState = (ctx: GqlCtx) => ({
  ids: ctx.cache.inboxRead,
  allReadAt: ctx.cache.inboxAllReadAt,
});

/** A LiveCommentsByIds failure that leaves the rows to the notifications' own text. */
const commentsBroken = (e: unknown) =>
  isGqlHashDead(e) || (e instanceof GqlSchemaError && isRefused(e));

/**
 * The replies themselves, one per group (null where Reddit has none). If
 * LiveCommentsByIds itself is broken (its hash retired, or Reddit refusing
 * its variables), the rows fall back to the notifications' text rather
 * than losing the inbox.
 */
async function inboxComments(
  ctx: GqlCtx,
  groups: InboxGroup[],
): Promise<(Comment | null)[]> {
  try {
    return await gqlCommentsByIds(
      ctx,
      groups.map((g) => g.commentId),
    );
  } catch (e) {
    if (!commentsBroken(e)) throw e;
    ctx.event({
      kind: "op",
      op: "LiveCommentsByIds",
      outcome: "partial_data",
      code: "inbox",
    });
    return groups.map(() => null);
  }
}

/**
 * The titles of the posts a mention is on: a mention doesn't carry it.
 * Optional, so skipped when the app API's window runs low, and a failure
 * leaves the rows with the JSON inbox's subject instead.
 */
async function postTitles(
  ctx: GqlCtx,
  groups: InboxGroup[],
): Promise<Map<string, string>> {
  const ids = [
    ...new Set(
      groups
        .filter((g) => !g.postTitle && g.postId)
        .map((g) => g.postId as string),
    ),
  ];
  const titles = new Map<string, string>();
  if (!ids.length || ctx.budgetLow()) return titles;
  try {
    const posts = await gqlPostsByIds(ctx, ids);
    ids.forEach((id, i) => {
      const title = posts[i]?.title;
      if (title) titles.set(id, title);
    });
  } catch (e) {
    if (isAbort(e, ctx)) throw e;
  }
  return titles;
}

/**
 * The inbox's replies and mentions, a page of notifications at a time (50,
 * whatever `limit` says: the filter decides how many rows that is). A page
 * with none is read past, up to 5 pages, since the UI takes an empty page
 * for the end. The cursor is `g:` + Reddit's endCursor: it means nothing to
 * any other route, whose rows have other ids.
 */
export async function gqlInbox(
  ctx: GqlCtx,
  filter: InboxFilter,
  page: { cursor?: ParsedCursor; limit?: number },
): Promise<Page<Notification>> {
  let after: string | undefined;
  if (page.cursor) {
    if (page.cursor.tag !== "g" || !page.cursor.value)
      throw preflight(new ParseError("Reddit's app API can't continue this."));
    after = page.cursor.value;
  }
  for (let n = 0; n < MAX_INBOX_PAGES; n++) {
    const { nodes, next } = await inboxPage(ctx, after);
    const groups = groupInboxNodes(nodes, readState(ctx), filter);
    if (groups.length || !next) {
      const [comments, titles] = await Promise.all([
        inboxComments(ctx, groups),
        postTitles(ctx, groups),
      ]);
      return {
        items: groups.map((g, i) =>
          mapGqlNotification(
            g,
            comments[i],
            g.postId ? titles.get(g.postId) : undefined,
          ),
        ),
        nextCursor: next ? tagCursor("g", next) : undefined,
      };
    }
    after = next;
  }
  return { items: [] };
}

/**
 * The unread badge: unread replies and mentions among the newest 50
 * notifications, one request (Hydra's count). So it stops at 50, where the
 * JSON route counted up to 100. The app API has no private messages, so
 * `messages` is always 0.
 */
export async function gqlUnreadCounts(ctx: GqlCtx): Promise<UnreadCounts> {
  const { nodes } = await inboxPage(ctx);
  const unread = groupInboxNodes(nodes, readState(ctx), "all").filter(
    (g) => !g.read,
  ).length;
  return { inbox: Math.min(unread, INBOX_PAGE_SIZE), messages: 0 };
}
