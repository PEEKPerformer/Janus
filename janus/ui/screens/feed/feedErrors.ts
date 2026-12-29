import {
  AggregateFeedError,
  describeAllFailed,
  isGuestRedditBlock,
} from "../../feedFailures";
import { JanusError } from "../../../core/errors";
import type { SourceAdapter } from "../../../core/adapter";

/**
 * Full-screen error copy. Every source failed → each one with its own reason;
 * a lone guest Reddit refused → say it's the sign-in, not an outage.
 *
 * `single` is the one adapter the feed reads from (a community, a multi, or a
 * one-adapter pool), else null.
 */
function isRedditGuestRefusal(e: Error, single: SourceAdapter | null): boolean {
  return (
    !!single &&
    single.source === "reddit" &&
    single.account.isGuest &&
    e instanceof JanusError &&
    // Private or banned is the same signed in; its own words say so.
    !e.advice &&
    (e.code === "FORBIDDEN" || e.code === "NOT_AUTHENTICATED")
  );
}

export function feedErrorCopy(
  e: Error,
  single: SourceAdapter | null,
): { title?: string; detail?: string } {
  if (e instanceof AggregateFeedError) return describeAllFailed(e.failures);
  if (isRedditGuestRefusal(e, single))
    return {
      title: "Reddit needs sign-in",
      detail:
        "Reddit refused the request without an account. Sign in to Reddit to load it.",
    };
  return {};
}

export function errorWantsRedditSignIn(
  e: Error,
  single: SourceAdapter | null,
): boolean {
  return e instanceof AggregateFeedError
    ? e.failures.some(isGuestRedditBlock)
    : isRedditGuestRefusal(e, single);
}
