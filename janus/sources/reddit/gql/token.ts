import {
  isConnectivityError,
  RateLimitError,
  SessionSwitchError,
} from "../../../core/errors";
import { b64decode } from "../cursor";
import { preflight } from "../routeMarks";
import {
  isTimeoutError,
  type RawResponse,
  type RedditTransport,
} from "../transport";
import { joinShared, throwIfAborted, type GqlEvent } from "./context";
import { GqlAuthError, GqlForbiddenError } from "./errors";

/**
 * The web session's `token_v2`: the bearer Reddit's app API takes (after
 * Hydra's api/gql/WebToken.ts).
 *
 * www.reddit.com mints it for the jar's session: a guest token (`sub:
 * "loid"`) signed out, a user token whose `lid` is the account signed in.
 * It lives 24 h. Getting one:
 *  - `POST /svc/shreddit/token` with the csrf cookie returns it in the body,
 *    so nothing depends on reading the HttpOnly cookie. A wrong csrf gets a
 *    400 and a new csrf cookie; the second try reads that.
 *  - Failing that, `POST /svc/shreddit/graphql {}` answers 400 but sets the
 *    cookie (Hydra's way), and the cookie is read.
 *  - Signed in, the hidden browser can ask too (`browserMint`).
 * Both need the cookies a page load sets (csrf_token, loid). After a
 * restore, a switch or a cold start the jar may hold only reddit_session,
 * so signed in they are fetched first, with a HEAD of the front page (as
 * Hydra does before every mint). Page loads themselves stopped setting
 * token_v2 in October 2026.
 * Both endpoints hand back the jar's token while it is valid, so a forced
 * mint clears the cookie first.
 *
 * What keeps it safe:
 *  - A token is kept per account (and epoch), so one account's token never
 *    goes out for another. `reset()` on every account change drops them;
 *    a get() or mint a reset overtakes ends in a SessionSwitchError and
 *    keeps nothing, and the client won't send a token from before one
 *    (`isCurrent`).
 *  - A signed-in account never uses a guest token: the session behind it
 *    is dead, and every read would quietly be the logged-out one.
 *  - The hidden browser's token is taken only for reddit_session's
 *    account, and never when that cookie can't be read.
 *  - Nothing loops: one mint at a time per account, one csrf retry, no
 *    refresh for a token under a minute old (a rejection that soon is the
 *    edge, not the token), and a cooldown of 2, 10, then 30 minutes after
 *    each failed mint, during which nothing is sent.
 *  - Expiry runs on the local clock from when the token was minted, so a
 *    phone whose clock is off doesn't keep a stale token or drop a good one.
 */

export interface TokenClaims {
  sub?: string;
  lid?: string;
  /** Seconds, fractional. */
  exp?: number;
  iat?: number;
  jti?: string;
  cid?: string;
  lca?: number;
  aid?: string;
}

export type TokenKind = "guest" | "user";

export const EXPIRY_MARGIN_MS = 300_000;
export const MIN_AGE_FOR_REFRESH_MS = 60_000;
/** After the 1st, 2nd and 3rd-or-later failed mint in a row. */
export const MINT_COOLDOWN_MS = [120_000, 600_000, 1_800_000];

const WWW = "https://www.reddit.com";
const MINT_TIMEOUT_MS = 15_000;
const MINT_HEADERS = {
  "Content-Type": "application/json",
  Accept: "application/json",
  Origin: WWW,
  Referer: `${WWW}/`,
};
/** The cache key of a token restore and completeLogin ask for. */
const EXPECT_USER = "__expect_user__";

/** A JWT's payload, or null when it isn't one. Never throws. */
export function tokenClaims(jwt: string | undefined): TokenClaims | null {
  const part = jwt?.split(".")[1];
  if (!part) return null;
  const json = b64decode(part.replace(/-/g, "+").replace(/_/g, "/"));
  if (json === undefined) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw))
    return null;
  const r = raw as Record<string, unknown>;
  const claims: TokenClaims = {};
  for (const k of ["sub", "lid", "jti", "cid", "aid"] as const)
    if (typeof r[k] === "string") claims[k] = r[k] as string;
  for (const k of ["exp", "iat", "lca"] as const)
    if (typeof r[k] === "number" && Number.isFinite(r[k]))
      claims[k] = r[k] as number;
  return claims;
}

/** A guest token's subject is "loid"; any other is an account's. */
export function tokenKind(c: TokenClaims): TokenKind {
  return c.sub === "loid" ? "guest" : "user";
}

