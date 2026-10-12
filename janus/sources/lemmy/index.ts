/**
 * Lemmy source — public entry. The factory wires the platform `fetch` (RN
 * provides it; no XHR quirks like Reddit needs) with typed-error mapping. The
 * adapter + mappers stay pure and unit-testable via an injected fetchJson.
 */
import {
  LemmyAdapter,
  LEMMY_USER_AGENT,
  type FetchJson,
} from "./lemmy-adapter";
import {
  ForbiddenError,
  NotAuthenticatedError,
  NotFoundError,
  RateLimitError,
  NetworkError,
} from "../../core/errors";
import { RECOMMENDED_LEMMY_INSTANCE } from "./instanceDirectory";

const LEMMY_LOGIN_ERRORS = /not_logged_in|incorrect_login|missing_totp/;

function hostOf(url: string): string {
  return /^https?:\/\/([^/]+)/.exec(url)?.[1] ?? "the Lemmy instance";
}

const realFetchJson: FetchJson = async (url, init) => {
  let res: Response;
  try {
    res = await fetch(url, {
      method: init?.method ?? "GET",
      headers: {
        "User-Agent": LEMMY_USER_AGENT,
        Accept: "application/json",
        ...init?.headers,
      },
      body: init?.body,
      signal: init?.signal,
    });
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") throw e;
    throw new NetworkError(`Couldn't reach ${hostOf(url)}.`);
  }
  if (!res.ok) {
    // Lemmy reports failures as JSON `{ error: "incorrect_login" | ... }`.
    // Carry that code into the thrown message so callers (e.g. login) can map
    // it to a friendly, specific message instead of a bare status.
    let detail = "";
    try {
      const body = await res.clone().json();
      if (body?.error) detail = String(body.error);
    } catch {
      /* non-JSON body — ignore */
    }
    if (res.status === 401)
      throw new NotAuthenticatedError(detail || undefined);
    if (res.status === 403)
      throw LEMMY_LOGIN_ERRORS.test(detail)
        ? new NotAuthenticatedError(detail)
        : new ForbiddenError(detail ? `Lemmy: ${detail}` : undefined);
    if (res.status === 404) throw new NotFoundError();
    if (res.status === 429) throw new RateLimitError();
    throw new NetworkError(
      detail ? `Lemmy: ${detail}` : `Lemmy HTTP ${res.status}`,
      res.status,
    );
  }
  return res.json();
};

/**
 * The Lemmy home a FRESH install starts on (onboarding preselects it). Installs
 * from before the home was persisted keep lemmy.ml — AccountManager.init()
 * migrates them via LEGACY_DEFAULT_LEMMY_INSTANCE.
 */
export const DEFAULT_LEMMY_INSTANCE = RECOMMENDED_LEMMY_INSTANCE;

export function createLemmyAdapter(
  instance: string = DEFAULT_LEMMY_INSTANCE,
  jwt?: string,
): LemmyAdapter {
  return new LemmyAdapter({ instance, fetchJson: realFetchJson, jwt });
}

export { LemmyAdapter, LEMMY_USER_AGENT } from "./lemmy-adapter";
export { LEMMY_CAPABILITIES } from "./capabilities";
