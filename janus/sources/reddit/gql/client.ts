import { NetworkError, SessionSwitchError } from "../../../core/errors";
import {
  ambientPriority,
  RequestDeferredError,
  type RequestPriority,
} from "../../../core/requestBudget";
import { isPreflight, preflight, refused, upstream } from "../routeMarks";
import {
  isTimeoutError,
  type RawResponse,
  type RedditTransport,
} from "../transport";
import { classifyGqlResponse, type Classified } from "./classify";
import type { GqlEvent, GqlResult, GqlRunOptions } from "./context";
import { GqlAuthError, GqlForbiddenError, GqlHashError } from "./errors";
import {
  GQL_HOST_URLS,
  gqlHosts,
  gqlOperation,
  gqlOpOff,
  gqlOpUsable,
  markHashDead,
  type GqlOpName,
  type ResolvedGqlOp,
} from "./operations";
import type { GqlRateWindow } from "./rateWindow";
import {
  loidAccountId,
  TokenRejectedRecentlyError,
  type WebToken,
  type WebTokenManager,
} from "./token";

/**
 * Sends one persisted query to Reddit's app API and says what came back
 * (after Hydra's api/gql/GqlApi.ts).
 *
 * Before anything goes out it checks, in order: the op is usable (its hash
 * not known dead, else its backup document; switched off by the remote
 * file, nothing at all, not even the backup), the app API's own rate window has room at this
 * priority, and a guest isn't asking for a signed-in op. Each of those
 * refusals is a preflight, so the route runner moves on and counts no
 * block.
 *
 * Then the request: the token as bearer, a guest's loid (it picks the
 * per-device rate bucket, not the shared per-IP one; an account's request
 * goes without, as Hydra's do), raw mode so a 400,
 * 401 or 403 comes back with its body, and the op's own timeout (big
 * threads outlast safeFetch's 10 s). classify.ts decides what the answer
 * means. On top of that, here:
 *  - A 401, or an edge page's 403, gets one fresh token and one resend.
 *    A token minted under a minute ago isn't refreshed: Reddit refusing a
 *    token that new is the edge blocking us, not the token going stale.
 *  - A retired hash is remembered (by hash, for 6 h) and the op's backup
 *    document is tried once. Nothing ran, so this holds for writes too.
 *  - A query that gets no answer in time is a backend failure, so the read
 *    moves on (`noAnswer`), and so does a mutation that's harmless to repeat.
 */

const QUERY_TIMEOUT_MS = 25_000;
const MUTATION_TIMEOUT_MS = 20_000;

export interface GqlClientDeps {
  tokens: WebTokenManager;
  /** The jar's loid cookie (sent as X-Reddit-Loid). */
  loid(): Promise<string | undefined>;
  window: GqlRateWindow;
  /** The adapter's identity now: a guest is refused signed-in ops. */
  account(): { isGuest: boolean };
  /** Events no call routed elsewhere (see `run`'s `onEvent`). */
  onEvent?: (e: GqlEvent) => void;
  now?: () => number;
}

export interface GqlCallOptions extends GqlRunOptions {
  signal?: AbortSignal;
  /** Default: the transport view's own tier, else interactive. */
  priority?: RequestPriority;
  /** Where this call's events go (the ctx tags them with its route op). */
  onEvent?: (e: GqlEvent) => void;
}

interface Exchange<T> {
  res: RawResponse;
  verdict: Classified<T>;
}

export class GqlClient {
  readonly tokens: WebTokenManager;
  readonly window: GqlRateWindow;
  private readonly deps: GqlClientDeps;
  private readonly reported = new Set<string>();
  /** A loid gql-fed named in x-reddit-loid when the jar had none, by lid. */
  private headerLoid?: { value: string; lid: string };

  constructor(deps: GqlClientDeps) {
    this.deps = deps;
    this.tokens = deps.tokens;
    this.window = deps.window;
  }

  /** Run a persisted op. Throws the classified error (classify.ts). */
  async run<T = any>(
    transport: RedditTransport,
    op: GqlOpName,
    variables: Record<string, unknown>,
    opts: GqlCallOptions = {},
  ): Promise<GqlResult<T>> {
    const name = this.pick(op, opts);
    const first = await this.exchange<T>(transport, name, variables, opts);
    if (first.verdict.ok) return first.verdict.result;
    if (!first.verdict.hashDead) throw first.verdict.error;
    // A retired hash ran nothing, so even a write may try the backup once.
    markHashDead(name, (first.verdict.error as GqlHashError).hash);
    const backup = name === op ? this.backupOf(op, opts) : undefined;
    if (!backup) throw first.verdict.error;
    this.report(
      { kind: "op", op, outcome: "backup_used", code: backup },
      opts.onEvent,
    );
    const retry = await this.exchange<T>(transport, backup, variables, opts);
    if (retry.verdict.ok) return retry.verdict.result;
    if (retry.verdict.hashDead)
      markHashDead(backup, (retry.verdict.error as GqlHashError).hash);
    throw retry.verdict.error;
  }

