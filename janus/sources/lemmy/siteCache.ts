import { createSwrCache, type CacheRead } from "../../app/swrCache";
import type { AccountRef } from "../../core/adapter";

/**
 * Disk cache for the small facts the app derives from a Lemmy instance's
 * `GET /site`. That response is huge on some instances (≈1.7 MB on hexbear,
 * mostly custom emoji), yet all the adapter keeps from it is a handful of
 * flags — so those flags are persisted per instance and a cold start doesn't
 * refetch /site at all. The adapter serves any cached value instantly and
 * refreshes in the background once it's older than {@link SITE_INFO_TTL_MS}
 * (at most once per TTL per process); the refresh also rewrites the emoji
 * cache, so both share one /site fetch.
 *
 * Also caches the signed-in identity (`my_user`, the other thing /site is
 * fetched for) per instance + JWT fingerprint, so restoring a session can
 * validate the token with the tiny `/user/validate_auth` instead. The JWT
 * itself never touches this store — only a non-reversible fingerprint.
 *
 * Never throws: a miss or parse error just means "go to the network".
 */

export const SITE_CACHE = createSwrCache("janus.lemmySite.v1");
/** Site facts and identity are refreshed in the background past this age. */
export const SITE_INFO_TTL_MS = 24 * 60 * 60_000;

export interface LemmySiteInfo {
  /** `local_site.enable_downvotes` (Hexbear turns it off). Fails open. */
  downvotesEnabled: boolean;
  name?: string;
  icon?: string;
  /** Lemmy server version, e.g. "0.19.5". */
  version?: string;
  /** `local_site.registration_mode`: Open | RequireApplication | Closed. */
  registrationMode?: string;
}

const norm = (instance: string) => instance.toLowerCase();
const siteKey = (instance: string) => `site:${norm(instance)}`;
const identityKey = (instance: string, jwt: string) =>
  `me:${norm(instance)}:${jwtFingerprint(jwt)}`;

const str = (v: unknown): string | undefined =>
  typeof v === "string" && v.length > 0 ? v : undefined;

/** The small, cacheable facts out of a /site response. */
export function siteInfoFromResponse(site: any): LemmySiteInfo {
  const local = site?.site_view?.local_site;
  const s = site?.site_view?.site;
  return {
    downvotesEnabled: local?.enable_downvotes !== false,
    name: str(s?.name),
    icon: str(s?.icon),
    version: str(site?.version),
    registrationMode: str(local?.registration_mode),
  };
}

/**
 * cyrb53 — a fast 53-bit string hash, base36. Identifies a JWT without
 * storing it (collisions only cost a cache miss).
 */
export function jwtFingerprint(jwt: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < jwt.length; i++) {
    const ch = jwt.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** Cached site facts at ANY age (`fresh` = within the TTL). */
export function readSiteInfo(
  instance: string,
  now: number,
): CacheRead<LemmySiteInfo> | null {
  const hit = SITE_CACHE.read<LemmySiteInfo>(
    siteKey(instance),
    now,
    SITE_INFO_TTL_MS,
  );
  return hit && typeof hit.value?.downvotesEnabled === "boolean" ? hit : null;
}

export function writeSiteInfo(
  instance: string,
  info: LemmySiteInfo,
  now: number,
): void {
  SITE_CACHE.write(siteKey(instance), info, now);
}

/** The account a JWT resolved to, at any age (`fresh` = within the TTL). */
export function readCachedIdentity(
  instance: string,
  jwt: string,
  now: number,
): CacheRead<AccountRef> | null {
  const hit = SITE_CACHE.read<AccountRef>(
    identityKey(instance, jwt),
    now,
    SITE_INFO_TTL_MS,
  );
  return hit && typeof hit.value?.id === "string" && !hit.value.isGuest
    ? hit
    : null;
}

export function writeCachedIdentity(
  instance: string,
  jwt: string,
  account: AccountRef,
  now: number,
): void {
  SITE_CACHE.write(identityKey(instance, jwt), account, now);
}

export function forgetCachedIdentity(instance: string, jwt: string): void {
  SITE_CACHE.remove(identityKey(instance, jwt));
}
