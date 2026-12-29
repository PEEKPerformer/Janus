/**
 * Per-source feed failures, and the words we use for them.
 *
 * An aggregate feed (Everything, a multi-instance Lemmy scope, a group) fans
 * out over several sources. Each can fail on its own — and for a guest, an
 * anonymous Reddit listing returning 403 is EXPECTED, not an outage. So we
 * never collapse failures into "the first rejection": every failing source is
 * reported with its own reason.
 *
 *  - Some sources fail → the page still renders; the failures ride the page
 *    (`partialFailures`) and the feed shows a quiet, dismissible banner
 *    ("Reddit isn't loading (blocked without sign-in). Showing Lemmy only.").
 *  - Every attempted source fails → {@link AggregateFeedError}, whose
 *    {@link describeAllFailed} copy lists each source with its own reason.
 */
import {
  isConnectivityError,
  JanusError,
  RateLimitError,
} from "../core/errors";
import type { SourceAdapter } from "../core/adapter";
import { originName, sourceName, type SourceKind } from "../core/ids";

export interface SourceFailure {
  /** The aggregate spec's cursor key (unique per source/community). */
  key: string;
  source: SourceKind;
  instance: string;
  /** The adapter that failed was browsing as a guest (no account). */
  guest: boolean;
  error: Error;
}

/** A rejected request, as the failure of the adapter that made it. */
export function sourceFailure(
  a: Pick<SourceAdapter, "source" | "instance" | "account">,
  reason: unknown,
): SourceFailure {
  return {
    key: `${a.source}:${a.instance}`,
    source: a.source,
    instance: a.instance,
    guest: !!a.account?.isGuest,
    error: reason instanceof Error ? reason : new Error(String(reason)),
  };
}

