import {
  ForbiddenError,
  NotAuthenticatedError,
  NotFoundError,
  ParseError,
} from "../../../core/errors";

/**
 * The app API's failures, as subclasses of the errors routes.ts already
 * treats as a route block (ParseError, NotAuthenticatedError,
 * ForbiddenError). The runner can move to the next route without knowing
 * about gql, and `reason` says what happened for telemetry (the runner
 * reports it as the block's code).
 */

/** One entry of a GraphQL `errors` array. `code` is a number at times (0). */
export interface GqlErrorItem {
  message: string;
  path?: (string | number)[];
  extensions?: { code?: string | number; [k: string]: unknown };
}

export type GqlFailure =
  | "hash_dead"
  | "validation"
  | "bad_variables"
  | "not_json"
  | "no_data"
  | "auth_required"
  | "token_rejected"
  | "edge_block"
  | "ua_block"
  | "forbidden"
  | "wrong_account"
  | "mint_cooldown"
  | "mint_failed";

/** Reddit no longer knows this persisted query: the hash was retired. */
export class GqlHashError extends ParseError {
  readonly op: string;
  readonly hash: string;
  readonly reason = "hash_dead" as const;
  constructor(op: string, hash: string) {
    super(`Reddit retired its app query ${op}.`, hash.slice(0, 8));
    this.op = op;
    this.hash = hash;
  }
}

const SCHEMA_MESSAGES = {
  validation: (op: string) => `Reddit's app API refused ${op}.`,
  bad_variables: (op: string) => `Reddit's app API rejected ${op}'s input.`,
  not_json: () => "Reddit sent a web page where app data was expected.",
  no_data: (op: string) => `Reddit's app API returned nothing for ${op}.`,
};

/**
 * The request or its answer doesn't fit the document Janus expects: a
 * variable Reddit rejects, a validation error, a page that isn't JSON, a
 * missing result. Usually Reddit changed something under a live hash.
 */
export class GqlSchemaError extends ParseError {
  readonly op: string;
  readonly reason: "validation" | "bad_variables" | "not_json" | "no_data";
  readonly errors: GqlErrorItem[];
  readonly status: number;
  constructor(
    op: string,
    reason: GqlSchemaError["reason"],
    opts: { errors?: GqlErrorItem[]; status?: number } = {},
  ) {
    super(SCHEMA_MESSAGES[reason](op), opts.errors?.[0]?.message);
    this.op = op;
    this.reason = reason;
    this.errors = opts.errors ?? [];
    this.status = opts.status ?? 200;
  }
}

/** The app API needs a signed-in token for this, and didn't get one. */
export class GqlAuthError extends NotAuthenticatedError {
  readonly op: string;
  readonly reason = "auth_required" as const;
  constructor(
    op: string,
    message = "Reddit's app API needs a signed-in account for this.",
  ) {
    super(message);
    this.op = op;
  }
}

const FORBIDDEN_MESSAGES: Record<GqlForbiddenError["reason"], string> = {
  token_rejected: "Reddit's app API turned down the web token.",
  edge_block: "Reddit blocked the app API.",
  ua_block: "Reddit blocked the app API for this browser signature.",
  forbidden: "Reddit's app API didn't allow this.",
  wrong_account: "The web session belongs to another account.",
  mint_cooldown: "Reddit's app API is waiting before asking for a token again.",
  mint_failed: "Reddit didn't issue a web token.",
};

/** Reddit (or its edge) refused the app API request. */
export class GqlForbiddenError extends ForbiddenError {
  readonly op: string;
  readonly reason:
    | "token_rejected"
    | "edge_block"
    | "ua_block"
    | "forbidden"
    | "wrong_account"
    | "mint_cooldown"
    | "mint_failed";
  constructor(
    op: string,
    reason: GqlForbiddenError["reason"],
    message?: string,
  ) {
    super(message ?? FORBIDDEN_MESSAGES[reason]);
    this.op = op;
    this.reason = reason;
  }
}

/** One entry of a mutation payload's `errors` or `fieldErrors`. */
export interface GqlPayloadError {
  message?: string;
  code?: string;
  field?: string;
  [k: string]: unknown;
}

/**
 * Reddit ran the op and said no: a title too long, an id it doesn't know.
 * The message names the op for logs and tests; `redditReason` is Reddit's
 * own words for the user (ui/writeErrors.ts), undefined when it gave none.
 * The payload's `errors` and `fieldErrors` come along, so a write can tell a
 * captcha from a real refusal by code or field, as Hydra does.
 */
export class GqlRejectedError extends NotFoundError {
  readonly op: string;
  readonly redditReason?: string;
  readonly errors: GqlPayloadError[];
  readonly fieldErrors: GqlPayloadError[];
  constructor(
    op: string,
    redditReason: string | undefined,
    opts: { errors?: GqlPayloadError[]; fieldErrors?: GqlPayloadError[] } = {},
  ) {
    super(`Reddit rejected ${op}: ${redditReason ?? "rejected"}`);
    this.op = op;
    this.redditReason = redditReason;
    this.errors = opts.errors ?? [];
    this.fieldErrors = opts.fieldErrors ?? [];
  }
}

/** A persisted query Reddit no longer knows, whatever error class carries it. */
export function isGqlHashDead(e: unknown): boolean {
  return (e as { reason?: unknown } | null)?.reason === "hash_dead";
}
