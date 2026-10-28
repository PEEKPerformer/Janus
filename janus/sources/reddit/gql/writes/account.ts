import { NotFoundError } from "../../../../core/errors";
import { finalAnswer, preflight } from "../../routeMarks";
import type { GqlCtx } from "../context";
import { GqlAuthError } from "../errors";
import type { GqlOpName } from "../operations";
import {
  dropSubredditInfo,
  gqlRedditorId,
  gqlSubredditId,
} from "../reads/lookup";

/**
 * The account's own state through Reddit's app GraphQL: subscriptions,
 * blocks, the inbox's read marks, multireddits and community opt-ins
 * (after Hydra's api/gql/Subreddits.ts, User.ts, Inbox.ts, Multireddit.ts
 * and SubredditAccess.ts).
 *
 * Every write goes through ctx.mutate, which refuses before sending unless
 * the token is a signed-in one: a guest token answers a subscribe or a
 * block `ok: true` while doing nothing.
 */

/**
 * The guest half of ctx.mutate's check, made before a write's id lookup:
 * the lookup is a request of its own, and the write would be refused
 * after it anyway.
 */
function refuseGuest(ctx: GqlCtx, op: GqlOpName): void {
  if (ctx.account().isGuest) throw preflight(new GqlAuthError(op));
}

type SubscriptionsPayload = {
  payloads?:
    | ({ ok?: unknown; subreddit?: unknown; state?: unknown } | null)[]
    | null;
};

/**
 * Join or leave a community, by its t5 id. The new state is the payload's
 * `state`: its `subreddit.isSubscribed` is from before the change, and
 * Reddit's own lists can lag behind it for a while.
 */
export async function gqlSubscribe(
  ctx: GqlCtx,
  name: string,
  subscribed: boolean,
): Promise<{ subscribed: boolean }> {
  refuseGuest(ctx, "UpdateSubredditSubscriptions");
  const subredditId = await gqlSubredditId(ctx, name);
  const payload = await ctx.mutate<SubscriptionsPayload>(
    "UpdateSubredditSubscriptions",
    {
      input: {
        inputs: [
          { subredditId, subscribeState: subscribed ? "SUBSCRIBED" : "NONE" },
        ],
      },
    },
  );
  const result = payload.payloads?.[0];
  // A guest token, or an id Reddit doesn't know, still gets `ok: true`,
  // just with no community: nothing changed.
  if (result?.ok !== true || !result.subreddit)
    throw finalAnswer(
      new NotFoundError(
        "Reddit rejected UpdateSubredditSubscriptions: no community changed",
      ),
    );
  return {
    subscribed:
      typeof result.state === "string"
        ? result.state === "SUBSCRIBED"
        : subscribed,
  };
}

/**
 * Block or unblock a user, by their t2 id. Only an active account can be
 * blocked, so a suspended or deleted one is "not found".
 */
export async function gqlBlock(
  ctx: GqlCtx,
  username: string,
  blocked: boolean,
): Promise<void> {
  refuseGuest(ctx, "UpdateRedditorBlockState");
  const redditorId = await gqlRedditorId(ctx, username);
  // This document takes its fields at the top level, not under `input`.
  await ctx.mutate("UpdateRedditorBlockState", {
    redditorId,
    blockState: blocked ? "BLOCKED" : "NONE",
  });
}

/**
 * Mark inbox notifications read: one call each, as Reddit marks them (one
 * inbox row can stand for several). The inbox can list them unread for a
 * while after, so each goes into the session's read set once Reddit took
 * it.
 */
export async function gqlMarkRead(
  ctx: GqlCtx,
  notificationIds: string[],
): Promise<void> {
  const ids = new Set(notificationIds.map((id) => id.trim()).filter(Boolean));
  for (const notificationId of ids) {
    await ctx.mutate("ReadNotificationLoggedIn", {
      input: { notificationId },
    });
    ctx.cache.inboxRead.add(notificationId);
  }
}

/**
 * Mark every notification read, Reddit's suggestions included (private
 * messages aren't notifications). The session remembers when, since the
 * inbox lags behind: from the moment the call went out, so a reply that
 * lands meanwhile still shows unread. A switch of account during the call
 * cleared the session, and the mark isn't the new account's.
 */
export async function gqlMarkAllRead(ctx: GqlCtx): Promise<void> {
  const at = ctx.now();
  const account = ctx.account().id;
  await ctx.mutate("MarkInboxAsRead", { input: { types: ["NOTIFICATIONS"] } });
  if (ctx.account().id === account) ctx.cache.inboxAllReadAt = at;
}

/**
 * Add a community to one of the account's multireddits. Reddit names the
 * multireddit by its path with both slashes (`/user/<me>/m/<name>/`), which
 * is how Hydra passes its own path; whether a bare path works is unverified.
 */
export async function gqlAddToMulti(
  ctx: GqlCtx,
  multiPath: string,
  subredditName: string,
): Promise<void> {
  refuseGuest(ctx, "AddSubredditsToMultireddit");
  const subredditId = await gqlSubredditId(ctx, subredditName);
  await ctx.mutate("AddSubredditsToMultireddit", {
    input: {
      multiLabel: `/${multiPath.replace(/^\/+|\/+$/g, "")}/`,
      subredditIds: [subredditId],
    },
  });
}

/**
 * Accept a quarantined or gated community's warning. A quarantined one is
 * named by its t5 id, which its UnavailableSubreddit status still carries; a
 * gated one by name. The session's cached status is dropped after, so the
 * feed's next read sees the community open.
 */
export async function gqlOptIn(
  ctx: GqlCtx,
  name: string,
  kind: "quarantine" | "gated",
): Promise<void> {
  if (kind === "quarantine") {
    refuseGuest(ctx, "UpdateOptInToQuarantinedSubreddit");
    const subredditId = await gqlSubredditId(ctx, name, {
      allowUnavailable: true,
    });
    await ctx.mutate("UpdateOptInToQuarantinedSubreddit", {
      input: { subredditId, optInState: "OPTED_IN" },
    });
  } else {
    await ctx.mutate("UpdateOptInToGatedSubreddit", {
      input: { subredditName: name },
    });
  }
  dropSubredditInfo(ctx, name);
}
