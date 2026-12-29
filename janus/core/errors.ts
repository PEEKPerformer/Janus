/**
 * Typed errors raised by the data layer.
 *
 * A core principle of Janus: the data/transport layer NEVER performs UI side
 * effects (Hydra's api/* calls Alert.alert directly — we don't). Instead the
 * adapter throws one of these typed errors and the shell decides the UX.
 */

export type JanusErrorCode =
  | "NOT_AUTHENTICATED"
  | "CAPABILITY_UNSUPPORTED"
  | "RATE_LIMITED"
  | "GATED_CONTENT"
  | "NETWORK"
  | "PARSE"
  | "NOT_FOUND"
  | "FORBIDDEN"
  | "SESSION_SWITCH";

/**
 * What to tell the user in place of the copy their error's code gets, when
 * the answer is about the thing asked for rather than the request ("this
 * community is private"): the screen shows it as it stands.
 */
export interface ErrorAdvice {
  title: string;
  detail: string;
  /** A web page where the user can fix it. */
  link?: { label: string; url: string };
}

export class JanusError extends Error {
  readonly code: JanusErrorCode;
  readonly advice?: ErrorAdvice;
  constructor(code: JanusErrorCode, message: string, advice?: ErrorAdvice) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    if (advice) this.advice = advice;
    // Preserve prototype chain when targeting ES5-ish runtimes (Hermes).
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class NotAuthenticatedError extends JanusError {
  constructor(message = "This action requires being logged in.") {
    super("NOT_AUTHENTICATED", message);
  }
}

/** A feature the active source does not support (e.g. resolveRemoteUrl on Reddit). */
export class CapabilityError extends JanusError {
  readonly capability: string;
  constructor(capability: string) {
    super(
      "CAPABILITY_UNSUPPORTED",
      `Unsupported on this source: ${capability}`,
    );
    this.capability = capability;
  }
}

/** Reddit lacks 429/backoff handling entirely — Janus surfaces it as this. */
export class RateLimitError extends JanusError {
  readonly retryAfterSeconds?: number;
  constructor(retryAfterSeconds?: number) {
    super("RATE_LIMITED", "Rate limited by the server.");
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/**
 * Telemetry for a 429 (see the sources' `onRateLimited` hooks): what the
 * server asked for (`retryAfterSeconds`, absent when it sent no Retry-After)
 * and how long requests to it are actually held off (`cooldownSeconds`;
 * 0 for a source with no cooldown gate).
 */
export interface RateLimitInfo {
  retryAfterSeconds?: number;
  cooldownSeconds: number;
}

/**
 * Reddit gated/quarantined subreddit requiring an explicit accept step. Carries
 * everything the shell needs to show the interstitial and opt the user in:
 * the community name, the warning text, and which opt-in endpoint applies.
 */
export class GatedContentError extends JanusError {
  readonly communityName?: string;
  readonly warning?: string;
  readonly optInKind: "quarantine" | "gated";
  constructor(
    opts: {
      communityName?: string;
      warning?: string;
      optInKind?: "quarantine" | "gated";
    } = {},
  ) {
    super(
      "GATED_CONTENT",
      opts.warning ?? "This content is gated and must be accepted first.",
    );
    this.communityName = opts.communityName;
    this.warning = opts.warning;
    this.optInKind = opts.optInKind ?? "gated";
  }
}

export class NetworkError extends JanusError {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super("NETWORK", message);
    this.status = status;
  }
}

/** Source returned a shape we couldn't map (schema drift). */
export class ParseError extends JanusError {
  readonly detail?: string;
  constructor(message: string, detail?: string) {
    super("PARSE", message);
    this.detail = detail;
  }
}

export class NotFoundError extends JanusError {
  constructor(message = "Not found.", advice?: ErrorAdvice) {
    super("NOT_FOUND", message, advice);
  }
}

export class ForbiddenError extends JanusError {
  constructor(message = "Forbidden.", advice?: ErrorAdvice) {
    super("FORBIDDEN", message, advice);
  }
}

/**
 * The request never went out: the app was switching which Reddit account it
 * browses as (a serial cookie-jar swap — see AccountManager.switchReddit), and
 * a request started under the old identity must not land under the new one.
 * Not a connectivity failure — nothing should be queued or marked offline;
 * the screen refetches once the switch settles.
 */
export class SessionSwitchError extends JanusError {
  constructor(message = "Switching accounts — try again in a moment.") {
    super("SESSION_SWITCH", message);
  }
}

/**
 * Is this failure "the network is unreachable" (parking garage, tunnel,
 * airplane mode the radio hasn't admitted to yet) rather than a real answer
 * from a server? Drives the just-works fallbacks: serve cache, queue the
 * write, infer offline. Deliberately strict — a 5xx, rate limit, or auth
 * error means the network is FINE and must surface as itself.
 *
 *  - NetworkError without a status: the transport never got a response.
 *  - AbortError: the transport's timeout fired.
 *  - Raw fetch failures (Lemmy uses bare fetch): RN's TypeError
 *    "Network request failed".
 */
export function isConnectivityError(e: unknown): boolean {
  if (e instanceof NetworkError) return e.status === undefined;
  if (e instanceof JanusError) return false; // typed server-side outcomes
  if (e instanceof Error) {
    if (e.name === "AbortError") return true;
    return /network request failed|network error|timed? ?out/i.test(e.message);
  }
  return false;
}
