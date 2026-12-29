import {
  NetworkError,
  NotFoundError,
  RateLimitError,
} from "../../../core/errors";
import { finalAnswer, refused, upstream } from "../routeMarks";
import { parseRetryAfter } from "../transport";
import type { GqlOpOutcome, GqlResult } from "./context";
import {
  GqlAuthError,
  GqlForbiddenError,
  GqlHashError,
  GqlRejectedError,
  GqlSchemaError,
  type GqlErrorItem,
  type GqlPayloadError,
} from "./errors";
import type { ResolvedGqlOp } from "./operations";

/**
 * What one gql-fed response means. The one place that decides it.
 *
 * gql-fed's status codes don't follow HTTP: a retired hash is a 200 in
 * text/plain, a bad variable a 400 with a JSON body, a guest asking for the
 * account's own data a 200 with `identity: null` and no error at all. So
 * the body is parsed whatever the Content-Type says, and the answer is read
 * off status, `data` and `errors` together.
 *
 * Every error that provably never ran (router 400s, 401/403, a retired hash)
 * is marked `refused`, so a write that must not repeat may still try another
 * route. A 2xx Janus can't read is not: it may have landed.
 */

export interface RawGqlResponse {
  status: number;
  text: string;
  /** Lower-cased header names. */
  headers: Record<string, string>;
}

export type Classified<T> =
  | { ok: true; result: GqlResult<T>; event?: GqlOpOutcome }
  | {
      ok: false;
      error: Error;
      /** Worth one retry with a fresh token: "auth" (401-like), "edge" (403 page). */
      refresh?: "auth" | "edge";
      event?: GqlOpOutcome;
      hashDead?: boolean;
    };

type Failure = Extract<Classified<unknown>, { ok: false }>;

const isObject = (v: unknown): v is Record<string, any> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const codeOf = (e: GqlErrorItem) => e.extensions?.code;
const messageOf = (e: GqlErrorItem) => String(e.message ?? "");

/** Reddit's backend fell over behind a working edge (seen as code 0). */
function isUpstreamItem(e: GqlErrorItem): boolean {
  const code = codeOf(e);
  return (
    code === 0 ||
    code === "0" ||
    code === "UPSTREAM_TIMEOUT" ||
    /internal error/i.test(messageOf(e))
  );
}

/**
 * The router's call to a backend service failed ("HTTP fetch failed from
 * 'graphql-go': 504: Gateway Timeout", "…: request timed out"). The
 * service may have run the op before it failed; only one that answered a
 * 4xx turned the call down.
 */
function isSubrequestItem(e: GqlErrorItem): boolean {
  return codeOf(e) === "SUBREQUEST_HTTP_ERROR";
}
const subrequestRefused = (e: GqlErrorItem) => /: 4\d\d\b/.test(messageOf(e));

/** The router turned a variable down (wrong type, missing, bad enum). */
function isVariableItem(e: GqlErrorItem): boolean {
  const code = codeOf(e);
  return (
    (typeof code === "string" && code.startsWith("VALIDATION_")) ||
    (code === "INVALID_INPUT" && e.path?.[0] === "variable")
  );
}

const upstreamError = () =>
  upstream(new NetworkError("Reddit's app API failed.", 502));

/**
 * An error Reddit pinned to a result field that came back null: what it
 * means for that field. `op` names the error, `wire` goes in messages.
 * `nested`: the field sits under a root that came back (a feed's
 * `elements`), so an input error there is no verdict on the whole op.
 */
function fieldFailure(
  op: string,
  wire: string,
  item: GqlErrorItem,
  nested = false,
): Failure {
  const code = codeOf(item);
  if (code === "NOT_AUTHENTICATED")
    return { ok: false, error: refused(new GqlAuthError(op)), refresh: "auth" };
  if (code === "FORBIDDEN")
    return {
      ok: false,
      error: refused(new GqlForbiddenError(op, "forbidden")),
    };
  if (code === "NOT_FOUND") return { ok: false, error: new NotFoundError() };
  if (
    isUpstreamItem(item) ||
    (isSubrequestItem(item) && !subrequestRefused(item))
  )
    return { ok: false, error: upstreamError(), event: "upstream_error" };
  // An input Reddit checked while running the op (a sub that doesn't
  // exist, "Invalid ID(s)"): a real answer, the same on every route.
  if (!nested && (code === "INVALID_INPUT" || code === undefined))
    return {
      ok: false,
      error: finalAnswer(
        new GqlRejectedError(wire, messageOf(item), {
          errors: [
            {
              message: messageOf(item),
              code: code == null ? undefined : String(code),
            },
          ],
        }),
      ),
    };
  return {
    ok: false,
    error: new GqlSchemaError(op, "no_data", { errors: [item] }),
  };
}

