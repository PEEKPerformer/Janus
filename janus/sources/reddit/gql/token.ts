import { SessionSwitchError } from "../../../core/errors";
import { b64decode } from "../cursor";
import { preflight } from "../routeMarks";
import type { RawResponse, RedditTransport } from "../transport";
import type { GqlEvent } from "./context";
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
 * Both endpoints hand back the jar's token while it is valid, so a forced
 * mint clears the cookie first.
 *
 * What keeps it safe:
 *  - A token is kept per account (and epoch), so one account's token never
 *    goes out for another. `reset()` on every account change drops them, and
 *    a mint that resolves after a reset is thrown away.
 *  - A signed-in account never uses a guest token: the session behind it
 *    is dead, and every read would quietly be the logged-out one.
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

  /** A fresh token for the current account: memory, then the jar, then a mint. */
  async get(t: RedditTransport, o: MintOptions = {}): Promise<WebToken> {
    const epoch = this.epoch;
    const acct = this.deps.account();
    const key = o.expectUser ? EXPECT_USER : acct.id;
    const wantUser = !!o.expectUser || !acct.isGuest;
    const hit = this.fresh(key);
    if (hit) return hit;
    const inFlight = this.pending.get(this.slot(key));
    if (inFlight) return inFlight;
    const jar = await this.cookie("token_v2");
    const found = await this.fromJar(jar, key, wantUser, epoch);
    if (found) return found;
    return this.mint(t, key, wantUser, !!jar, o, "token_minted");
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
    const acct = this.deps.account();
    const key = o.expectUser ? EXPECT_USER : acct.id;
    const inFlight = this.pending.get(this.slot(key));
    if (inFlight) return inFlight;
    const hit = this.fresh(key);
    if (hit && hit.value !== failed.value) return hit;
    if (
      failed.mintedAt !== undefined &&
      this.now() - failed.mintedAt < MIN_AGE_FOR_REFRESH_MS
    )
      throw new TokenRejectedRecentlyError();
    this.cached.delete(key);
    const wantUser = !!o.expectUser || !acct.isGuest;
    return this.mint(t, key, wantUser, true, o, "token_refreshed");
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

  private slot(key: string): string {
    return `${this.epoch}|${key}`;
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
    if (this.epoch !== epoch) throw new SessionSwitchError();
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

  /** One mint per epoch + key at a time; later callers share it. */
  private mint(
    t: RedditTransport,
    key: string,
    wantUser: boolean,
    clearJar: boolean,
    o: MintOptions,
    outcome: "token_minted" | "token_refreshed",
  ): Promise<WebToken> {
    const slot = this.slot(key);
    const inFlight = this.pending.get(slot);
    if (inFlight) return inFlight;
    const run: Promise<WebToken> = this.mintOnce(
      t,
      key,
      wantUser,
      clearJar,
      o,
      outcome,
    ).finally(() => {
      if (this.pending.get(slot) === run) this.pending.delete(slot);
    });
    this.pending.set(slot, run);
    return run;
  }

  private async mintOnce(
    t: RedditTransport,
    key: string,
    wantUser: boolean,
    clearJar: boolean,
    o: MintOptions,
    outcome: "token_minted" | "token_refreshed",
  ): Promise<WebToken> {
    const epoch = this.epoch;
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
    let value = await this.svcToken(t, o.signal);
    if (!usable(value)) {
      // The first answer may have set a guest token: Hydra's way only mints
      // when the request carries none.
      await this.clear("token_v2");
      value = (await this.graphqlMint(t, o.signal)) ?? value;
    }
    const browserMint = this.deps.browserMint;
    if (!usable(value) && wantUser && browserMint)
      value =
        (await Promise.resolve()
          .then(browserMint)
          .catch(() => undefined)) ?? value;
    if (this.epoch !== epoch) throw new SessionSwitchError();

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
      // The hidden browser's store can hold another account than the jar.
      const sub = sessionAccountId(await this.cookie("reddit_session"));
      if (sub && claims.lid !== sub) {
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

  /** The token from `/svc/shreddit/token`'s body, retrying a stale csrf once. */
  private async svcToken(
    t: RedditTransport,
    signal?: AbortSignal,
  ): Promise<string | undefined> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const csrf = (await this.cookie("csrf_token")) ?? "";
      const res = await this.post(
        t,
        "/svc/shreddit/token",
        JSON.stringify({ csrf_token: csrf }),
        signal,
      );
      if (res.status >= 200 && res.status < 300) return tokenField(res.text);
      // A csrf that doesn't match the cookie: the 400 set a new cookie.
      if (res.status !== 400) return undefined;
    }
    return undefined;
  }

  /** Hydra's mint: Reddit refuses the empty body but sets the cookie. */
  private async graphqlMint(
    t: RedditTransport,
    signal?: AbortSignal,
  ): Promise<string | undefined> {
    await this.post(t, "/svc/shreddit/graphql", "{}", signal);
    return this.cookie("token_v2");
  }

  /** Through the caller's transport view, so the shared budget covers it. */
  private post(
    t: RedditTransport,
    path: string,
    body: string,
    signal?: AbortSignal,
  ): Promise<RawResponse> {
    return t.request<RawResponse>(`${WWW}${path}`, {
      method: "POST",
      rawBody: body,
      headers: MINT_HEADERS,
      parse: "raw",
      signal,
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