/** Thrown when EVERY attempted source of an aggregate page failed. */
export class AggregateFeedError extends Error {
  readonly failures: SourceFailure[];
  constructor(failures: SourceFailure[]) {
    super(describeAllFailed(failures).detail);
    this.name = "AggregateFeedError";
    this.failures = failures;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * True when a feed error means "the network is unreachable": a plain
 * connectivity error, or an aggregate where every source failed that way.
 * Drives the offline inference — a Reddit 403 next to a dead Lemmy instance
 * must NOT flip the app into offline mode.
 */
export function isFeedConnectivityError(e: unknown): boolean {
  if (e instanceof AggregateFeedError)
    return (
      e.failures.length > 0 &&
      e.failures.every((f) => isConnectivityError(f.error))
    );
  return isConnectivityError(e);
}

/**
 * Rate-limit details when a feed error means "slow down": a lone source's
 * RATE_LIMITED error, or an aggregate where EVERY source was rate-limited
 * (retry-after = the longest any source asked for). Null otherwise — so the
 * load-more footer says "Rate-limited…" for an all-throttled Everything feed
 * instead of the generic "Couldn't load more".
 */
export function rateLimitInfo(
  e: unknown,
): { retryAfterSeconds?: number } | null {
  const one = (x: unknown) =>
    x instanceof JanusError && x.code === "RATE_LIMITED"
      ? {
          retryAfterSeconds:
            x instanceof RateLimitError ? x.retryAfterSeconds : undefined,
        }
      : null;
  if (!(e instanceof AggregateFeedError)) return one(e);
  const infos = e.failures.map((f) => one(f.error));
  if (!infos.length || infos.some((i) => i === null)) return null;
  const waits = infos
    .map((i) => i!.retryAfterSeconds)
    .filter((w): w is number => typeof w === "number");
  return { retryAfterSeconds: waits.length ? Math.max(...waits) : undefined };
}

/** "Reddit", "Hacker News", or the instance host for Lemmy. */
export function failureName(f: Pick<SourceFailure, "source" | "instance">) {
  return originName(f);
}

function codeOf(e: Error): string | undefined {
  if (isConnectivityError(e)) return "NETWORK";
  return e instanceof JanusError ? e.code : undefined;
}

/** A failure's error code for telemetry ("RATE_LIMITED", "NETWORK", …; "OTHER"). */
export function failureCode(e: Error): string {
  return codeOf(e) ?? "OTHER";
}

/** A guest's Reddit was refused: the expected anonymous-API block. */
export function isGuestRedditBlock(f: SourceFailure): boolean {
  return (
    f.source === "reddit" &&
    f.guest &&
    (codeOf(f.error) === "FORBIDDEN" || codeOf(f.error) === "NOT_AUTHENTICATED")
  );
}

/** "<name> <reason>" for the all-failed detail. */
function sentenceFor(f: SourceFailure): string {
  const name = failureName(f);
  if (isGuestRedditBlock(f))
    return `${name} blocked the request (sign in to Reddit to include it).`;
  switch (codeOf(f.error)) {
    case "FORBIDDEN":
      return `${name} blocked the request.`;
    case "NOT_AUTHENTICATED":
      return `${name} needs you to sign in again.`;
    case "RATE_LIMITED":
      return `${name} is rate-limiting requests.`;
    case "NETWORK":
      return `${name} couldn't be reached.`;
    case "NOT_FOUND":
      return `${name} couldn't find that feed.`;
    default:
      return `${name} failed to load.`;
  }
}

/** Short reason for the partial-failure banner. */
function bannerFor(f: SourceFailure): string {
  const name = failureName(f);
  if (isGuestRedditBlock(f))
    return `${name} isn't loading (blocked without sign-in).`;
  switch (codeOf(f.error)) {
    case "FORBIDDEN":
      return `${name} isn't loading (blocked).`;
    case "NOT_AUTHENTICATED":
      return `${name} isn't loading (sign in again).`;
    case "RATE_LIMITED":
      return `${name} isn't loading (rate-limited).`;
    case "NETWORK":
      return `${name} isn't responding.`;
    default:
      return `${name} isn't loading.`;
  }
}

/** Dedupe by display name (a group can fail several Reddit communities). */
function byName(failures: SourceFailure[]): SourceFailure[] {
  const seen = new Set<string>();
  return failures.filter((f) => {
    const n = failureName(f);
    if (seen.has(n)) return false;
    seen.add(n);
    return true;
  });
}

/** Full-screen copy when every source failed: each source, its own reason. */
export function describeAllFailed(failures: SourceFailure[]): {
  title: string;
  detail: string;
} {
  const list = byName(failures);
  const allNetwork =
    list.length > 0 && list.every((f) => codeOf(f.error) === "NETWORK");
  return {
    title: allNetwork ? "Connection problem" : "Couldn't load your feed",
    detail: list.length
      ? list.map(sentenceFor).join(" ")
      : "Every source failed to load.",
  };
}

/**
 * Banner copy when SOME sources failed. `remaining` are the sources still
 * feeding the page, so we can say "Showing Lemmy only".
 */
export function describePartialFailures(
  failures: SourceFailure[],
  remaining: SourceKind[],
): string {
  const list = byName(failures);
  const head =
    list.length === 1
      ? bannerFor(list[0])
      : `${joinNames(list.map(failureName))} aren't loading.`;
  const kinds = new Set(remaining);
  const tail =
    kinds.size === 1
      ? `Showing ${sourceName(remaining[0])} only.`
      : "Showing the rest.";
  return `${head} ${tail}`;
}

/**
 * "Couldn't search Reddit." under a search that found nothing: a source that
 * couldn't be asked isn't one with no match. Undefined when all were asked,
 * or only a guest's Reddit wasn't (it never is, so that's no news).
 */
export function describeUnsearched(
  failures: SourceFailure[],
): string | undefined {
  const list = byName(failures.filter((f) => !isGuestRedditBlock(f)));
  return list.length > 0
    ? `Couldn't search ${joinNames(list.map(failureName))}.`
    : undefined;
}

function joinNames(names: string[]): string {
  if (names.length <= 2) return names.join(" and ");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** Stable identity for a failure set (banner dismissal is per set). */
export function failureSignature(failures: SourceFailure[]): string {
  return failures
    .map((f) => f.key)
    .sort()
    .join("|");
}