/**
 * The account id a guest token carries for this loid cookie:
 * "000000002pt8jnxg7n.2.1793207097430.<sig>" → "t2_2pt8jnxg7n".
 */
export function loidAccountId(loid: string | undefined): string | undefined {
  const id = loid?.split(".")[0].replace(/^0+/, "");
  return id && /^[0-9a-z]+$/.test(id) ? `t2_${id}` : undefined;
}

/** The account (t2_…) a reddit_session cookie belongs to, if readable. */
export function sessionAccountId(
  redditSession: string | undefined,
): string | undefined {
  return tokenClaims(redditSession)?.sub || undefined;
}

export interface WebToken {
  value: string;
  kind: TokenKind;
  lid: string;
  /** Local clock: minted + the token's lifetime, else its `exp`. */
  expiresAt: number;
  /** Local clock when this manager minted it (undefined: found in the jar). */
  mintedAt?: number;
  /** The adapter account it is for (or the restore key). */
  accountId: string;
  epoch: number;
}

export interface WebTokenDeps {
  /** A www.reddit.com cookie, HttpOnly ones included. */
  webCookie(name: string): Promise<string | undefined>;
  clearWebCookie(name: string): Promise<void>;
  /** The adapter's identity now (read at each call, never kept). */
  account(): { id: string; isGuest: boolean };
  /** The hidden browser's own mint (signed in only): the last way to try. */
  browserMint?: () => Promise<string | undefined>;
  now?: () => number;
  onEvent?: (e: GqlEvent) => void;
}

/** The token being refused was minted under a minute ago. */
export class TokenRejectedRecentlyError extends Error {
  constructor() {
    super("Reddit rejected a token it just issued.");
    this.name = "TokenRejectedRecentlyError";
  }
}

interface MintOptions {
  /** Ends this caller's wait; a mint others share goes on without it. */
  signal?: AbortSignal;
  expectUser?: boolean;
}

const sessionExpired = () =>
  new GqlAuthError("token", "Reddit's web session has expired.");

function tokenField(text: string): string | undefined {
  try {
    const token = (JSON.parse(text) as { token?: unknown } | null)?.token;
    return typeof token === "string" && token ? token : undefined;
  } catch {
    return undefined;
  }
}

export class WebTokenManager {
  private readonly deps: WebTokenDeps;
  private readonly now: () => number;
  /** Tokens by account id (or the restore key). */
  private readonly cached = new Map<string, WebToken>();
  /** The mint in flight per epoch + key: callers share it. */
  private readonly pending = new Map<string, Promise<WebToken>>();
  /** No mint for a key until `until`. `auth`: the last one met a dead session. */
  private readonly cooldowns = new Map<
    string,
    { until: number; auth: boolean }
  >();
  /** The last token minted here (Hydra's lastIssued). */
  private minted?: {
    value: string;
    key: string;
    at: number;
    expiresAt: number;
  };
  private failures = 0;
  private lastError?: string;
  private epoch = 0;

  constructor(deps: WebTokenDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
  }

  /**
   * A fresh token for the current account: memory, then the jar, then a
   * mint. The account it is for is read once, at the start; a reset while
   * it waits on the jar or a mint is a SessionSwitchError, so a token for
   * the next session never comes back under this one's key.
   */
  async get(t: RedditTransport, o: MintOptions = {}): Promise<WebToken> {
    throwIfAborted(o.signal);
    const epoch = this.epoch;
    const acct = this.deps.account();
    const key = this.keyFor(acct, o.expectUser);
    const wantUser = !!o.expectUser || !acct.isGuest;
    const hit = this.fresh(key);
    if (hit) return hit;
    const inFlight = this.pending.get(this.slot(key, epoch));
    if (inFlight) return joinShared(inFlight, o.signal);
    const jar = await this.cookie("token_v2");
    this.assertEpoch(epoch);
    const found = await this.fromJar(jar, key, wantUser, epoch);
    if (found) return found;
    this.assertEpoch(epoch);
    throwIfAborted(o.signal);
    return joinShared(
      this.mint(t, key, wantUser, !!jar, epoch, "token_minted"),
      o.signal,
    );
  }