  /**
   * The response body as Reddit sent it, for the capture tool. The same
   * checks and token handling as `run`; the request (and so the token) is
   * never part of it.
   */
  async runRaw(
    transport: RedditTransport,
    op: GqlOpName,
    variables: Record<string, unknown>,
    opts: GqlCallOptions = {},
  ): Promise<string> {
    const name = this.pick(op, opts);
    return (await this.exchange(transport, name, variables, opts)).res.text;
  }

  /**
   * Report an event once per op, outcome and code for this client's life
   * (like routes.ts' report()), to `sink` or the client's own.
   */
  report(e: GqlEvent, sink = this.deps.onEvent): void {
    const key = `${e.kind === "op" ? e.op : "token"}|${e.outcome}|${e.code ?? ""}`;
    if (this.reported.has(key)) return;
    this.reported.add(key);
    try {
      sink?.(e);
    } catch {
      /* telemetry never changes the outcome */
    }
  }

  /**
   * The op itself, else its usable backup, else a preflight. An op switched
   * off has no backup: the kill switch is for a document that misbehaves,
   * and its backup is the same request in another app version's words.
   */
  private pick(op: GqlOpName, opts: GqlCallOptions): GqlOpName {
    if (gqlOpUsable(op)) return op;
    const backup = gqlOpOff(op) ? undefined : this.backupOf(op, opts);
    if (!backup) throw preflight(new GqlHashError(op, gqlOperation(op).hash));
    this.report(
      { kind: "op", op, outcome: "backup_used", code: backup },
      opts.onEvent,
    );
    return backup;
  }

  private backupOf(op: GqlOpName, opts: GqlCallOptions): GqlOpName | undefined {
    const backup = gqlOperation(op).backup as GqlOpName | undefined;
    return backup && !opts.noBackup && gqlOpUsable(backup) ? backup : undefined;
  }

  /** One op on the wire: the checks, the request, one refresh if it asks. */
  private async exchange<T>(
    transport: RedditTransport,
    name: GqlOpName,
    variables: Record<string, unknown>,
    opts: GqlCallOptions,
  ): Promise<Exchange<T>> {
    const op = gqlOperation(name);
    const host = gqlHosts()[0];
    const priority =
      opts.priority ?? transport.priority ?? ambientPriority() ?? "interactive";
    const room = this.window.allow(host, priority);
    if (!room.ok)
      throw preflight(new RequestDeferredError(room.retryAfterSeconds));
    if (op.auth === "user" && !opts.expectUser && this.deps.account().isGuest)
      throw preflight(new GqlAuthError(name));
    try {
      return await this.onWire<T>(
        transport,
        host,
        op,
        variables,
        opts,
        priority,
      );
    } catch (e) {
      throw noAnswer(op, e);
    }
  }

  /** The token, the request, and one refresh and resend if the answer asks. */
  private async onWire<T>(
    transport: RedditTransport,
    host: ReturnType<typeof gqlHosts>[number],
    op: ResolvedGqlOp,
    variables: Record<string, unknown>,
    opts: GqlCallOptions,
    priority: RequestPriority,
  ): Promise<Exchange<T>> {
    const token = await this.tokens.get(transport, {
      signal: opts.signal,
      expectUser: opts.expectUser,
    });
    const sendWith = (t: WebToken) =>
      this.send(transport, host, op, variables, t, opts, priority);
    let res = await sendWith(token);
    let verdict = classifyGqlResponse<T>(op, res);
    if (!verdict.ok && verdict.refresh) {
      const again = await this.refreshed(transport, token, opts);
      if (again) {
        res = await sendWith(again);
        verdict = classifyGqlResponse<T>(op, res);
      } else if (again === null) verdict = this.recentlyRejected(op, verdict);
    }
    if (verdict.event) this.report(verdictEvent(op, verdict), opts.onEvent);
    return { res, verdict };
  }

  /**
   * A new token after a 401 or an edge 403: the token, null when the
   * refused one was minted under a minute ago, undefined when no new token
   * can be had now (a mint cooling down; the answer stands).
   */
  private async refreshed(
    transport: RedditTransport,
    token: WebToken,
    opts: GqlCallOptions,
  ): Promise<WebToken | null | undefined> {
    try {
      return await this.tokens.refresh(transport, token, {
        signal: opts.signal,
        expectUser: opts.expectUser,
      });
    } catch (e) {
      if (e instanceof TokenRejectedRecentlyError) return null;
      if (isPreflight(e)) return undefined;
      throw e;
    }
  }

