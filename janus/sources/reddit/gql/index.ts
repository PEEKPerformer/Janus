import type { AccountRef } from "../../../core/adapter";
import type { HealthOp, RouteEvent } from "../routes";
import type { GqlClient } from "./client";
import type { GqlEvent } from "./context";
import type { GqlOpName } from "./operations";
import {
  gqlComments,
  gqlCommentsByIds,
  gqlConversation,
  gqlMoreComments,
} from "./reads/comments";
import {
  gqlCommunity,
  gqlCommunityIcons,
  gqlRules,
  gqlSearchCommunities,
  gqlTrending,
} from "./reads/community";
import { gqlPostRequirements } from "./reads/composer";
import { gqlFeed } from "./reads/feeds";
import { gqlPostFlairs } from "./reads/flairs";
import { gqlSubredditId } from "./reads/lookup";
import { gqlPost, gqlPostsByIds } from "./reads/posts";
import {
  gqlSearchComments,
  gqlSearchPosts,
  gqlSearchUsers,
} from "./reads/search";
import {
  gqlAccount,
  gqlAccountPreferences,
  gqlInbox,
  gqlMultireddits,
  gqlSubscriptions,
  gqlUnreadCounts,
  inboxVariables,
  userSubredditsVariables,
} from "./reads/signedIn";
import {
  gqlOwnPosts,
  gqlUser,
  gqlUserContent,
  upvotedVariables,
} from "./reads/users";
import { createGqlRuntime, type GqlRuntime } from "./runtime";
import { ACCOUNT_PREFS_VARIABLES, GET_ACCOUNT_VARIABLES } from "./vars";
import {
  gqlAddToMulti,
  gqlBlock,
  gqlMarkAllRead,
  gqlMarkRead,
  gqlOptIn,
  gqlSubscribe,
} from "./writes/account";
import {
  gqlCreateComment,
  gqlDelete,
  gqlEdit,
  gqlReport,
  gqlSetNsfw,
  gqlSubmitPost,
  gqlUploadLease,
} from "./writes/content";
import { gqlSave, gqlVote } from "./writes/votes";

/**
 * Reddit's app GraphQL as one route the adapter holds: the runtime (token,
 * rate window, client, session caches) plus every read and write, each a
 * free function over a GqlCtx. The adapter only builds plans
 * (reddit-adapter.ts); what each read sends and how it maps lives in the
 * area files under reads/ and writes/.
 */

/** What the app (index.ts) supplies: the parts that need React Native. */
export interface GqlRouteDeps {
  /** CookieManager.clearByName, else an expired overwrite on .reddit.com. */
  clearWebCookie(name: string): Promise<void>;
  /**
   * The hidden browser's own POST /svc/shreddit/token, signed in only: the
   * last way to get a token. The token checks still apply to what it gets.
   */
  browserMint?: () => Promise<string | undefined>;
  now?: () => number;
  /** Tests: a client with its own token manager and window. */
  client?: GqlClient;
}

export const GQL_READS = {
  feed: gqlFeed,
  post: gqlPost,
  postsByIds: gqlPostsByIds,
  comments: gqlComments,
  moreComments: gqlMoreComments,
  conversation: gqlConversation,
  commentsByIds: gqlCommentsByIds,
  community: gqlCommunity,
  communityIcons: gqlCommunityIcons,
  rules: gqlRules,
  trending: gqlTrending,
  searchCommunities: gqlSearchCommunities,
  searchPosts: gqlSearchPosts,
  searchComments: gqlSearchComments,
  searchUsers: gqlSearchUsers,
  user: gqlUser,
  userContent: gqlUserContent,
  ownPosts: gqlOwnPosts,
  account: gqlAccount,
  accountPreferences: gqlAccountPreferences,
  subscriptions: gqlSubscriptions,
  multireddits: gqlMultireddits,
  inbox: gqlInbox,
  unreadCounts: gqlUnreadCounts,
  postFlairs: gqlPostFlairs,
  postRequirements: gqlPostRequirements,
  subredditId: gqlSubredditId,
};
export type GqlReads = typeof GQL_READS;

export const GQL_WRITES = {
  vote: gqlVote,
  save: gqlSave,
  createComment: gqlCreateComment,
  edit: gqlEdit,
  setNsfw: gqlSetNsfw,
  delete: gqlDelete,
  submitPost: gqlSubmitPost,
  uploadLease: gqlUploadLease,
  report: gqlReport,
  subscribe: gqlSubscribe,
  block: gqlBlock,
  markRead: gqlMarkRead,
  markAllRead: gqlMarkAllRead,
  addToMulti: gqlAddToMulti,
  optIn: gqlOptIn,
};
export type GqlWrites = typeof GQL_WRITES;

export interface GqlRoute extends GqlRuntime {
  reads: GqlReads;
  writes: GqlWrites;
}

export function createGqlRoute(
  deps: GqlRouteDeps & {
    webCookie(name: string): Promise<string | undefined>;
    /** The adapter's account now (read at each call, never kept). */
    account(): AccountRef;
    /** Telemetry, with the call's route op ("token" for token events). */
    onEvent(e: GqlEvent, routeOp: string): void;
  },
): GqlRoute {
  return { ...createGqlRuntime(deps), reads: GQL_READS, writes: GQL_WRITES };
}

/**
 * What Settings → About's capture asks the app API for, signed in: the
 * shapes only a signed-in session sees, page 1 of each, with the variables
 * the reads themselves send. Their answers replace the synthetic fixtures.
 */
export const GQL_CAPTURE_OPS: Partial<
  Record<GqlOpName, () => Record<string, unknown>>
> = {
  GetAccount: () => GET_ACCOUNT_VARIABLES,
  GetAccountPreferences: () => ACCOUNT_PREFS_VARIABLES,
  UserSubreddits: () =>
    userSubredditsVariables({
      subscribed: null,
      moderated: null,
      followed: null,
    }),
  MyAuthoredMultireddits: () => ({ withSubreddits: true, after: null }),
  GetInboxNotificationFeedV2: () => inboxVariables(),
  SavedPostsFeedSdui: () => ({}),
  SavedComments: () => ({}),
  UpvotedPosts: () => upvotedVariables(),
};

/** analytics.ts keeps a code of at most 40 characters and drops a longer one. */
const MAX_CODE = 40;

/**
 * `<Op>:<detail>` within the code limit: the op's name gives way, never the
 * detail (a hash prefix or a reason), and a detail that already names the
 * op isn't named twice.
 */
function opCode(op: string, detail?: string): string {
  if (!detail) return op.slice(0, MAX_CODE);
  const rest = detail.startsWith(`${op}:`)
    ? detail.slice(op.length + 1)
    : detail;
  const room = MAX_CODE - rest.length - 1;
  return room > 0 ? `${op.slice(0, room)}:${rest}` : rest.slice(0, MAX_CODE);
}

/**
 * An app API event as the route event telemetry carries (route "gql").
 * The op is the call's route op; a token event's is "token". The code
 * says which document: `<Op>:<hash8>` for a retired one, the backup's
 * registry key when a backup answered, else `<Op>` and what went wrong.
 */
export function gqlRouteEvent(e: GqlEvent, routeOp: string): RouteEvent {
  if (e.kind === "token")
    return { op: "token", route: "gql", outcome: e.outcome, code: e.code };
  return {
    op: routeOp as HealthOp,
    route: "gql",
    outcome: e.outcome,
    code:
      e.outcome === "backup_used" && e.code
        ? e.code.slice(0, MAX_CODE)
        : opCode(e.op, e.code),
  };
}
