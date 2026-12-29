import type { SourceAdapter } from "../core/adapter";
import { NetworkError, NotFoundError } from "../core/errors";
import type { JanusId } from "../core/ids";
import { loadExtras } from "./communityExtras";

/**
 * Lemmy communities by address (`https://programming.dev/c/programming`), as
 * the instances you can ask know them. Ids are each instance's own, so a feed
 * group stores addresses and has to look every member up; the answers are kept
 * on disk (communityExtras), or a group would ask again each time it's built.
 */

const HOUR = 60 * 60_000;

/** The community's id on `adapter`'s own instance. Throws when it has none. */
export function communityIdOn(
  adapter: SourceAdapter,
  url: string,
): Promise<JanusId> {
  return loadExtras<JanusId>(
    {
      key: `communityId:${adapter.instance}:${url}`.toLowerCase(),
      freshMs: 24 * HOUR,
    },
    async () => {
      const found = await adapter.resolveRemoteUrl(url);
      if (found.kind !== "community")
        throw new NotFoundError("That address isn't a community.");
      return found.id;
    },
  );
}

export interface CommunityVia {
  /** Null: this account's instance is no place to read it. */
  id: JanusId | null;
  /** You follow it from this account. */
  followed: boolean;
}

/** The server answered that it has no such thing (0.19 says it with a 400). */
const isNo = (e: unknown): boolean =>
  e instanceof NotFoundError ||
  (e instanceof NetworkError && !!e.status && e.status < 500);

/**
 * Whether a community of another instance can be read through `adapter`'s
 * account. An instance gets a community's posts only while someone on it
 * follows the community; until then its copy is empty, or stopped when the
 * last of them left. So a copy that exists isn't enough.
 */
export function communityVia(
  adapter: SourceAdapter,
  url: string,
): Promise<CommunityVia> {
  const none: CommunityVia = { id: null, followed: false };
  return loadExtras<CommunityVia>(
    {
      key: `communityVia:${adapter.account.id}:${url}`.toLowerCase(),
      accountId: adapter.account.id,
      // "Not here" changes when you, or anyone there, follow it.
      freshMs: (v) => (v.id ? 24 : 6) * HOUR,
    },
    async () => {
      try {
        const found = await adapter.resolveRemoteUrl(url);
        if (found.kind !== "community") return none;
        const c = await adapter.getCommunity(found.id);
        const followed = c.subscription !== "none";
        return followed || (c.localSubscriberCount ?? 0) > 0
          ? { id: found.id, followed }
          : none;
      } catch (e) {
        if (isNo(e)) return none;
        throw e;
      }
    },
  );
}