  /** Reddit refused a token it issued under a minute ago. */
  private recentlyRejected<T>(
    op: ResolvedGqlOp,
    failed: Extract<Classified<T>, { ok: false }>,
  ): Classified<T> {
    // An edge page for a brand-new token: the edge is blocking us.
    if (failed.refresh === "edge")
      return {
        ok: false,
        error: refused(new GqlForbiddenError(op.name, "edge_block")),
        event: "edge_block",
      };
    return { ok: false, error: refused(new GqlAuthError(op.name)) };
  }

  private async send(
    transport: RedditTransport,
    host: ReturnType<typeof gqlHosts>[number],
    op: ResolvedGqlOp,
    variables: Record<string, unknown>,
    token: WebToken,
    opts: GqlCallOptions,
    priority: RequestPriority,
  ): Promise<RawResponse> {
    const loid = await this.loidFor(token);
    this.assertSendable(op, token);
    const res = await transport.request<RawResponse>(GQL_HOST_URLS[host], {
      method: "POST",
      rawBody: JSON.stringify({
        operationName: op.operationName,
        variables,
        extensions: { persistedQuery: { version: 1, sha256Hash: op.hash } },
      }),
      headers: {
        Authorization: `Bearer ${token.value}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        ...(loid ? { "X-Reddit-Loid": loid } : {}),
      },
      parse: "raw",
      signal: opts.signal,
      priority,
      idempotent: op.kind === "query" || op.idempotent === true,
      // A query, a vote or a save that times out goes to the next route
      // rather than waiting out three more timeouts here (noAnswer).
      resendOnTimeout: false,
      timeoutMs:
        opts.timeoutMs ??
        op.timeoutMs ??
        (op.kind === "query" ? QUERY_TIMEOUT_MS : MUTATION_TIMEOUT_MS),
      rateLimitSink: (h, status) => this.window.observe(host, h, status),
    });
    if (!loid) this.learnLoid(res, token);
    return res;
  }

  /**
   * The token about to go out, checked after the last wait before sending:
   * it is from the session in place (else a SessionSwitchError: a call
   * started before a logout or a switch never lands under the next one),
   * and a write or a signed-in read only ever goes with a signed-in token.
   * A guest token answers some writes `ok: true` while doing nothing.
   */
  private assertSendable(op: ResolvedGqlOp, token: WebToken): void {
    if (!this.tokens.isCurrent(token)) throw new SessionSwitchError();
    if ((op.kind === "mutation" || op.auth === "user") && token.kind !== "user")
      throw preflight(new GqlAuthError(op.name));
  }

  /**
   * A guest's loid: the jar's, else one gql-fed named for this token's lid.
   * None for an account's token, which says by itself who is asking: the
   * jar's loid may be left from whoever used it before.
   */
  private async loidFor(token: WebToken): Promise<string | undefined> {
    if (token.kind === "user") return undefined;
    let jar: string | undefined;
    try {
      jar = (await this.deps.loid()) || undefined;
    } catch {
      jar = undefined;
    }
    if (jar) return jar;
    return this.headerLoid?.lid === token.lid
      ? this.headerLoid.value
      : undefined;
  }

  /**
   * A token minted on a jar with no loid carries a fresh pseudo-loid, and
   * gql-fed echoes it in x-reddit-loid. Sending it back keeps this device
   * in its own rate bucket.
   */
  private learnLoid(res: RawResponse, token: WebToken): void {
    const value = res.headers["x-reddit-loid"];
    if (value && token.lid && loidAccountId(value) === token.lid)
      this.headerLoid = { value, lid: token.lid };
  }
}

/**
 * An op that got no answer in time, its token's request included. The
 * network is most likely up and Reddit slow, so it reads as a backend
 * failure: the read moves to the next route instead of ending as offline.
 * So does a write that's harmless to repeat (a vote, a save), but with no
 * status: when every other route refuses it too, it's still a timeout to its
 * caller, and a vote waits in the outbox. A connection that failed outright
 * stays what it is, and so does the timeout of a write that creates
 * something: it may have landed, and nothing may send it again.
 */
function noAnswer(op: ResolvedGqlOp, e: unknown): unknown {
  if (!isTimeoutError(e)) return e;
  const query = op.kind === "query";
  return query || op.idempotent
    ? upstream(
        new NetworkError(
          "Reddit's app API timed out.",
          query ? 504 : undefined,
        ),
      )
    : e;
}

/**
 * The telemetry a verdict carries, with what says which document or why.
 * The fake ctx (testing/fakeCtx.ts) reports through it too, so area tests
 * see the events production sends.
 */
export function verdictEvent(
  op: ResolvedGqlOp,
  verdict: Classified<unknown>,
): GqlEvent {
  const outcome = verdict.event!;
  if (outcome === "hash_dead")
    return { kind: "op", op: op.name, outcome, code: op.hash.slice(0, 8) };
  const reason = !verdict.ok
    ? (verdict.error as { reason?: unknown }).reason
    : undefined;
  return typeof reason === "string" && outcome === "schema_error"
    ? { kind: "op", op: op.name, outcome, code: reason }
    : { kind: "op", op: op.name, outcome };
}
