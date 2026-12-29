import {
  JanusError,
  NetworkError,
  NotAuthenticatedError,
  RateLimitError,
  SessionSwitchError,
  isConnectivityError,
} from "../../core/errors";
import type { AccountRestriction } from "../../core/adapter";

/**
 * Whose session is in the cookie jar? Asked at sign-in, at launch and on an
 * account switch.
 *
 * It must tell three things apart, because the app acts on each differently:
 *  - it's this account → signed in;
 *  - Reddit says there is no session → sign in again;
 *  - no route would say (Reddit blocks the endpoint, its edge turns the app
 *    away, it changed the answer's shape) → nothing is known about the
 *    session, so it must never sign anyone out.
 * Reddit closes one endpoint at a time and answers a closed one with a 403,
 * so "refused" and "signed out" look alike unless they're kept apart here.
 *
 * Pure: the adapter hands in one asker per way of finding out.
 */

export interface RedditIdentity {
  username: string;
  /** Only Reddit's JSON hands one out; the classic writes need it. */
  modhash?: string;
  /** `t2_…`, when the route says. */
  accountId?: string;
  /** Said alongside; it has no part in deciding who is signed in. */
  restriction?: AccountRestriction;
}

/** What the signed-in web page itself said about its account (sign-in only). */
export interface PageIdentity {
  username: string;
  accountId?: string;
}

/** Each asker answers with an identity, null for "nobody's signed in", or throws. */
export interface IdentityAskers {
  /** Reddit's app API (GetAccount). Its "nobody" is about this very session. */
  app?: () => Promise<RedditIdentity | null>;
  /** The JSON hosts (/user/me/about). */
  json: () => Promise<RedditIdentity | null>;
  /** The login page's own word for who it signed in. */
  page?: PageIdentity;
  /** The `t2_…` the jar's reddit_session belongs to: undefined when unreadable. */
  sessionAccount: () => Promise<string | undefined>;
  /** Whether the jar holds a reddit_session at all. */
  hasSession: () => Promise<boolean>;
}

/**
 * No route would say whose session this is. Not an answer about the
 * session: whoever was signed in stays signed in. A NetworkError, so every
 * "couldn't ask" path treats it as one.
 */
export class SessionUnconfirmedError extends NetworkError {
  /** What each route said, for the sign-in screen and telemetry. */
  readonly trace: string;
  constructor(trace: string) {
    super("Reddit wouldn't confirm whose account this is.");
    this.trace = trace;
  }
}

const codeOf = (e: unknown): string => {
  const err = e as { reason?: unknown; code?: unknown; status?: unknown };
  if (typeof err?.reason === "string") return err.reason;
  if (typeof err?.status === "number") return `http_${err.status}`;
  if (typeof err?.code === "string") return err.code.toLowerCase();
  return "error";
};

const same = (a?: string, b?: string) =>
  !a || !b || a.toLowerCase() === b.toLowerCase();

/**
 * The signed-in account, or an error that says which of the other two it is:
 * NotAuthenticatedError (Reddit says no one is signed in) or
 * {@link SessionUnconfirmedError} / the connectivity or rate-limit error
 * that got in the way.
 */
export async function identifySession(
  ask: IdentityAskers,
): Promise<RedditIdentity> {
  const trace: string[] = [];
  let offline: unknown;
  let limited: unknown;
  /** The app API answered for this session, and it has no account. */
  let appSignedOut = false;

  const attempt = async (
    name: string,
    fn: () => Promise<RedditIdentity | null>,
  ): Promise<RedditIdentity | "nobody" | "unknown"> => {
    try {
      const who = await fn();
      if (who?.username) return who;
      trace.push(`${name}:nobody`);
      return "nobody";
    } catch (e) {
      // The account changed under us: whoever asked is no longer the asker.
      if (
        e instanceof SessionSwitchError ||
        (e as Error | null)?.name === "AbortError"
      )
        throw e;
      if (e instanceof NotAuthenticatedError) {
        trace.push(`${name}:nobody`);
        return "nobody";
      }
      if (e instanceof RateLimitError) limited ??= e;
      else if (isConnectivityError(e)) offline ??= e;
      trace.push(`${name}:${codeOf(e)}`);
      return "unknown";
    }
  };

  if (ask.app) {
    const app = await attempt("app", ask.app);
    if (typeof app === "object") return app;
    appSignedOut = app === "nobody";
  }
  const json = await attempt("json", ask.json);
  if (typeof json === "object") return json;

  const hasSession = await ask.hasSession();
  if (ask.page?.username && hasSession) {
    // The page and the jar can only disagree if another account got in
    // between: then its word is about someone else.
    if (same(ask.page.accountId, await ask.sessionAccount()))
      return { username: ask.page.username, accountId: ask.page.accountId };
    trace.push("page:other_account");
  }

  const expired = () =>
    new NotAuthenticatedError("Your Reddit session expired.");
  if (appSignedOut) throw expired();
  if (offline) throw offline;
  if (limited) throw limited;
  // Nothing to be signed in with. JSON's "nobody" alone doesn't count while
  // there is a session: an answer for a stranger looks the same as one
  // whose fields Reddit renamed.
  if (!hasSession) throw expired();
  throw new SessionUnconfirmedError(trace.join(" "));
}

/**
 * Whether a failed restore means the session itself is over, as opposed to
 * Reddit not saying. Only a plain "not signed in" does: a 403 is Reddit
 * closing an endpoint.
 */
export function isRedditSignedOut(e: unknown): boolean {
  return (
    e instanceof NotAuthenticatedError ||
    (e instanceof JanusError && e.code === "NOT_AUTHENTICATED")
  );
}