/**
 * A mutation whose answer was nulled by an error below its root (one field
 * of the new comment): the write ran, and only reading it back failed.
 * Whatever the error's code says is about that field, so it's no refusal:
 * a comment mustn't go out again, on this route or the next.
 */
function ranUnread(
  op: ResolvedGqlOp,
  errors: GqlErrorItem[],
): Failure | undefined {
  const below = errors.find(
    (e) => e.path?.[0] === op.root && (e.path?.length ?? 0) > 1,
  );
  return op.kind === "mutation" && below
    ? {
        ok: false,
        error: new GqlSchemaError(op.name, "no_data", { errors: [below] }),
        event: "schema_error",
      }
    : undefined;
}

/** A 2xx with no `data` at all: the op never ran, or the backend failed. */
function noDataFailure(
  op: ResolvedGqlOp,
  errors: GqlErrorItem[],
  status: number,
): Failure {
  const first = errors[0];
  if (
    first &&
    !first.path &&
    /persisted query not found/i.test(messageOf(first))
  )
    return {
      ok: false,
      error: refused(new GqlHashError(op.name, op.hash)),
      hashDead: true,
      event: "hash_dead",
    };
  const codes = errors.map(codeOf);
  if (codes.includes("NOT_AUTHENTICATED"))
    return {
      ok: false,
      error: refused(new GqlAuthError(op.name)),
      refresh: "auth",
    };
  if (codes.includes("FORBIDDEN"))
    return {
      ok: false,
      error: refused(new GqlForbiddenError(op.name, "forbidden")),
    };
  if (errors.some(isVariableItem))
    return {
      ok: false,
      error: refused(
        new GqlSchemaError(op.name, "bad_variables", { errors, status }),
      ),
      event: "schema_error",
    };
  // A backend that failed partway may have run the op, so it is checked
  // before anything that would call it refused.
  if (errors.some(isUpstreamItem))
    return { ok: false, error: upstreamError(), event: "upstream_error" };
  const subrequests = errors.filter(isSubrequestItem);
  if (
    codes.includes("GRAPHQL_VALIDATION_FAILED") ||
    (subrequests.length > 0 && subrequests.every(subrequestRefused))
  )
    return {
      ok: false,
      error: refused(
        new GqlSchemaError(op.name, "validation", { errors, status }),
      ),
      event: "schema_error",
    };
  // A backend call that timed out or failed with a 5xx: a write must not
  // go out again on another route, and a read moves on without counting a
  // block.
  if (subrequests.length > 0)
    return { ok: false, error: upstreamError(), event: "upstream_error" };
  return {
    ok: false,
    error: new GqlSchemaError(op.name, "no_data", { errors, status }),
  };
}

export function classifyGqlResponse<T>(
  op: ResolvedGqlOp,
  res: RawGqlResponse,
): Classified<T> {
  const { status } = res;
  const json = parseJson(res.text);
  const body = isObject(json) ? json : undefined;
  const errors: GqlErrorItem[] = Array.isArray(body?.errors)
    ? (body.errors.filter(isObject) as GqlErrorItem[])
    : [];

  // The transport keeps 429s and retryable 5xx to itself; these are what is
  // left once its retries ran out.
  if (status === 429)
    return {
      ok: false,
      error: new RateLimitError(
        parseRetryAfter(res.headers["retry-after"] ?? null),
      ),
    };
  // gql-fed answered, so the network is fine and its backend isn't: a read
  // moves to the next route without counting a block, and a write stops,
  // since it may have run.
  if (status >= 500)
    return {
      ok: false,
      error: upstream(new NetworkError(`HTTP ${status}`, status)),
      event: "upstream_error",
    };
  if (status === 401)
    return {
      ok: false,
      error: refused(new GqlAuthError(op.name)),
      refresh: "auth",
    };
  if (status === 403) {
    // Cloudflare's "browser signature banned" (error 1010) comes back as
    // JSON. A new token wouldn't change the User-Agent.
    if (Number(body?.error_code) === 1010)
      return {
        ok: false,
        error: refused(new GqlForbiddenError(op.name, "ua_block")),
        event: "ua_block",
      };
    // An edge page: a token it won't take, or a network block that looks
    // the same.
    return {
      ok: false,
      error: refused(new GqlForbiddenError(op.name, "token_rejected")),
      refresh: "edge",
    };
  }
  if (status === 400)
    return {
      ok: false,
      error: refused(
        new GqlSchemaError(
          op.name,
          errors.some(isVariableItem) ? "bad_variables" : "validation",
          { errors, status },
        ),
      ),
      event: "schema_error",
    };
  if (status >= 300)
    return {
      ok: false,
      error: refused(
        new GqlSchemaError(op.name, "no_data", { errors, status }),
      ),
    };

  if (!body)
    return {
      ok: false,
      error: new GqlSchemaError(op.name, "not_json", { status }),
    };
  const data = body.data;
  if (!isObject(data))
    return ranUnread(op, errors) ?? noDataFailure(op, errors, status);

  if (data[op.root] == null) {
    const unread = ranUnread(op, errors);
    if (unread) return unread;
    const onRoot = errors.find((e) => e.path?.[0] === op.root);
    if (onRoot) return fieldFailure(op.name, op.operationName, onRoot);
    // A null with nothing said about it: the op's own reading of a null
    // (a guest's `identity: null`, a thread that doesn't exist).
    // These ops only go out with an account's token (client.ts), so nobody
    // behind it may be about that token alone, one left in the jar. A fresh
    // one settles it: a launch signs the account out on this answer.
    if (op.onNullRoot === "not_authenticated")
      return {
        ok: false,
        error: refused(new GqlAuthError(op.name)),
        refresh: "auth",
      };
    if (op.onNullRoot === "not_found")
      return { ok: false, error: new NotFoundError() };
  }
  return {
    ok: true,
    result: { data: data as T, errors },
    event: errors.length ? "partial_data" : undefined,
  };
}

