import { encode } from "html-entities";

import { Vote } from "../../../../core/vote";

/**
 * Small pure helpers every app API mapper shares. The JSON mappers'
 * helpers (rid, rkey, communityRef, …) stay in ../../mappers/shared.ts; these
 * cover what is spelled differently on gql-fed.
 */

/**
 * gql-fed's timestamps ("2026-10-28T05:46:24.861000+0000": microseconds, no
 * colon in the offset) as epoch ms (after Hydra's parseTime, which returns
 * seconds).
 */
export function parseGqlTimeMs(iso?: string | null): number | undefined {
  if (!iso) return undefined;
  const t = Date.parse(
    iso.replace(/(\.\d{3})\d+/, "$1").replace(/([+-]\d{2})(\d{2})$/, "$1:$2"),
  );
  return Number.isFinite(t) ? t : undefined;
}

/**
 * Whether a subreddit's `modPermissions` lets the viewer moderate it.
 * gql-fed has only been seen sending null for a guest, and a signed-in
 * non-moderator was never probed, so an object that allows nothing
 * doesn't count.
 */
export function hasModPermissions(perms: unknown): boolean {
  return (
    !!perms &&
    typeof perms === "object" &&
    Object.values(perms).some((v) => v === true)
  );
}

export function gqlVote(state?: string | null): Vote {
  if (state === "UP") return Vote.Up;
  if (state === "DOWN") return Vote.Down;
  return Vote.None;
}

export function gqlDistinguished(
  v?: string | null,
): "moderator" | "admin" | null {
  if (v === "MODERATOR") return "moderator";
  if (v === "ADMIN") return "admin";
  return null;
}

/**
 * `richtextMedia`, the assets a body's `![img](<id>)` tokens name, as the
 * `media_metadata` JSON sends beside a body (mappers/bodyMedia.ts reads
 * that). A video links to its player page under `thing`, the post's or
 * comment's id, as JSON's own markdown does.
 */
export function gqlMediaMetadata(
  media: any[] | null | undefined,
  thing: string,
): Record<string, any> | undefined {
  const out: Record<string, any> = {};
  for (const m of media ?? []) {
    if (typeof m?.id !== "string") continue;
    if (/^video\//.test(m.mimetype ?? "") || m.hlsUrl)
      out[m.id] = {
        e: "RedditVideo",
        page: `https://www.reddit.com/link/${thing}/video/${m.id}/player`,
      };
    else if (typeof m.url === "string" && m.url) {
      const moves = m.mimetype === "image/gif";
      // Encoded, since a JSON URL is decoded and a raw one could be mangled.
      const url = encode(m.url);
      out[m.id] = {
        e: moves ? "AnimatedImage" : "Image",
        s: moves ? { gif: url } : { u: url },
      };
    }
  }
  return Object.keys(out).length ? out : undefined;
}

/** A community or profile icon from `styles`, without its signing query. */
export function gqlIcon(styles?: any): string | undefined {
  const url: unknown = styles?.icon || styles?.legacyIcon?.url;
  return typeof url === "string" ? url.split("?")[0] || undefined : undefined;
}

const PATH_OF = (permalink: string) =>
  permalink.replace(/^https?:\/\/[^/]+/, "");

/**
 * The community a permalink lives in: `/r/x/…` → `x`, and a profile post's
 * `/user/n/…` → `u_n`, which is how JSON names a profile's community.
 */
export function subFromPermalink(permalink?: string): string | undefined {
  if (!permalink) return undefined;
  const m = /^\/(r|u|user)\/([^/?#]+)/i.exec(PATH_OF(permalink));
  if (!m) return undefined;
  return m[1].toLowerCase() === "r" ? m[2] : `u_${m[2]}`;
}

/** `…/comments/<id36>/…` → `t3_<id36>`. */
export function postIdFromPermalink(permalink?: string): string | undefined {
  const m = permalink && /\/comments\/([a-z0-9]+)/i.exec(PATH_OF(permalink));
  return m ? `t3_${m[1]}` : undefined;
}

/** A native id with its fullname prefix, added only when missing. */
export function asFullname(
  prefix: "t1_" | "t2_" | "t3_" | "t5_",
  id: string,
): string {
  return id.startsWith(prefix) ? id : prefix + id;
}

/**
 * A post the mappers can show: in a subreddit, on a profile, or deleted by
 * its author. Unavailable posts and ads are left out (after Hydra's isPost).
 */
export function isGqlPost(n: unknown): boolean {
  const t = (n as { __typename?: unknown } | null)?.__typename;
  return (
    t === "SubredditPost" || t === "ProfilePost" || t === "DeletedSubredditPost"
  );
}

/** gql-fed sends some counts as floats (33573398.0) or null: a whole number. */
export function gqlCount(n: unknown): number {
  return Math.round(Number(n) || 0);
}