  /**
   * A token after `failed` got a 401/403: one another request already got,
   * else a new mint. Throws TokenRejectedRecentlyError when `failed` was
   * minted under a minute ago.
   */
  async refresh(
    t: RedditTransport,
    failed: WebToken,
    o: MintOptions = {},
  ): Promise<WebToken> {
    throwIfAborted(o.signal);
    const epoch = this.epoch;
    // The refused token belongs to a session that has ended: whatever
    // asked for it was for that session too.
    if (failed.epoch !== epoch) throw new SessionSwitchError();
    const acct = this.deps.account();
    const key = this.keyFor(acct, o.expectUser);
    const inFlight = this.pending.get(this.slot(key, epoch));
    if (inFlight) return joinShared(inFlight, o.signal);
    const hit = this.fresh(key);
    if (hit && hit.value !== failed.value) return hit;
    if (
      failed.mintedAt !== undefined &&
      this.now() - failed.mintedAt < MIN_AGE_FOR_REFRESH_MS
    )
      throw new TokenRejectedRecentlyError();
    this.cached.delete(key);
    const wantUser = !!o.expectUser || !acct.isGuest;
    return joinShared(
      this.mint(t, key, wantUser, true, epoch, "token_refreshed"),
      o.signal,
    );
  }

  /**
   * A fresh user token for the current account, or undefined: the oauth
   * write route's bearer. Never mints for a guest, and never throws (no
   * bearer just skips that route).
   */
  async userBearer(t: RedditTransport): Promise<string | undefined> {
    if (this.deps.account().isGuest) return undefined;
    try {
      const token = await this.get(t);
      return token.kind === "user" ? token.value : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Whether `token` is from the session now in place (no reset since it was
   * handed out). One that isn't must not be sent.
   */
  isCurrent(token: WebToken): boolean {
    return token.epoch === this.epoch;
  }

  /** The account changed: drop every token, mint and cooldown. */
  reset(): void {
    this.epoch++;
    this.cached.clear();
    this.pending.clear();
    this.cooldowns.clear();
    this.minted = undefined;
    this.failures = 0;
    this.lastError = undefined;
  }

  /** For Settings → About. Never the token itself. */
  snapshot(): {
    kind?: TokenKind;
    expiresInSec?: number;
    mintFailures: number;
    lastError?: string;
  } {
    const token = this.cached.get(this.deps.account().id);
    const live = token?.epoch === this.epoch ? token : undefined;
    return {
      kind: live?.kind,
      expiresInSec: live
        ? Math.max(0, Math.round((live.expiresAt - this.now()) / 1000))
        : undefined,
      mintFailures: this.failures,
      lastError: this.lastError,
    };
  }

  /**
   * Which cached token a call is for. A signed-in question asked while the
   * adapter is the guest (sign-in, a switch) has a key of its own; asked by
   * the signed-in account itself it is that account's token.
   */
  private keyFor(
    acct: { id: string; isGuest: boolean },
    expectUser?: boolean,
  ): string {
    return expectUser && acct.isGuest ? EXPECT_USER : acct.id;
  }

  private slot(key: string, epoch: number): string {
    return `${epoch}|${key}`;
  }

  /** A reset since `epoch`: the session the caller asked for has ended. */
  private assertEpoch(epoch: number): void {
    if (this.epoch !== epoch) throw new SessionSwitchError();
  }

  private fresh(key: string): WebToken | undefined {
    const t = this.cached.get(key);
    return t &&
      t.epoch === this.epoch &&
      this.now() < t.expiresAt - EXPIRY_MARGIN_MS
      ? t
      : undefined;
  }

  /** The jar's token, when it is fresh and belongs to this session. */
  private async fromJar(
    value: string | undefined,
    key: string,
    wantUser: boolean,
    epoch: number,
  ): Promise<WebToken | undefined> {
    const claims = tokenClaims(value);
    if (!value || claims?.exp === undefined) return undefined;
    if (claims.exp * 1000 - EXPIRY_MARGIN_MS <= this.now()) return undefined;
    const kind = tokenKind(claims);
    const lid = claims.lid ?? "";
    if (!(await this.fits(value, kind, lid, key, wantUser))) return undefined;
    this.assertEpoch(epoch);
    const ours = this.minted?.value === value ? this.minted : undefined;
    const token: WebToken = {
      value,
      kind,
      lid,
      expiresAt: ours?.expiresAt ?? claims.exp * 1000,
      mintedAt: ours?.at,
      accountId: key,
      epoch,
    };
    this.cached.set(key, token);
    return token;
  }

  /**
   * Whether a jar token belongs to this session. A guest's must be a guest
   * token for the jar's loid (when there is one). An account's must be a
   * user token whose `lid` is reddit_session's account; when that cookie
   * can't be read, only a token this manager minted for the key will do.
   * No reddit_session at all: signed out underneath us.
   */
  private async fits(
    value: string,
    kind: TokenKind,
    lid: string,
    key: string,
    wantUser: boolean,
  ): Promise<boolean> {
    if (!wantUser) {
      if (kind !== "guest") return false;
      const loid = loidAccountId(await this.cookie("loid"));
      return !loid || lid === loid;
    }
    if (kind !== "user") return false;
    const session = await this.cookie("reddit_session");
    if (!session) return false;
    const sub = sessionAccountId(session);
    if (!sub) return this.minted?.value === value && this.minted.key === key;
    return lid === sub;
  }

  /**
   * One mint per epoch + key at a time; later callers share it, so it runs
   * on no caller's signal (each waits with its own, joinShared) and at
   * interactive priority (`post`). `epoch` is the caller's: a mint for a
   * session that has ended never starts.
   */
  private mint(
    t: RedditTransport,
    key: string,
    wantUser: boolean,
    clearJar: boolean,
    epoch: number,
    outcome: "token_minted" | "token_refreshed",
  ): Promise<WebToken> {
    if (this.epoch !== epoch) return Promise.reject(new SessionSwitchError());
    const slot = this.slot(key, epoch);
    const inFlight = this.pending.get(slot);
    if (inFlight) return inFlight;
    const run: Promise<WebToken> = this.mintOnce(
      t,
      key,
      wantUser,
      clearJar,
      epoch,
      outcome,
    ).finally(() => {
      if (this.pending.get(slot) === run) this.pending.delete(slot);
    });
    this.pending.set(slot, run);
    return run;
  }

  /**
   * The mint itself, for the session of `epoch`: after each step that
   * waits, a reset ends it with a SessionSwitchError, so nothing more goes
   * out for that session and nothing it gets is kept.
   */
  private async mintOnce(
    t: RedditTransport,
    key: string,
    wantUser: boolean,
    clearJar: boolean,
    epoch: number,
    outcome: "token_minted" | "token_refreshed",
  ): Promise<WebToken> {
    const live = () => this.assertEpoch(epoch);
    live();
    const cooling = this.cooldowns.get(key);
    if (cooling && this.now() < cooling.until)
      throw preflight(
        cooling.auth
          ? sessionExpired()
          : new GqlForbiddenError("token", "mint_cooldown"),
      );

    // Both endpoints hand back the jar's token while it is valid.
    if (clearJar) await this.clear("token_v2");
    const usable = (v: string | undefined) => {
      const c = tokenClaims(v);
      return !!c && (!wantUser || tokenKind(c) === "user");
    };
    let primed = wantUser && !(await this.hasPageCookies());
    live();
    if (primed) await this.prime(t);
    live();
    let value = await this.svcToken(t, live);
    live();
    if (!usable(value)) {
      // The first answer may have set a guest token: Hydra's way only mints
      // when the request carries none.
      await this.clear("token_v2");
      live();
      if (wantUser && !primed) {
        // The jar's cookies were there but may be stale: fresh ones, once.
        primed = true;
        await this.prime(t);
        live();
      }
      value = (await this.graphqlMint(t)) ?? value;
      live();
    }
    const browserMint = this.deps.browserMint;
    let fromBrowser = false;
    // The hidden browser keeps its own cookies, so its token may be another
    // account's. Like fits(), it is taken only when reddit_session says
    // whose session the jar holds (compared below).
    if (
      !usable(value) &&
      wantUser &&
      browserMint &&
      sessionAccountId(await this.cookie("reddit_session"))
    ) {
      live();
      const minted = await Promise.resolve()
        .then(browserMint)
        .catch(() => undefined);
      if (minted) {
        value = minted;
        fromBrowser = true;
      }
    }
    live();

    const claims = tokenClaims(value);
    if (!value || claims?.exp === undefined) {
      this.emit({
        kind: "token",
        outcome: "token_failed",
        code: "mint_failed",
      });
      throw this.fail(
        key,
        false,
        new GqlForbiddenError("token", "mint_failed"),
      );
    }
    const kind = tokenKind(claims);
    // Re-read: the account may have changed while the mint ran.
    const nowUser = key === EXPECT_USER || !this.deps.account().isGuest;
    if (nowUser && kind === "guest") {
      this.emit({ kind: "token", outcome: "token_wrong_kind", code: kind });
      throw this.fail(key, true, sessionExpired());
    }
    if (!nowUser && kind === "user") {
      this.emit({ kind: "token", outcome: "token_wrong_kind", code: kind });
      throw this.fail(
        key,
        false,
        new GqlForbiddenError("token", "wrong_account"),
      );
    }
    if (nowUser) {
      // The hidden browser's store can hold another account than the jar,
      // and with no readable session its token can't be checked at all.
      const sub = sessionAccountId(await this.cookie("reddit_session"));
      live();
      if (sub ? claims.lid !== sub : fromBrowser) {
        this.emit({
          kind: "token",
          outcome: "token_failed",
          code: "wrong_account",
        });
        throw this.fail(
          key,
          false,
          new GqlForbiddenError("token", "wrong_account"),
        );
      }
    }

    const at = this.now();
    const lifeMs =
      claims.iat !== undefined
        ? Math.round((claims.exp - claims.iat) * 1000)
        : claims.exp * 1000 - at;
    const token: WebToken = {
      value,
      kind,
      lid: claims.lid ?? "",
      expiresAt: at + lifeMs,
      mintedAt: at,
      accountId: key,
      epoch,
    };
    this.cached.set(key, token);
    this.minted = { value, key, at, expiresAt: token.expiresAt };
    this.cooldowns.delete(key);
    this.failures = 0;
    this.lastError = undefined;
    this.emit({ kind: "token", outcome, code: kind });
    return token;
  }

  /** Whether the jar has the cookies a page load sets and a mint needs. */
  private async hasPageCookies(): Promise<boolean> {
    return !!(await this.cookie("csrf_token")) && !!(await this.cookie("loid"));
  }

  /**
   * The front page's cookies without the page: a HEAD sends the same
   * Set-Cookie headers (after Hydra's primeWebCookies). It renews
   * reddit_session too, which is why accounts are compared here, never
   * cookie values. A page Reddit refuses or is slow with doesn't end the
   * mint, which may still work; no network or a rate limit does.
   */
  private async prime(t: RedditTransport): Promise<void> {
    try {
      await t.request<RawResponse>(`${WWW}/`, {
        method: "HEAD",
        parse: "raw",
        priority: "interactive",
        resendOnTimeout: false,
        timeoutMs: MINT_TIMEOUT_MS,
      });
    } catch (e) {
      if (
        e instanceof RateLimitError ||
        (isConnectivityError(e) && !isTimeoutError(e))
      )
        throw e;
    }
  }

  /**
   * The token from `/svc/shreddit/token`'s body, retrying a stale csrf once.
   * `live` throws once the session it is for has ended.
   */
  private async svcToken(
    t: RedditTransport,
    live: () => void,
  ): Promise<string | undefined> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const csrf = (await this.cookie("csrf_token")) ?? "";
      live();
      const res = await this.post(
        t,
        "/svc/shreddit/token",
        JSON.stringify({ csrf_token: csrf }),
      );
      if (res.status >= 200 && res.status < 300) return tokenField(res.text);
      // A csrf that doesn't match the cookie: the 400 set a new cookie.
      if (res.status !== 400) return undefined;
    }
    return undefined;
  }

