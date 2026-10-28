/**
 * The shape of one persisted query in the registry (ops/*.ts).
 *
 * Reddit's app GraphQL (gql-fed) only runs documents it already knows, named
 * by their sha256 hash. Janus can't send query text, so the registry is the
 * whole contract: which hash, which data field holds the answer, whether a
 * guest may ask, and what a null answer means.
 */

export type GqlKind = "query" | "mutation";

/** "any": works signed out. "user": a guest is refused before sending. */
export type GqlAuth = "any" | "user";

export interface GqlOperationDef {
  /** sha256 of the persisted document: 64 lowercase hex. */
  hash: string;
  kind: GqlKind;
  auth: GqlAuth;
  /** The data key holding the result (mutations: the payload field). */
  root: string;
  /**
   * What `data[root] === null` with no error on it means. Unset is "empty":
   * the null goes back to the caller.
   */
  onNullRoot?: "not_found" | "not_authenticated" | "empty";
  /**
   * Mutations only (queries always are): safe to resend after a timeout or a
   * 5xx. A mutation that creates something must say false.
   */
  idempotent?: boolean;
  /** The name sent on the wire, when it isn't the registry key (backups). */
  operationName?: string;
  /**
   * A registry key tried once, with the same variables, when this hash is
   * dead or switched off: another app version's document for the same op.
   */
  backup?: string;
  /** Per-request timeout. Default: 25 s for a query, 20 s for a mutation. */
  timeoutMs?: number;
}