/**
 * The error a nested result field means when Reddit nulled it (an SDUI
 * feed's `elements`), or undefined when no error points at `path`. Not
 * found, not signed in, forbidden and a backend failure read as they do on
 * a root; anything else is a schema error, so another route gets to try.
 */
export function nestedFailure(
  op: string,
  errors: GqlErrorItem[],
  path: readonly string[],
): Error | undefined {
  const item = errors.find((e) => path.every((p, i) => e.path?.[i] === p));
  return item ? fieldFailure(op, op, item, true).error : undefined;
}

/**
 * A mutation's payload, or why Reddit rejected it (after Hydra's assertOk).
 * The write reached Reddit, so a rejection is final; only "not logged in"
 * is refused, since nothing ran.
 *
 * `ok` alone decides, as it does for Hydra. An `ok` can come with errors
 * beside it, from a field of the answer Reddit couldn't fill in (the new
 * comment's flair, say) as much as from a warning: the write landed all the
 * same, and calling it a failure would have the user post it again.
 */
export function assertMutationOk(
  op: ResolvedGqlOp,
  result: GqlResult<any>,
): Record<string, unknown> {
  const payload = result.data?.[op.root];
  if (isObject(payload) && payload.ok === true) return payload;
  const onRoot = result.errors.find((e) => e.path?.[0] === op.root);
  throw rejection(op, payload, onRoot?.message);
}

/** Why a payload that isn't `ok` was rejected, in Reddit's words if any. */
function rejection(
  op: ResolvedGqlOp,
  payload: any,
  onRoot?: string,
): GqlAuthError | GqlRejectedError {
  const reason: string | undefined =
    payload?.fieldErrors?.find(Boolean)?.message ??
    payload?.errors?.find(Boolean)?.message ??
    payload?.warnings?.find(Boolean)?.message ??
    onRoot ??
    undefined;
  if (reason && /not logged in|user id not found/i.test(reason))
    return refused(new GqlAuthError(op.name));
  return finalAnswer(
    new GqlRejectedError(op.operationName, reason || undefined, {
      errors: payloadErrors(payload?.errors),
      fieldErrors: payloadErrors(payload?.fieldErrors),
    }),
  );
}

/**
 * The rejection inside a payload that said `ok` all the same, or undefined
 * when it names no error. For a write whose result is missing too: a post
 * Reddit turned down can come back this way (Hydra's SubmitPost.ts reads
 * the errors before the `ok`).
 */
export function payloadRejection(
  op: ResolvedGqlOp,
  payload: { errors?: unknown; fieldErrors?: unknown },
): Error | undefined {
  const listed = [
    ...payloadErrors(payload.fieldErrors),
    ...payloadErrors(payload.errors),
  ];
  return listed.some((e) => e.message || e.code)
    ? rejection(op, payload)
    : undefined;
}

/** A payload's error list, without the nulls Reddit leaves in it. */
function payloadErrors(v: unknown): GqlPayloadError[] {
  return Array.isArray(v) ? v.filter(isObject) : [];
}