  /** Hydra's mint: Reddit refuses the empty body but sets the cookie. */
  private async graphqlMint(t: RedditTransport): Promise<string | undefined> {
    await this.post(t, "/svc/shreddit/graphql", "{}");
    return this.cookie("token_v2");
  }

  /**
   * Through the transport, so the shared budget covers it, but at
   * interactive priority and with no signal: every caller shares the mint,
   * so a background caller's low priority can't get it shed for a write
   * that joined it.
   */
  private post(
    t: RedditTransport,
    path: string,
    body: string,
  ): Promise<RawResponse> {
    return t.request<RawResponse>(`${WWW}${path}`, {
      method: "POST",
      rawBody: body,
      headers: MINT_HEADERS,
      parse: "raw",
      priority: "interactive",
      idempotent: true,
      timeoutMs: MINT_TIMEOUT_MS,
    });
  }

  /** Count a failed mint, start its cooldown, and mark the error. */
  private fail(key: string, auth: boolean, error: Error): Error {
    this.failures++;
    const ms =
      MINT_COOLDOWN_MS[Math.min(this.failures, MINT_COOLDOWN_MS.length) - 1];
    this.cooldowns.set(key, { until: this.now() + ms, auth });
    this.lastError = error.message;
    return preflight(error);
  }

  private async cookie(name: string): Promise<string | undefined> {
    try {
      return (await this.deps.webCookie(name)) || undefined;
    } catch {
      return undefined;
    }
  }

  private async clear(name: string): Promise<void> {
    try {
      await this.deps.clearWebCookie(name);
    } catch {
      /* the mint then gets the jar's token back, and the guards judge it */
    }
  }

  private emit(e: GqlEvent): void {
    try {
      this.deps.onEvent?.(e);
    } catch {
      /* telemetry never changes the outcome */
    }
  }
}
