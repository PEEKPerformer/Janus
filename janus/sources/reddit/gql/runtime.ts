import type { AccountRef } from "../../../core/adapter";
import { NetworkError } from "../../../core/errors";
import type { JanusId } from "../../../core/ids";
import type { Post } from "../../../core/model";
import { preflight } from "../routeMarks";
import { isTimeoutError, type RedditTransport } from "../transport";
import { assertMutationOk } from "./classify";
import { GqlClient } from "./client";
import {
  createSessionCache,
  type GqlCtx,
  type GqlEvent,
  type GqlStatus,
} from "./context";
import { GqlAuthError } from "./errors";
import {
  gqlHosts,
  gqlOperation,
  gqlRegistryStatus,
  type GqlOpName,
} from "./operations";
import { GqlRateWindow } from "./rateWindow";
import {
  sessionAccountId,
  tokenClaims,
  WebTokenManager,
  type WebTokenDeps,
} from "./token";

/**
 * What the Reddit adapter holds for the app API route: one token manager,
 * one rate window and one client for the adapter's life, and a GqlCtx per
 * call that carries that call's transport view (its priority), its route
 * op for telemetry and its abort signal.
 *
 * Every write goes through `ctx.mutate`, which checks first that the
 * token is a signed-in one for this session. A guest token answers some
 * writes (save, subscribe, block) `ok: true` while doing nothing, so a
 * lapsed session would otherwise report a save that never happened. The
 * check lives here, once, so no write can skip it.
 */

export interface GqlRuntimeDeps
  extends Omit<WebTokenDeps, "account" | "onEvent"> {
  account(): AccountRef;
  /** Telemetry. `routeOp` is the call's route op, or "token" for token events. */
  onEvent(e: GqlEvent, routeOp: string): void;
  /** Tests: a client with its own token manager and window. */
  client?: GqlClient;
}

export interface GqlCtxOptions {
  /** A RouteOp or "write:<endpoint>", for telemetry. */
  routeOp: string;
  signal?: AbortSignal;
  remember(posts: Post[]): Post[];
  postMeta(id: JanusId): { sub: string; permalink?: string } | undefined;
}

export interface GqlRuntime {
  ctx(transport: RedditTransport, opts: GqlCtxOptions): GqlCtx;
  /** A user token for the oauth write route's bearer, or undefined. */
  userBearer(transport: RedditTransport): Promise<string | undefined>;
  status(): GqlStatus;
  /** The account changed: tokens and session caches go; the window stays. */
  reset(): void;
  /** One op's response body for the capture tool. Never the token. */
  diagnostics(
    transport: RedditTransport,
    op: GqlOpName,
    variables: Record<string, unknown>,
  ): Promise<string>;
}

/** A real token_v2 (they all start with {"alg"). */
const JWT = /eyJhbGci[\w-]*\.[\w-]*\.[\w-]*/g;

export function createGqlRuntime(deps: GqlRuntimeDeps): GqlRuntime {
  const now = deps.now ?? Date.now;
  const client: GqlClient =
    deps.client ??
    new GqlClient({
      tokens: new WebTokenManager({
        webCookie: deps.webCookie,
        clearWebCookie: deps.clearWebCookie,
        browserMint: deps.browserMint,
        account: () => deps.account(),
        now,
        onEvent: (e) => client.report(e, (x) => deps.onEvent(x, "token")),
      }),
      window: new GqlRateWindow(now),
      loid: () => deps.webCookie("loid"),
      account: () => deps.account(),
      now,
    });
  const cache = createSessionCache();

  const cookie = async (name: string) => {
    try {
      return (await deps.webCookie(name)) || undefined;
    } catch {
      return undefined;
    }
  };

  /**
   * Refuse a write before anything is sent unless the token is a signed-in
   * one for this session: the account isn't the guest, the token's subject
   * isn't a loid, and its account is reddit_session's when that is
   * readable.
   */
  async function assertSignedIn(
    transport: RedditTransport,
    op: GqlOpName,
    signal?: AbortSignal,
  ): Promise<void> {
    if (deps.account().isGuest) throw preflight(new GqlAuthError(op));
    const token = await client.tokens
      .get(transport, { signal })
      .catch((e: unknown) => {
        // The token's request got no answer in time. The write itself hadn't
        // gone out: another route may send it, and nobody should hear that
        // it may have landed (app/outbox.ts), as a timeout says.
        throw isTimeoutError(e)
          ? preflight(new NetworkError("Network request failed"))
          : e;
      });
    const claims = tokenClaims(token.value);
    if (!claims || claims.sub === "loid")
      throw preflight(
        new GqlAuthError(op, "Reddit's web session has expired."),
      );
    const sub = sessionAccountId(await cookie("reddit_session"));
    if (sub && claims.lid !== sub)
      throw preflight(
        new GqlAuthError(op, "The web session belongs to another account."),
      );
  }

  return {
    ctx(transport, opts) {
      // The client reports each event once; this is where it goes.
      const sink = (e: GqlEvent) => deps.onEvent(e, opts.routeOp);
      const event = (e: GqlEvent) => client.report(e, sink);
      const call = { signal: opts.signal, onEvent: sink };
      return {
        run(op, variables, o = {}) {
          // A request other calls join runs on no one caller's signal or
          // priority (context.ts, `shared`).
          return client.run(
            transport,
            op,
            variables,
            o.shared
              ? { ...o, onEvent: sink, priority: "interactive" }
              : { ...o, ...call },
          );
        },
        async mutate<T = Record<string, unknown>>(
          op: GqlOpName,
          variables: Record<string, unknown>,
        ): Promise<T> {
          await assertSignedIn(transport, op, opts.signal);
          const result = await client.run(transport, op, variables, call);
          return assertMutationOk(gqlOperation(op), result) as T;
        },
        assertSignedIn: (op) => assertSignedIn(transport, op, opts.signal),
        account: () => deps.account(),
        signal: opts.signal,
        remember: opts.remember,
        postMeta: opts.postMeta,
        cache,
        budgetLow: () => client.window.low(gqlHosts()[0]),
        now,
        event,
      };
    },

    userBearer: (transport) => client.tokens.userBearer(transport),

    status() {
      const token = client.tokens.snapshot();
      const registry = gqlRegistryStatus();
      return {
        tokenKind: token.kind,
        tokenExpiresInSec: token.expiresInSec,
        mintFailures: token.mintFailures,
        lastError: token.lastError?.replace(JWT, "<token>"),
        window: client.window.status(),
        deadOps: registry.deadOps,
        offOps: registry.offOps,
      };
    },

    reset() {
      client.tokens.reset();
      cache.clear();
    },

    async diagnostics(transport, op, variables) {
      const text = await client.runRaw(transport, op, variables, {
        onEvent: (e) => deps.onEvent(e, "other"),
      });
      // Reddit has no reason to echo the bearer, but the capture is shared.
      let token: string | undefined;
      try {
        token = (await client.tokens.get(transport)).value;
      } catch {
        token = undefined;
      }
      const scrubbed = token ? text.split(token).join("<token>") : text;
      return scrubbed.replace(JWT, "<token>");
    },
  };
}
